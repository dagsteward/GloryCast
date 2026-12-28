import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { createHash, createPrivateKey, randomBytes, sign as signEd25519 } from 'crypto'
import { PrismaService } from '../prisma/prisma.service'
import { LicenseStatus } from '@prisma/client'

// ─────────────────────────────────────────────────────────────────────────────
// Licensing service.
//
// This process holds the only copy of the Ed25519 private key. It mints signed
// licences that the desktop app verifies offline — which is what lets a church
// run a service with no internet at all.
//
// The signed payload here MUST stay byte-identical to the desktop's
// canonicalPayload() in packages/licensing. Any divergence in field order or
// naming silently invalidates every licence in the field.
// ─────────────────────────────────────────────────────────────────────────────

/** Mirrors LicensePayload in @glorycast/licensing. */
export interface LicensePayload {
  key: string
  organisation: string
  email: string
  issuedAt: string
  expiresAt: string
  seats: number
  devices: string[]
  addons?: string[]
}

export interface SignedLicense {
  payload: LicensePayload
  signature: string
  lastValidatedAt: string
}

const DAY_MS = 86_400_000

/** Grace granted to a PAST_DUE subscription while payment is retried. */
const DUNNING_DAYS = 14

@Injectable()
export class LicensingService {
  private readonly logger = new Logger(LicensingService.name)
  private readonly privateKeyPem: string | null

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {
    this.privateKeyPem = this.config.get<string>('LICENSE_PRIVATE_KEY') ?? null

    if (!this.privateKeyPem) {
      // Loud on purpose: without a key the product cannot be sold, and a
      // silent misconfiguration would only surface when a paying customer
      // fails to activate.
      this.logger.error(
        'LICENSE_PRIVATE_KEY is not set. Licence activation will fail until it is configured.',
      )
    }
  }

  /**
   * Canonical JSON for signing.
   *
   * Field order is fixed and devices/addons are sorted so the same licence
   * always produces the same bytes. This mirrors canonicalPayload() in the
   * desktop package exactly.
   */
  private canonicalPayload(payload: LicensePayload): string {
    return JSON.stringify({
      key: payload.key,
      organisation: payload.organisation,
      email: payload.email,
      issuedAt: payload.issuedAt,
      expiresAt: payload.expiresAt,
      seats: payload.seats,
      devices: [...payload.devices].sort(),
      addons: [...(payload.addons ?? [])].sort(),
    })
  }

  private sign(payload: LicensePayload): string {
    if (!this.privateKeyPem) {
      throw new InternalServerErrorException('Licence signing is not configured.')
    }
    const key = createPrivateKey(this.privateKeyPem)
    return signEd25519(null, Buffer.from(this.canonicalPayload(payload), 'utf8'), key)
      .toString('base64')
  }

  /**
   * Generate a customer-facing licence key.
   *
   * Crockford-style alphabet: no I, L, O, U — the characters people misread
   * when copying a key off a screen or reading it down the phone to support.
   */
  static generateKey(): string {
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
    const bytes = randomBytes(20)
    let out = 'GC'
    for (let i = 0; i < 18; i++) {
      out += alphabet[bytes[i] % alphabet.length]
    }
    return out
  }

  /** Normalise user input: strip separators and case. */
  static normaliseKey(key: string): string {
    return key.replace(/[^a-z0-9]/gi, '').toUpperCase()
  }

  private hashIp(ip?: string): string | null {
    if (!ip) return null
    // Hashed rather than stored: enough to spot abuse patterns, without
    // keeping a log of church IP addresses.
    return createHash('sha256').update(ip).digest('hex').slice(0, 32)
  }

  /**
   * Effective expiry, accounting for a failed payment still in dunning.
   * A PAST_DUE subscription keeps working while the card is retried.
   */
  private effectiveExpiry(license: { status: LicenseStatus; expiresAt: Date }): Date {
    if (license.status === LicenseStatus.PAST_DUE) {
      return new Date(license.expiresAt.getTime() + DUNNING_DAYS * DAY_MS)
    }
    return license.expiresAt
  }

  private async record(
    licenseId: string,
    type: string,
    detail?: string,
    deviceId?: string,
    ip?: string,
  ): Promise<void> {
    await this.prisma.licenseEvent.create({
      data: { licenseId, type, detail, deviceId, ipHash: this.hashIp(ip) },
    })
  }

