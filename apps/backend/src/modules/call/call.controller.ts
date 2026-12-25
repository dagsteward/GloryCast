import { Controller, Get, Post, Delete, Body, Param, Query, UseGuards, BadRequestException } from '@nestjs/common'
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger'
import { CallService }  from './call.service'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { RolesGuard }   from '../../common/guards/roles.guard'
import { Roles }        from '../../common/decorators/roles.decorator'
import { Public }       from '../../common/decorators/public.decorator'

@ApiTags('calls')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('calls')
export class CallController {
  constructor(private readonly calls: CallService) {}

  @Post()
  @ApiOperation({ summary: 'Open a call and get the link to send guests' })
  @UseGuards(RolesGuard)
  @Roles('PRODUCER')
  async open(@Body() body: { label?: string }) {
    const room = this.calls.newRoom()
    return {
      room,
      url: this.calls.url,
      hostToken: await this.calls.hostToken(room, body?.label),
      // The link is the invitation, so it carries the room and nothing else.
      guestPath: `/call/${room}`,
    }
  }

  @Get(':room/participants')
  @ApiOperation({ summary: 'Who is in the call' })
  participants(@Param('room') room: string) {
    return this.calls.participants(room)
  }

  @Delete(':room/participants/:identity')
  @ApiOperation({ summary: 'Remove a guest from the call' })
  @UseGuards(RolesGuard)
  @Roles('PRODUCER')
  async remove(@Param('room') room: string, @Param('identity') identity: string) {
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
