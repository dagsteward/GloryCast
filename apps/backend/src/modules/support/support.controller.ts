import {
  Controller, Get, Post, Patch, Body, Param, Query, UseGuards, BadRequestException,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { TicketStatus, Role } from '@prisma/client'
import { SupportService } from './support.service'
import { Public } from '../../common/decorators/public.decorator'
import { Roles } from '../../common/decorators/roles.decorator'
import { CurrentUser } from '../../common/decorators/current-user.decorator'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { RolesGuard } from '../../common/guards/roles.guard'

@ApiTags('Support')
@Controller('support')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  // ── The customer's side ─────────────────────────────────────────────────

  /**
   * Public on purpose. Someone whose licence will not activate cannot sign
   * in to tell us so, and a support form behind a login is no support form.
   */
  @Public()
  @Post('tickets')
  @ApiOperation({ summary: 'Open a support ticket' })
  async open(@Body() dto: Record<string, string>) {
    const email = (dto.email ?? '').trim()
    const subject = (dto.subject ?? '').trim()
    const body = (dto.body ?? '').trim()

    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      throw new BadRequestException('A valid email address is required — it is where the reply goes.')
    }
    if (subject.length < 3) throw new BadRequestException('Please give the message a subject.')
    if (body.length < 10) throw new BadRequestException('Please describe the problem.')
    // A cap, not a judgement: logs and email bodies should not be unbounded.
    if (body.length > 20000) throw new BadRequestException('That message is too long. Please summarise it.')

    return this.support.open({
      email, subject, body,
      name: dto.name, organisation: dto.organisation,
      licenseKey: dto.licenseKey, appVersion: dto.appVersion, platform: dto.platform,
    })
  }

  // ── The operator's side ─────────────────────────────────────────────────

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPER_ADMIN)
  @Get('tickets')
  @ApiOperation({ summary: 'List tickets, longest-waiting first' })
  list(@Query('status') status?: string, @Query('q') q?: string) {
    const parsed = status && status in TicketStatus ? (status as TicketStatus) : undefined
    return this.support.list({ status: parsed, query: q })
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPER_ADMIN)
  @Get('counts')
  @ApiOperation({ summary: 'Ticket counts and how long the oldest has waited' })
  counts() {
    return this.support.counts()
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPER_ADMIN)
  @Get('tickets/:reference')
  @ApiOperation({ summary: 'One ticket and its whole thread' })
  get(@Param('reference') reference: string) {
    return this.support.get(reference)
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPER_ADMIN)
  @Post('tickets/:reference/reply')
  @ApiOperation({ summary: 'Reply to the customer by email' })
  reply(
    @Param('reference') reference: string,
    @Body('body') body: string,
    @CurrentUser() user: { firstName?: string } | undefined,
  ) {
    const text = (body ?? '').trim()
    if (text.length < 2) throw new BadRequestException('The reply is empty.')
    return this.support.reply(reference, text, user?.firstName)
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPER_ADMIN)
  @Patch('tickets/:reference/status')
  @ApiOperation({ summary: 'Move a ticket between open, waiting, resolved and closed' })
  setStatus(@Param('reference') reference: string, @Body('status') status: string) {
    if (!(status in TicketStatus)) throw new BadRequestException('Unknown status.')
    return this.support.setStatus(reference, status as TicketStatus)
  }
}