  /**
   * Activate a licence on a machine and return a signed licence file.
   *
   * Re-activating an already-known device is idempotent and does NOT consume
   * a second seat — reinstalling the app must never cost a church a seat.
   */
  async activate(input: {
    key: string
    deviceId: string
    deviceName?: string
    appVersion?: string
    ip?: string
  }): Promise<SignedLicense> {
    const key = LicensingService.normaliseKey(input.key)

    const license = await this.prisma.license.findUnique({
      where: { key },
      include: { devices: { where: { releasedAt: null } } },
    })

    if (!license) throw new NotFoundException('That licence key was not recognised.')

    if (license.status === LicenseStatus.REVOKED) {
      throw new ForbiddenException(
        'This licence has been revoked. Please contact support.',
      )
    }
    if (license.status === LicenseStatus.CANCELLED) {
      throw new ForbiddenException(
        'This subscription was cancelled. Renew it to activate again.',
      )
    }

    const known = license.devices.find(d => d.deviceId === input.deviceId)

    if (!known && license.devices.length >= license.seats) {
      throw new ConflictException(
        `This licence is in use on ${license.devices.length} of ${license.seats} machines. ` +
        'Deactivate one, or add a seat, to activate here.',
      )
    }

    await this.prisma.licenseDevice.upsert({
      where: {
        licenseId_deviceId: { licenseId: license.id, deviceId: input.deviceId },
      },
      create: {
        licenseId: license.id,
        deviceId: input.deviceId,
        deviceName: input.deviceName,
        appVersion: input.appVersion,
      },
      update: {
        lastSeenAt: new Date(),
        releasedAt: null,
        deviceName: input.deviceName,
        appVersion: input.appVersion,
      },
    })

    await this.record(license.id, 'activate', input.deviceName, input.deviceId, input.ip)

    return this.buildSigned(license.id)
  }

  /**
   * Re-issue a signed licence for a machine that is already activated.
   *
   * Called periodically by the app. It is how a renewal, a seat change or a
   * revocation reaches an installation without the operator doing anything.
   */
  async refresh(input: { key: string; deviceId: string; ip?: string }): Promise<SignedLicense> {
    const key = LicensingService.normaliseKey(input.key)

    const license = await this.prisma.license.findUnique({
      where: { key },
      include: { devices: { where: { releasedAt: null } } },
    })

    if (!license) throw new NotFoundException('That licence key was not recognised.')
    if (license.status === LicenseStatus.REVOKED) {
      throw new ForbiddenException('This licence has been revoked.')
    }

    const known = license.devices.some(d => d.deviceId === input.deviceId)
    if (!known) {
      throw new ForbiddenException('This machine is not activated on that licence.')
    }

    await this.prisma.licenseDevice.update({
      where: { licenseId_deviceId: { licenseId: license.id, deviceId: input.deviceId } },
      data: { lastSeenAt: new Date() },
    })

    await this.record(license.id, 'refresh', undefined, input.deviceId, input.ip)

    return this.buildSigned(license.id)
  }

  /**
   * Is this machine entitled to use a licensed online feature right now?
   *
   * The desktop app has no account and no password -- it was sold once and
   * runs on the operator's own machine -- but it does hold a licence key
   * and a device fingerprint from activation. That pair is the credential
   * for the few things that need a server, remote guests among them.
   *
   * Deliberately narrow: it answers yes or no and grants nothing else. A
   * licence is not a login, and must not become one by accident.
   */
  async isEntitled(key: string, deviceId: string): Promise<boolean> {
    if (!key || !deviceId) return false

    const license = await this.prisma.license.findUnique({
      where: { key: LicensingService.normaliseKey(key) },
      include: { devices: { where: { releasedAt: null } } },
    })
    if (!license) return false
    if (license.status === LicenseStatus.REVOKED) return false
    if (license.status === LicenseStatus.CANCELLED) return false

    // PAST_DUE keeps its dunning grace, exactly as the signed licence does:
    // a failed card should not take a service off air mid-Sunday.
    if (this.effectiveExpiry(license) < new Date()) return false

    return license.devices.some(d => d.deviceId === deviceId)
  }

  /** Release a seat. Kept as a soft delete so the audit trail survives. */
  async deactivate(input: { key: string; deviceId: string; ip?: string }): Promise<void> {
    const key = LicensingService.normaliseKey(input.key)
    const license = await this.prisma.license.findUnique({ where: { key } })
    if (!license) throw new NotFoundException('That licence key was not recognised.')

    await this.prisma.licenseDevice.updateMany({
      where: { licenseId: license.id, deviceId: input.deviceId, releasedAt: null },
      data: { releasedAt: new Date() },
    })

    await this.record(license.id, 'deactivate', undefined, input.deviceId, input.ip)
  }

  /** Build and sign the current state of a licence. */
  private async buildSigned(licenseId: string): Promise<SignedLicense> {
    const license = await this.prisma.license.findUniqueOrThrow({
      where: { id: licenseId },
      include: { devices: { where: { releasedAt: null } } },
    })

    const payload: LicensePayload = {
      key: license.key,
      organisation: license.organisation,
      email: license.email,
      issuedAt: license.issuedAt.toISOString(),
      expiresAt: this.effectiveExpiry(license).toISOString(),
      seats: license.seats,
      devices: license.devices.map(d => d.deviceId),
      addons: [],
    }

    return {
      payload,
      signature: this.sign(payload),
      lastValidatedAt: new Date().toISOString(),
    }
  }

