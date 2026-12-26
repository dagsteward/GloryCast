import { Controller, Get, Post, Body, Param, Query, UseGuards } from '@nestjs/common'
import { ApiTags, ApiBearerAuth, ApiOperation, ApiQuery } from '@nestjs/swagger'
import { LicenseStatus } from '@prisma/client'
import { LicensingService } from '../licensing/licensing.service'
import { PrismaService } from '../prisma/prisma.service'
import { SetLicenseStatusDto } from './dto/admin.dto'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { RolesGuard } from '../../common/guards/roles.guard'
import { Roles } from '../../common/decorators/roles.decorator'
import { Role } from '@prisma/client'

// ─────────────────────────────────────────────────────────────────────────────
// Business console API.
//
// Everything here is platform-wide (spans every church, every licence) rather
// than scoped to one church, so it is deliberately its own controller under
// /admin rather than folded into ChurchesController or LicensingController —
// mixing platform-operator routes into a customer-facing controller is how
// you eventually leak one into the other's auth assumptions.
//
// SUPER_ADMIN only, platform-wide. There is exactly one console; it is not
// per-church.
// ─────────────────────────────────────────────────────────────────────────────

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SUPER_ADMIN)
@Controller('admin')
export class AdminController {
  constructor(
    private readonly licensing: LicensingService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('overview')
  @ApiOperation({ summary: 'Platform-wide licence counts and recent activity' })
  overview() {
    return this.licensing.overview()
  }

  @Get('licences')
  @ApiOperation({ summary: 'Search and paginate licences' })
  @ApiQuery({ name: 'q', required: false })
  @ApiQuery({ name: 'status', required: false, enum: LicenseStatus })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  licences(
    @Query('q') query?: string,
    @Query('status') status?: LicenseStatus,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.licensing.list({
      query,
      status,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    })
  }

  @Post('licences/:key/status')
  @ApiOperation({ summary: 'Revoke, cancel, or reactivate a licence' })
  async setStatus(@Param('key') key: string, @Body() dto: SetLicenseStatusDto) {
    await this.licensing.setStatusByKey(key, dto.status, dto.note)
    return { ok: true }
  }

  @Get('licences/:key')
  @ApiOperation({ summary: 'One licence with its machines and its full history' })
  async licence(@Param('key') key: string) {
    const licence = await this.prisma.license.findUnique({
      where: { key: key.toUpperCase().replace(/[^A-Z0-9]/g, '') },
      include: {
        devices: { orderBy: { lastSeenAt: 'desc' } },
        events: { orderBy: { createdAt: 'desc' }, take: 50 },
      },
    })
    if (!licence) return { found: false }
    // A released seat is kept for audit but is not occupying a seat, so the
    // console must not count it against the customer.
    const inUse = licence.devices.filter(d => !d.releasedAt).length
    return { found: true, licence, seatsInUse: inUse }
  }

  @Get('metrics')
  @ApiOperation({ summary: 'Issuance and activation trend, and seat utilisation' })
  async metrics() {
    const since = new Date(Date.now() - 84 * 24 * 60 * 60 * 1000)
    const [issued, activations, seats, devices] = await Promise.all([
      this.prisma.license.findMany({
        where: { issuedAt: { gte: since } },
        select: { issuedAt: true, seats: true },
      }),
      this.prisma.licenseEvent.findMany({
        where: { createdAt: { gte: since }, type: 'activate' },
        select: { createdAt: true },
      }),
      this.prisma.license.aggregate({
        where: { status: 'ACTIVE' },
        _sum: { seats: true },
      }),
      this.prisma.licenseDevice.count({ where: { releasedAt: null } }),
    ])

    // Twelve weekly buckets. Weekly rather than daily because a young
    // product has days with nothing in them, and a chart of mostly zeroes
    // reads as a dead product rather than a small one.
    const WEEK = 7 * 24 * 60 * 60 * 1000
    const start = Date.now() - 12 * WEEK
    const bucket = (d: Date) => Math.floor((d.getTime() - start) / WEEK)
    const series = Array.from({ length: 12 }, (_, i) => ({
      weekStart: new Date(start + i * WEEK).toISOString(),
      issued: 0,
      activations: 0,
    }))
    for (const l of issued) {
      const i = bucket(l.issuedAt)
      if (i >= 0 && i < 12) series[i].issued += 1
    }
    for (const a of activations) {
      const i = bucket(a.createdAt)
      if (i >= 0 && i < 12) series[i].activations += 1
    }

    const seatsSold = seats._sum.seats ?? 0
    return {
      series,
      seatsSold,
      seatsInUse: devices,
      // Without this the console cannot tell an operator that every key it
      // issues is being written to a log instead of reaching a customer.
      emailConfigured: Boolean(process.env.RESEND_API_KEY),
      // Guarded: no licences sold is 0% used, not a division by zero.
      utilisation: seatsSold > 0 ? Math.round((devices / seatsSold) * 100) : 0,
    }
  }

  @Get('churches')
  @ApiOperation({ summary: 'List churches with member and stream counts' })
  async churches() {
    return this.prisma.church.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true,
        name: true,
        slug: true,
        country: true,
        subscriptionTier: true,
        createdAt: true,
        _count: { select: { users: true, streams: true } },
      },
    })
  }
}
