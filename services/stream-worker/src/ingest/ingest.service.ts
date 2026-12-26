// ─────────────────────────────────────────────────────────────────────────────
// Browser ingest.
//
// A browser cannot open an RTMP socket — no API exists, and none is coming.
// So the browser does what the desktop app already does: composites in a
// canvas, encodes with MediaRecorder, and hands over a stream of WebM chunks.
// The only difference is where those chunks go. In the desktop app they are
// written to a child process's stdin; here they arrive over a WebSocket and
// are written to the same FFmpeg, built from the same argument builder.
//
// Two consequences worth stating plainly, because they shape the design:
//
//   * A dropped socket ends the stream. MediaRecorder emits a fresh WebM
//     header when it restarts, and FFmpeg's matroska demuxer will not accept
//     a second header mid-stream. Pretending otherwise would produce a
//     process that is alive and silently publishing nothing.
//
//   * The server transcodes. Chrome's MediaRecorder does not reliably give
//     H.264, so the picture is re-encoded rather than copied. That is CPU per
//     stream, and it is the real cost of streaming from a browser.
// ─────────────────────────────────────────────────────────────────────────────

import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common'
import { spawn } from 'child_process'
import type { ChildProcessByStdio } from 'child_process'
import type { Readable, Writable } from 'stream'
import { randomBytes } from 'crypto'
import { buildEncoderArgs, suggestedBitrate, type Destination } from '@glorycast/encoder'

/**
 * stdout is discarded — the picture goes to the destinations, not back to us —
 * so this is not ChildProcessWithoutNullStreams: stdin and stderr are pipes
 * and stdout is null, and saying so keeps the writes type-checked.
 */
type EncoderProcess = ChildProcessByStdio<Writable, null, Readable>

export interface OpenIngestOptions {
  destinations: Destination[]
  width?: number
  height?: number
  fps?: number
  videoBitrate?: number
  audioBitrate?: number
}

export interface IngestSession {
  id: string
  token: string
  createdAt: Date
  startedAt: Date | null
  destinations: Destination[]
  width: number
  height: number
  fps: number
  videoBitrate: number
  audioBitrate: number
  /** Bytes accepted from the browser. */
  bytesIn: number
  /** Chunks dropped because FFmpeg could not keep up. */
  dropped: number
  state: 'waiting' | 'live' | 'stopping' | 'ended' | 'error'
  error: string | null
  proc: EncoderProcess | null
  /** Last few stderr lines, for diagnosing a failed push. */
  log: string[]
}

/** A session with no browser attached is not kept open forever. */
const JOIN_WINDOW_MS = 2 * 60 * 1000
/** How long FFmpeg gets to flush after stdin closes before it is killed. */
const FLUSH_GRACE_MS = 8000

@Injectable()
export class IngestService implements OnModuleDestroy {
  private readonly logger = new Logger('Ingest')
  private readonly sessions = new Map<string, IngestSession>()

  /** Reserve a session. The browser then connects with the token. */
  open(opts: OpenIngestOptions): IngestSession {
    if (!opts.destinations?.length) {
      throw new Error('A stream needs at least one destination.')
    }
    const width  = opts.width  ?? 1920
    const height = opts.height ?? 1080
    const fps    = opts.fps    ?? 30

    const session: IngestSession = {
      id: randomBytes(9).toString('base64url'),
      token: randomBytes(24).toString('base64url'),
      createdAt: new Date(),
      startedAt: null,
      destinations: opts.destinations,
      width, height, fps,
      videoBitrate: opts.videoBitrate ?? suggestedBitrate(width, height, fps),
      audioBitrate: opts.audioBitrate ?? 160,
      bytesIn: 0,
      dropped: 0,
      state: 'waiting',
      error: null,
      proc: null,
      log: [],
    }
    this.sessions.set(session.id, session)

    // A reserved session that nobody joins is a leak, and on a paid host a
    // slow one.
    setTimeout(() => {
      const s = this.sessions.get(session.id)
      if (s && s.state === 'waiting') {
        this.sessions.delete(s.id)
        this.logger.log(`session ${s.id} expired unjoined`)
      }
    }, JOIN_WINDOW_MS).unref?.()

    return session
  }

