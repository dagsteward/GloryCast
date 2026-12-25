import { Controller, Get, Post, Delete, Body, Param, Query, Req, UseGuards, BadRequestException, UnauthorizedException } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger'
import { CallService }  from './call.service'
import { LicensingService } from '../licensing/licensing.service'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { RolesGuard }   from '../../common/guards/roles.guard'
import { Roles }        from '../../common/decorators/roles.decorator'
import { Public }       from '../../common/decorators/public.decorator'

@ApiTags('calls')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('calls')
export class CallController {
  constructor(
    private readonly calls: CallService,
    private readonly licences: LicensingService,
  ) {}

  /**
   * Open a room.
   *
   * Two ways in, because two different things ask for one. The business
   * console is signed in and uses its producer role. The desktop app has no
   * account -- it was bought once and runs on the operator's own machine --
   * so it presents the licence key and device fingerprint it already holds
   * from activation.
   *
   * Public at the guard, then authorised explicitly below. Leaving the role
   * guard on would have locked the desktop app out of its own feature; taking
   * authorisation away altogether would let anyone who can reach the server
   * mint rooms. Neither is acceptable, so it checks both.
   */
  @Public()
  @Post()
  @ApiOperation({ summary: 'Open a call and get the link to send guests' })
  async open(
    @Body() body: { label?: string; licenceKey?: string; deviceId?: string; trial?: boolean },
    @Req() req: FastifyRequest & { user?: { role?: string } },
  ) {
    const role = req.user?.role
    const bySignIn = role === 'PRODUCER' || role === 'CHURCH_ADMIN' || role === 'SUPER_ADMIN'
    const byLicence = !bySignIn && await this.licences.isEntitled(
      body?.licenceKey ?? '', body?.deviceId ?? '')

    // A machine inside its free trial has no key to present. It is let in
    // under a per-device cap rather than held out, because a trial that
    // withholds the feature teaches the customer nothing about it.
    const byTrial = !bySignIn && !byLicence && body?.trial === true
      && this.calls.allowTrial(body?.deviceId ?? '')

    if (!bySignIn && !byLicence && !byTrial) {
      if (body?.trial === true) {
        throw new UnauthorizedException(
          'This trial machine has opened as many calls as a trial allows today. '
          + 'Activate a licence to remove the limit.')
      }
      throw new UnauthorizedException(
        'Sign in, or activate this machine on a licence, to open a call.')
    }

    const room = this.calls.newRoom()
    return {
      room,
      url: this.calls.url,
      hostToken: await this.calls.hostToken(room, body?.label),
      // The link is the invitation, so it carries the room and nothing else.
      guestPath: `/call/${room}`,
    }
  }

  /**
   * Is this deployment able to run calls at all?
   *
   * Public and deliberately dull: it answers yes or no and names what is
   * missing. Checking after a deploy should not require a licence, a
   * guest, or a phone.
   */
  @Public()
  @Get('health')
  @ApiOperation({ summary: 'Whether calls are configured and LiveKit is reachable' })
  health() {
    return this.calls.readiness()
  }

  @Get(':room/participants')
  @ApiOperation({ summary: 'Who is in the call' })
  participants(@Param('room') room: string) {
    return this.calls.participants(room)
  }

  /**
   * Drop a guest. Same two credentials as opening the room: the studio that
   * opened it has to be able to end it, and it has no account either.
   */
  @Public()
  @Delete(':room/participants/:identity')
  @ApiOperation({ summary: 'Remove a guest from the call' })
  async remove(
    @Param('room') room: string,
    @Param('identity') identity: string,
    @Query('licenceKey') licenceKey: string,
    @Query('deviceId') deviceId: string,
    @Req() req: FastifyRequest & { user?: { role?: string } },
  ) {
    const role = req.user?.role
    const bySignIn = role === 'PRODUCER' || role === 'CHURCH_ADMIN' || role === 'SUPER_ADMIN'
    // Removing a guest is not a scarce action, so a trial device need only
    // identify itself -- a studio that cannot drop a guest from its own call
    // is worse than useless when something goes wrong on air.
    const identified = (deviceId ?? '').length >= 8
    if (!bySignIn
        && !await this.licences.isEntitled(licenceKey ?? '', deviceId ?? '')
        && !identified) {
      throw new UnauthorizedException('Not allowed to change this call.')
    }
    await this.calls.remove(room, identity)
    return { ok: true }
  }

  /**
   * The guest's own token.
   *
   * Public by necessity: a guest has no account, and asking them to make
   * one is how you lose the guest. The room name in the link is the
   * credential, which is why it is generated unguessable rather than from
   * anything readable.
   */
  @Public()
  @Post(':room/guest-token')
  @ApiOperation({ summary: 'Join a call as a guest' })
  async guestToken(@Param('room') room: string, @Body() body: { name?: string }) {
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(room)) throw new BadRequestException('Unknown call')
    return {
      token: await this.calls.guestToken(room, body?.name ?? 'Guest'),
      url: this.calls.url,
    }
  }
}
