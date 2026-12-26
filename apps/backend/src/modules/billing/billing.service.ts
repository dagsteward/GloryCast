import { Injectable, Logger, BadRequestException } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import Stripe from 'stripe'
import { LicensingService } from '../licensing/licensing.service'
import { MailService } from '../mail/mail.service'

/**
 * Taking money, and turning a payment into a licence.
 *
 * The model is perpetual: one payment buys a licence that does not stop
 * working, and an optional yearly renewal keeps the customer eligible for
 * updates. That is the shape this market already understands, and it suits
 * a product that runs on the customer's own machine — a lapsed card should
 * never be able to take a live service off air.
 *
 * Stripe is the only thing that ever sees a card. Nothing here stores or
 * forwards payment details, and the server never receives them.
 */
@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name)
  private readonly stripe: Stripe | null

  constructor(
    private readonly config: ConfigService,
    private readonly licensing: LicensingService,
    private readonly mail: MailService,
  ) {
    const key = this.config.get<string>('stripe.secretKey') ?? ''
    // A deployment without Stripe configured must still boot. Checkout then
    // refuses with a clear message instead of the whole API failing to start.
    this.stripe = key ? new Stripe(key) : null
    if (!this.stripe) this.logger.warn('Stripe is not configured; checkout is disabled')
  }

  get enabled(): boolean { return this.stripe !== null }

  private client(): Stripe {
    if (!this.stripe) {
      throw new BadRequestException('Payments are not configured on this deployment.')
    }
    return this.stripe
  }

  /** Hosted Checkout for the perpetual licence, or for a renewal. */
  async createCheckout(input: {
    kind: 'perpetual' | 'renewal'
    email?: string
    organisation?: string
    /** Renewals name the licence being extended. */
    licenceKey?: string
    origin: string
  }): Promise<{ url: string }> {
    const stripe = this.client()
    const price = input.kind === 'renewal'
      ? this.config.get<string>('stripe.priceRenewal')
      : this.config.get<string>('stripe.pricePerpetual')
    if (!price) {
      throw new BadRequestException('That product is not on sale yet.')
    }
    if (input.kind === 'renewal' && !input.licenceKey) {
      throw new BadRequestException('A renewal needs the licence it is renewing.')
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{ price, quantity: 1 }],
      customer_email: input.email || undefined,
      // Stripe collects the organisation so the licence is issued in the
      // buyer's name rather than whatever they typed on our page.
      custom_fields: input.kind === 'perpetual'
        ? [{
            key: 'organisation',
            label: { type: 'custom', custom: 'Organisation or channel name' },
            type: 'text',
            optional: false,
          }]
        : undefined,
      metadata: {
        kind: input.kind,
        licenceKey: input.licenceKey ?? '',
        organisation: input.organisation ?? '',
      },
      // Tax and receipts are Stripe's job, not ours.
      automatic_tax: { enabled: false },
      success_url: `${input.origin}/thank-you.html?session={CHECKOUT_SESSION_ID}`,
      cancel_url: `${input.origin}/pricing.html`,
    })

    if (!session.url) throw new BadRequestException('Stripe did not return a checkout page.')
    return { url: session.url }
  }

  /**
   * Verify and apply a webhook.
   *
   * Signature verification is not optional: without it, anyone who finds the
   * endpoint can mint themselves a licence by posting a fake event.
   */
  async handleWebhook(rawBody: Buffer | string, signature: string): Promise<{ received: true }> {
    const stripe = this.client()
    const secret = this.config.get<string>('stripe.webhookSecret') ?? ''
    if (!secret) throw new BadRequestException('Webhooks are not configured.')

    let event: Stripe.Event
    try {
      event = stripe.webhooks.constructEvent(rawBody, signature, secret)
    } catch (e) {
      this.logger.warn(`Rejected a webhook with a bad signature: ${(e as Error).message}`)
      throw new BadRequestException('Signature check failed.')
    }

    if (event.type === 'checkout.session.completed') {
      await this.fulfil(event.data.object)
    }
    // Every other event is acknowledged rather than erroring, so Stripe does
    // not retry things we simply do not act on.
    return { received: true }
  }

  private async fulfil(session: Stripe.Checkout.Session): Promise<void> {
    if (session.payment_status !== 'paid') {
      this.logger.warn(`Session ${session.id} completed without payment; nothing issued`)
      return
    }

    const kind = session.metadata?.kind ?? 'perpetual'
    const email = session.customer_details?.email ?? session.customer_email ?? ''

    if (kind === 'renewal') {
      const key = session.metadata?.licenceKey ?? ''
      if (!key) { this.logger.error(`Renewal ${session.id} names no licence`); return }
      await this.licensing.extendByKey(key, this.config.get<number>('stripe.termDays') ?? 365)
      this.logger.log(`Renewed ${key} from session ${session.id}`)
      return
    }

    if (!email) { this.logger.error(`Session ${session.id} has no email; cannot issue`); return }

    // Stripe retries until it gets a 2xx and can deliver the same event
    // twice in normal operation. One payment must produce one licence.
    if (await this.licensing.issuedFor(session.id)) {
      this.logger.log(`Session ${session.id} already issued; ignoring the repeat`)
      return
    }

    const custom = session.custom_fields?.find(f => f.key === 'organisation')
    const organisation =
      custom?.text?.value ||
      session.metadata?.organisation ||
      session.customer_details?.name ||
      email

    const result = await this.licensing.issue({
      organisation,
      email,
      seats:    this.config.get<number>('stripe.seats')    ?? 2,
      termDays: this.config.get<number>('stripe.termDays') ?? 365,
      provider: 'stripe',
      providerCustomerId: typeof session.customer === 'string' ? session.customer : undefined,
      // The session id is unique in the database, so a duplicate delivery
      // that races the check above is still refused by the constraint.
      providerSubscriptionId: session.id,
    })
    this.logger.log(`Issued ${result.key} to ${organisation} from session ${session.id}`)

    // A key that exists only in our database is worthless to someone who
    // has just paid. sendLicenseKey never throws and returns false on
    // failure, so a mail outage cannot make Stripe retry a payment we have
    // already fulfilled — which would be far worse than a late email.
    const sent = await this.mail.sendLicenseKey({
      to: email,
      organisation,
      key: result.key,
      expiresAt: result.expiresAt,
      seats: result.seats,
      perpetual: true,
    })
    if (!sent) {
      // Loud, because someone is now waiting for an email that is not
      // coming, and the console is where you go to resend it.
      this.logger.error(
        `PAID BUT NOT EMAILED: ${result.key} for ${email}. ` +
        'Resend it from the business console.',
      )
    }
  }
}