  // ── Lifecycle, driven by the payment provider ───────────────────────────

  /** Create a licence for a new subscription. Returns the customer's key. */
  async issue(input: {
    organisation: string
    email: string
    termDays?: number
    seats?: number
    provider?: string
    providerCustomerId?: string
    providerSubscriptionId?: string
  }): Promise<{ key: string; expiresAt: Date; seats: number }> {
    const termDays = input.termDays ?? 365
    const key = LicensingService.generateKey()

    const license = await this.prisma.license.create({
      data: {
        key,
        organisation: input.organisation,
        email: input.email.toLowerCase(),
        seats: input.seats ?? 2,
        expiresAt: new Date(Date.now() + termDays * DAY_MS),
        provider: input.provider,
        providerCustomerId: input.providerCustomerId,
        providerSubscriptionId: input.providerSubscriptionId,
      },
    })

    await this.record(license.id, 'issued', `${termDays} day term`)
    this.logger.log(`Issued licence ${key} to ${input.email}`)

    return { key, expiresAt: license.expiresAt, seats: license.seats }
  }

  /** Extend a subscription on successful payment. */
  async renew(providerSubscriptionId: string, termDays = 365): Promise<void> {
    const license = await this.prisma.license.findUnique({
      where: { providerSubscriptionId },
    })
    if (!license) {
      this.logger.warn(`Renewal for unknown subscription ${providerSubscriptionId}`)
      return
    }

    // Extend from whichever is later: a renewal paid early must add to the
    // remaining term, not truncate it.
    const base = license.expiresAt > new Date() ? license.expiresAt : new Date()

    await this.prisma.license.update({
      where: { id: license.id },
      data: {
        expiresAt: new Date(base.getTime() + termDays * DAY_MS),
        status: LicenseStatus.ACTIVE,
      },
    })

    await this.record(license.id, 'renewed', `${termDays} day term`)
  }

  /**
   * Extend a perpetual licence by key.
   *
   * A perpetual licence has no subscription to renew against, so renewals
   * are matched on the key the customer already holds.
   */
  /**
   * Add machines to a licence that has been paid for.
   *
   * Seats are enforced at activation against this number, so raising it is
   * all that is needed: nothing is reissued and the customer reinstalls
   * nothing. The machine they were refused five minutes ago will be
   * accepted on the next try.
   *
   * Idempotent on the Stripe session, because Stripe retries a webhook
   * until it gets a 2xx and can deliver the same event twice in normal
   * operation. Seats are cumulative, so a repeat would quietly hand out
   * machines nobody paid for — the one kind of mistake a customer will
   * never report.
   */
  async addSeatsByKey(key: string, machines: number, providerRef: string): Promise<void> {
    const normalised = key.toUpperCase().replace(/[^A-Z0-9]/g, '')
    const license = await this.prisma.license.findUnique({ where: { key: normalised } })
    if (!license) {
      this.logger.warn(`Seats paid for unknown licence ${normalised}`)
      return
    }
    if (!Number.isInteger(machines) || machines < 1) {
      this.logger.error(`Refusing to add ${machines} seats to ${normalised}`)
      return
    }
    const detail =
      `${machines} machine${machines === 1 ? '' : 's'}, now ${license.seats + machines} (${providerRef})`

    await this.prisma.$transaction(async tx => {
      const already = await tx.licenseEvent.findFirst({
        where: { licenseId: license.id, type: 'seats-added', detail: { contains: providerRef } },
      })
      if (already) {
        this.logger.log(`Seats for ${providerRef} already added; ignoring the repeat`)
        return
      }
      await tx.license.update({
        where: { id: license.id },
        data: { seats: { increment: machines } },
      })
      await tx.licenseEvent.create({
        data: { licenseId: license.id, type: 'seats-added', detail },
      })
      this.logger.log(`${normalised}: ${license.seats} -> ${license.seats + machines} seats`)
    })
  }

  async extendByKey(
    key: string,
    termDays = 365,
    providerSubscriptionId?: string,
  ): Promise<void> {
    const normalised = key.toUpperCase().replace(/[^A-Z0-9]/g, '')
    const license = await this.prisma.license.findUnique({ where: { key: normalised } })
    if (!license) {
      this.logger.warn(`Renewal paid for unknown licence ${normalised}`)
      return
    }

    // Extend from whichever is later. Someone who renews a month early has
    // paid for a year, not for the remainder of this one.
    const base = license.expiresAt > new Date() ? license.expiresAt : new Date()

    await this.prisma.license.update({
      where: { id: license.id },
      data: {
        expiresAt: new Date(base.getTime() + termDays * DAY_MS),
        status: LicenseStatus.ACTIVE,
        // A monthly renewal arrives once at checkout and then every month as
        // an invoice that names only the subscription. Recording the id here
        // is what lets the second month find this licence at all.
        ...(providerSubscriptionId ? { providerSubscriptionId } : {}),
      },
    })
    await this.record(
      license.id,
      'renewed',
      providerSubscriptionId
        ? `${termDays} day term, monthly subscription`
        : `${termDays} day term`,
    )
  }

