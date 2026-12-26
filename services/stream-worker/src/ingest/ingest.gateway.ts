// ─────────────────────────────────────────────────────────────────────────────
// The socket the browser pushes into.
//
// Deliberately a raw ws server rather than Socket.IO: this carries binary
// media at tens of megabits, and Socket.IO's framing and acknowledgements buy
// nothing here while adding per-message overhead on the hot path.
// ─────────────────────────────────────────────────────────────────────────────

import { Injectable, Logger } from '@nestjs/common'
import { WebSocketServer, type WebSocket } from 'ws'
import type { Server } from 'http'
import { IngestService } from './ingest.service'

@Injectable()
export class IngestGateway {
  private readonly logger = new Logger('IngestSocket')
  private wss: WebSocketServer | null = null

  constructor(private readonly ingest: IngestService) {}

  /**
   * Attach to the HTTP server rather than opening a second port: a browser
   * reaches it on the same origin, so no extra firewall rule and no second
   * certificate.
   */
  attach(server: Server, path = '/ingest'): void {
    if (this.wss) return
    const wss = new WebSocketServer({ noServer: true })
    this.wss = wss

    server.on('upgrade', (req, socket, head) => {
      let url: URL
      try {
        url = new URL(req.url ?? '', 'http://localhost')
      } catch {
        socket.destroy(); return
      }
      if (url.pathname !== path) return

      const token = url.searchParams.get('token') ?? ''
      const session = this.ingest.bearer(token)
      if (!session) {
        // A rejected upgrade must say so in HTTP, not hang: a browser with no
        // answer sits waiting instead of showing the producer an error.
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
        socket.destroy()
        return
      }
      if (session.state !== 'waiting') {
        socket.write('HTTP/1.1 409 Conflict\r\n\r\n')
        socket.destroy()
        return
      }

      wss.handleUpgrade(req, socket, head, ws => this.bind(ws, session.id))
    })

    this.logger.log(`ingest socket on ${path}`)
  }

  private bind(ws: WebSocket, sessionId: string): void {
    const session = this.ingest.get(sessionId)
    if (!session) { ws.close(1011, 'session gone'); return }

    ws.binaryType = 'nodebuffer'
    const proc = this.ingest.start(session)

    ws.send(JSON.stringify({
      type: 'ready',
      sessionId: session.id,
      width: session.width,
      height: session.height,
      fps: session.fps,
      videoBitrate: session.videoBitrate,
    }))

    ws.on('message', (data, isBinary) => {
      if (!isBinary) return   // control frames, if any, come later
      const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)
      if (!this.ingest.write(session, chunk)) {
        // Telling the producer beats dropping in silence; they can lower the
        // bitrate while the service is still running.
        ws.send(JSON.stringify({ type: 'behind', dropped: session.dropped }))
      }
    })

    // FFmpeg dying is the end of the stream, and the browser has to be told —
    // a page that keeps recording into a closed pipe looks live and is not.
    proc.on('exit', () => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: 'ended', error: session.error }))
        ws.close(session.error ? 1011 : 1000, session.error ? 'encoder failed' : 'ended')
      }
    })

    const end = () => { void this.ingest.stop(session) }
    ws.on('close', end)
    ws.on('error', err => {
      this.logger.warn(`session ${session.id} socket error: ${err.message}`)
      end()
    })
  }
}
