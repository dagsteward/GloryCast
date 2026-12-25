import { Injectable, BadRequestException, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk'
import { randomBytes } from 'node:crypto'

/**
 * Remote guests, joining the switcher from a browser.
 *
 * A guest needs nothing installed: they open a link, allow their camera,
 * and appear as a source the producer can put on preview and take to air.
 *
 * The token is the whole of the security here. LiveKit trusts a signed JWT
 * and nothing else, so what the grant says is exactly what the holder can
 * do: a guest may publish and subscribe inside one room and nowhere else,
 * and cannot administer it. The room name is unguessable for the same
 * reason -- the link IS the invitation, so it has to be hard to find.
 */
@Injectable()
export class CallService {
  private readonly log = new Logger(CallService.name)

  constructor(private readonly cfg: ConfigService) {}

  private get key(): string { return this.cfg.get<string>('livekit.apiKey') ?? '' }
  private get secret(): string { return this.cfg.get<string>('livekit.apiSecret') ?? '' }
  get url(): string { return this.cfg.get<string>('livekit.url') ?? '' }

  /** The HTTP origin of the LiveKit server, for its management API. */
  private get httpUrl(): string {
    return this.url.replace(/^ws/, 'http')
  }

  private assertConfigured(): void {
    if (!this.key || !this.secret) {
      // Better to say so than to mint a token that LiveKit will reject with
      // nothing to explain why.
      throw new BadRequestException(
        'Calls are not configured: LIVEKIT_API_KEY and LIVEKIT_API_SECRET must be set.',
      )
    }
  }

  /**
   * A new room, named unguessably.
   *
   * No record is kept server-side: the room exists for as long as someone
   * is in it, which is what a call is.
   */
  newRoom(prefix = 'call'): string {
    return `${prefix}-${randomBytes(9).toString('base64url')}`
  }

  /**
   * A token for a guest: publish and subscribe in this room only.
   */
  async guestToken(room: string, name: string): Promise<string> {
    this.assertConfigured()
    const clean = name.trim().slice(0, 48) || 'Guest'
    const at = new AccessToken(this.key, this.secret, {
      // The identity has to be unique or LiveKit evicts the earlier holder,
      // and two guests called "Mum" is not a far-fetched way to lose one.
      identity: `guest-${randomBytes(6).toString('hex')}`,
      name: clean,
      // Long enough for a service to overrun; a guest who refreshes gets a
      // fresh one anyway.
      ttl: '6h',
    })
    at.addGrant({
      room,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      // A guest must not be able to remove anyone or close the room.
      roomAdmin: false,
      roomCreate: false,
    })
    return at.toJwt()
  }

  /**
   * A token for the production desktop: subscribe to everyone, publish the
   * programme return feed, and manage the room.
   */
  async hostToken(room: string, label = 'Production'): Promise<string> {
    this.assertConfigured()
    const at = new AccessToken(this.key, this.secret, {
      identity: `host-${randomBytes(6).toString('hex')}`,
      name: label,
      ttl: '12h',
    })
    at.addGrant({
      room,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      roomAdmin: true,
    })
    return at.toJwt()
  }

  /** Who is in the room now, so the producer can see guests arrive. */
  async participants(room: string): Promise<Array<{ identity: string; name: string; joinedAt: number }>> {
    this.assertConfigured()
    const client = new RoomServiceClient(this.httpUrl, this.key, this.secret)
    try {
      const list = await client.listParticipants(room)
      return list.map(p => ({
        identity: p.identity,
        name: p.name || p.identity,
        joinedAt: Number(p.joinedAt ?? 0),
      }))
    } catch (e) {
      // An empty room is not an error: LiveKit deletes it when the last
      // person leaves, and asking about it then throws.
      this.log.debug(`listParticipants(${room}): ${(e as Error).message}`)
      return []
    }
  }

  /** Remove a guest. The producer's only hard control over a call. */
  /**
   * Drop a guest.
   *
   * A guest who has already left is not an error: the operator asked for
   * them to be out of the call, and they are. LiveKit answers "participant
   * does not exist", which would otherwise surface as a failure on a button
   * that did exactly what was wanted -- and the operator would press it
   * again, mid-show, wondering what is broken.
   */
  async remove(room: string, identity: string): Promise<void> {
    this.assertConfigured()
    const client = new RoomServiceClient(this.httpUrl, this.key, this.secret)
    try {
      await client.removeParticipant(room, identity)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      if (/does not exist|not_found|not found/i.test(message)) return
      throw e
    }
  }
}