  get(id: string): IngestSession | undefined {
    return this.sessions.get(id)
  }

  /** Session for a token, or undefined. Constant work, no timing games. */
  bearer(token: string): IngestSession | undefined {
    for (const s of this.sessions.values()) if (s.token === token) return s
    return undefined
  }

  /**
   * Start FFmpeg for a session the browser has just joined. Returns the
   * process so the gateway can pipe into it.
   */
  start(session: IngestSession): EncoderProcess {
    if (session.proc) return session.proc

    const args = buildEncoderArgs({
      destinations: session.destinations,
      width: session.width,
      height: session.height,
      fps: session.fps,
      videoBitrate: session.videoBitrate,
      audioBitrate: session.audioBitrate,
      // veryfast is what the desktop defaults to: the point furthest to the
      // left on the speed/size curve that still looks right at these rates,
      // and on a shared host CPU is the thing in shortest supply.
      preset: process.env.INGEST_PRESET?.trim() || 'veryfast',
    })

    const bin = process.env.FFMPEG_PATH?.trim() || 'ffmpeg'
    const proc = spawn(bin, args, { stdio: ['pipe', 'ignore', 'pipe'] })

    session.proc = proc
    session.startedAt = new Date()
    session.state = 'live'
    this.logger.log(`session ${session.id} live → ${session.destinations.map(d => d.name).join(', ')}`)

    proc.stderr.on('data', (b: Buffer) => {
      for (const line of b.toString().split(/\r?\n/)) {
        if (!line.trim()) continue
        // Keep the tail only: a two-hour service would otherwise hold every
        // progress line it ever printed in memory.
        session.log.push(line)
        if (session.log.length > 40) session.log.shift()
      }
    })

    // EPIPE is what a write to a dead FFmpeg looks like. It is expected
    // during teardown and must not take the service down with it.
    proc.stdin.on('error', () => { /* handled by the exit path */ })

    proc.on('exit', (code, signal) => {
      const clean = code === 0 || signal === 'SIGTERM' || session.state === 'stopping'
      session.state = clean ? 'ended' : 'error'
      if (!clean) {
        session.error = session.log.slice(-6).join(' | ') || `FFmpeg exited with code ${code}`
        this.logger.error(`session ${session.id} failed: ${session.error}`)
      } else {
        this.logger.log(`session ${session.id} ended`)
      }
      session.proc = null
    })

    return proc
  }

  /** Write a chunk, telling the caller whether FFmpeg is keeping up. */
  write(session: IngestSession, chunk: Buffer): boolean {
    const proc = session.proc
    if (!proc || !proc.stdin.writable) return false
    session.bytesIn += chunk.length
    // Unbounded buffering here would turn a slow uplink into a memory leak
    // and then into a crash mid-service. Dropping is the lesser failure, and
    // it is counted so the producer can be told.
    if (proc.stdin.writableLength > 8 * 1024 * 1024) {
      session.dropped += 1
      return false
    }
    proc.stdin.write(chunk)
    return true
  }

  /** End a stream: let FFmpeg flush, then insist. */
  async stop(session: IngestSession): Promise<void> {
    const proc = session.proc
    if (!proc) { session.state = 'ended'; return }
    session.state = 'stopping'

    await new Promise<void>(resolve => {
      const done = () => { clearTimeout(t); resolve() }
      const t = setTimeout(() => {
        // A publish that will not close leaves a process holding the stream
        // key, and the next attempt is refused by the platform.
        this.logger.warn(`session ${session.id} did not exit; killing`)
        proc.kill('SIGKILL')
        resolve()
      }, FLUSH_GRACE_MS)
      proc.once('exit', done)
      try { proc.stdin.end() } catch { /* already gone */ }
    })
    this.sessions.delete(session.id)
  }

  list(): IngestSession[] {
    return [...this.sessions.values()]
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all(this.list().map(s => this.stop(s)))
  }
}