  /**
   * True when a payment has already produced a licence.
   *
   * Stripe retries a webhook until it gets a 2xx, and it can deliver the
   * same event more than once in normal operation. Without this check one
   * payment can mint several licences.
   */
  async issuedFor(providerRef: string): Promise<boolean> {
    const existing = await this.prisma.license.findUnique({
      where: { providerSubscriptionId: providerRef },
    })
    return existing !== null
  }

  async setStatus(providerSubscriptionId: string, status: LicenseStatus, note?: string): Promise<void> {
    const license = await this.prisma.license.findUnique({
      where: { providerSubscriptionId },
    })
    if (!license) return

    await this.prisma.license.update({ where: { id: license.id }, data: { status } })
    await this.record(license.id, status.toLowerCase(), note)
  }

  /**
   * The licence sold in a given payment, if there is one.
   *
   * Needed when money comes back: a dispute names a charge, not a licence,
   * and the operator needs to know which customer it belongs to.
   */
  async findByProviderRef(providerSubscriptionId: string) {
    return this.prisma.license.findUnique({
      where: { providerSubscriptionId },
      select: { key: true, email: true, organisation: true, status: true },
    })
  }

  /** Look up a licence for support and the customer portal. */
  async lookup(key: string) {
    return this.prisma.license.findUnique({
      where: { key: LicensingService.normaliseKey(key) },
      include: {
        devices: { where: { releasedAt: null } },
        events: { orderBy: { createdAt: 'desc' }, take: 20 },
      },
    })
  }

  // ── Admin console ────────────────────────────────────────────────────────

  /** Search/paginate licences for the admin console. */
  async list(params: {
    query?: string
    status?: LicenseStatus
    page?: number
    limit?: number
  }) {
    const page = Math.max(1, params.page ?? 1)
    const limit = Math.min(100, Math.max(1, params.limit ?? 25))
    const query = params.query?.trim()

    const where = {
      ...(params.status ? { status: params.status } : {}),
      ...(query
        ? {
            OR: [
              { key: { contains: LicensingService.normaliseKey(query) } },
              { organisation: { contains: query, mode: 'insensitive' as const } },
              { email: { contains: query, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    }

    const [items, total] = await Promise.all([
      this.prisma.license.findMany({
        where,
        include: { _count: { select: { devices: { where: { releasedAt: null } } } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.license.count({ where }),
    ])

    return { items, total, page, limit }
  }

  /**
   * Admin-initiated status change (revoke, manual cancel, manual reactivate).
   * Distinct from setStatus() above, which is keyed by the payment provider's
   * subscription id and driven by webhooks — this is keyed by the customer-
   * facing licence key, for a human acting through the console.
   */
  async setStatusByKey(key: string, status: LicenseStatus, note?: string): Promise<void> {
    const license = await this.prisma.license.findUnique({
      where: { key: LicensingService.normaliseKey(key) },
    })
    if (!license) throw new NotFoundException('That licence key was not recognised.')

    await this.prisma.license.update({ where: { id: license.id }, data: { status } })
    await this.record(license.id, `admin_${status.toLowerCase()}`, note)
  }

  /** Platform-wide counts for the admin console's overview screen. */
  async overview() {
    const [byStatus, totalSeatsResult, expiringSoon, recentEvents] = await Promise.all([
      this.prisma.license.groupBy({ by: ['status'], _count: true }),
      this.prisma.license.aggregate({
        where: { status: LicenseStatus.ACTIVE },
        _sum: { seats: true },
      }),
      this.prisma.license.count({
        where: {
          status: LicenseStatus.ACTIVE,
          expiresAt: { lte: new Date(Date.now() + 30 * DAY_MS), gte: new Date() },
        },
      }),
      this.prisma.licenseEvent.findMany({
        orderBy: { createdAt: 'desc' },
        take: 15,
        include: { license: { select: { key: true, organisation: true } } },
      }),
    ])

    const counts = Object.fromEntries(
      Object.values(LicenseStatus).map(s => [s, 0]),
    ) as Record<LicenseStatus, number>
    for (const row of byStatus) counts[row.status] = row._count

    return {
      counts,
      totalActiveSeats: totalSeatsResult._sum.seats ?? 0,
      expiringSoon,
      recentEvents,
    }
  }
}
