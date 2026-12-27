import { spawn, type ChildProcess } from 'child_process'
import { EventEmitter } from 'events'
import { sep } from 'path'
import { ipcMain, type BrowserWindow } from 'electron'

// ─────────────────────────────────────────────────────────────────────────────
// Encoder — the piece that actually puts GloryCast on air.
//
// The renderer composites video on the GPU and mixes audio in Web Audio, then
// hands us encoded WebM chunks from a MediaRecorder. We transcode those to
// H.264/AAC and fan them out to every enabled RTMP destination.
//
// A single FFmpeg process with `-f tee` serves all destinations: encoding once
// and duplicating the packets costs a fraction of running one encoder per
// platform, which matters on the modest hardware most churches actually own.
// ─────────────────────────────────────────────────────────────────────────────

// The encoder's settings now live in @glorycast/encoder, so the desktop app
// and the cloud ingest service build the same FFmpeg command from the same
// code. Re-exported here because callers (and the verification script) have
// always imported them from this module.
export {
  BUFFER_SEGMENT_SECONDS,
  suggestedBitrate,
  muxerFor,
  buildEncoderArgs,
} from '@glorycast/encoder'
export type { Destination, EncoderConfig, EncoderChoice } from '@glorycast/encoder'

import { buildEncoderArgs, muxerFor, BUFFER_SEGMENT_SECONDS } from '@glorycast/encoder'
import type { EncoderConfig, Destination, EncoderChoice } from '@glorycast/encoder'

export interface EncoderStats {
  /** Frames FFmpeg has encoded. */
  frames: number
  /** Encoding rate reported by FFmpeg. */
  fps: number
  /** Current output bitrate, e.g. "6012.3kbits/s". */
  bitrate: string
  /** Wall-clock position, e.g. "00:12:34.56". */
  time: string
  /** <1.0 means the encoder is falling behind real time — the key warning. */
  speed: number
  /** Frames FFmpeg dropped to keep up. */
  dropped: number
}

export type EncoderState = 'idle' | 'starting' | 'live' | 'stopping' | 'error'

/**
 * Locate the FFmpeg binary.
 *
 * ffmpeg-static ships a binary with the app so a volunteer never has to
 * install anything — "add FFmpeg to your PATH" is not a reasonable Sunday
 * morning instruction. Inside a packaged app the binary lives in the asar
 * archive, which cannot be executed, so electron-builder unpacks it and we
 * rewrite the path accordingly. A PATH lookup remains the last resort.
 */
export function ffmpegPath(): string {
  return resolveFfmpegPath()
}

function resolveFfmpegPath(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const bundled = require('ffmpeg-static') as string | null
    if (bundled) {
      return bundled.replace('app.asar' + sep, 'app.asar.unpacked' + sep)
    }
  } catch {
    // Not installed — fall through to PATH.
  }
  return 'ffmpeg'
}

class Encoder extends EventEmitter {
  private process: ChildProcess | null = null

  /** Whether FFmpeg is running for this feed right now. */
  get live(): boolean {
    return this.process !== null
  }
  private state: EncoderState = 'idle'
  private ffmpegPath = resolveFfmpegPath()
  private available = false
  /** Tail of FFmpeg's stderr, kept so a failure can be reported usefully. */
  private stderrTail: string[] = []

  /** Hardware encoders this build of FFmpeg was compiled with. */
  private encoders: EncoderChoice[] = ['x264']

  async detect(): Promise<boolean> {
    this.available = await new Promise<boolean>((resolve) => {
      try {
        const probe = spawn(this.ffmpegPath, ['-version'], { stdio: 'ignore' })
        probe.on('close', code => resolve(code === 0))
        probe.on('error', () => resolve(false))
      } catch {
        resolve(false)
      }
    })
    if (this.available) await this.detectEncoders()
    return this.available
  }

  /**
   * Which encoders this FFmpeg actually has. Compiled-in is not the same as
   * usable — a build can list h264_nvenc on a machine with no NVIDIA card —
   * but it rules out the ones that could never work, and a real failure is
   * caught at start and falls back.
   */
  private async detectEncoders(): Promise<void> {
    const listed = await new Promise<string>((resolve) => {
      try {
        const probe = spawn(this.ffmpegPath, ['-hide_banner', '-encoders'])
        let out = ''
        probe.stdout?.on('data', (d: Buffer) => { out += d.toString() })
        probe.on('close', () => resolve(out))
        probe.on('error', () => resolve(''))
      } catch { resolve('') }
    })

    const found: EncoderChoice[] = ['x264']
    if (listed.includes('h264_nvenc')) found.push('nvenc')
    if (listed.includes('h264_qsv')) found.push('qsv')
    if (listed.includes('h264_amf')) found.push('amf')
    if (listed.includes('h264_videotoolbox')) found.push('videotoolbox')
    this.encoders = found
  }

  /** Encoders available to the UI, so it offers only what can be selected. */
  get availableEncoders(): EncoderChoice[] {
    return [...this.encoders]
  }

  /**
   * Settle 'auto' against what this machine has, in order of how well each
   * holds quality at a live bitrate. Anything explicitly chosen but absent
   * falls back to x264 rather than failing to go on air.
   */
  private resolveEncoder(choice: EncoderChoice): Exclude<EncoderChoice, 'auto'> {
    if (choice !== 'auto') {
      return this.encoders.includes(choice)
        ? choice as Exclude<EncoderChoice, 'auto'>
        : 'x264'
    }
    for (const c of ['nvenc', 'qsv', 'videotoolbox', 'amf'] as const) {
      if (this.encoders.includes(c)) return c
    }
    return 'x264'
  }

  get isAvailable(): boolean {
    return this.available
  }

  get currentState(): EncoderState {
    return this.state
  }

  /**
   * Build the FFmpeg argument list.
   *
   * Input is Matroska/WebM off the renderer's MediaRecorder. We must NOT use
   * `-re` — that paces a file at real time, and our input already arrives in
   * real time; adding it would compound latency until the stream drifts.
   */
  private buildArgs(config: EncoderConfig): string[] {
    return buildEncoderArgs(config, this.resolveEncoder(config.encoder ?? 'auto'))
  }

  async start(config: EncoderConfig): Promise<void> {
    if (this.process) throw new Error('Encoder already running')
    if (config.destinations.length === 0 && !config.recordPath && !config.bufferDir) {
      throw new Error('No destinations enabled')
    }
    if (!this.available && !(await this.detect())) {
      throw new Error(
        'FFmpeg was not found. Install FFmpeg and ensure it is on your PATH to stream or record.',
      )
    }

    this.state = 'starting'
    this.stderrTail = []

    const args = this.buildArgs(config)
    const proc = spawn(this.ffmpegPath, args, {
      stdio: ['pipe', 'ignore', 'pipe'],
    })
    this.process = proc

    proc.stderr?.setEncoding('utf8')
    proc.stderr?.on('data', (chunk: string) => {
      for (const line of chunk.split(/\r?\n|\r/)) {
        if (!line.trim()) continue

        this.stderrTail.push(line)
        if (this.stderrTail.length > 40) this.stderrTail.shift()

        const stats = parseProgress(line)
        if (stats) {
          if (this.state === 'starting') {
            this.state = 'live'
            this.emit('state', this.state)
          }
          this.emit('stats', stats)
        }
      }
    })

    // EPIPE is expected when FFmpeg exits while we are still writing; it must
    // not surface as an unhandled error and take down the main process.
    proc.stdin?.on('error', () => {})

    proc.on('error', (err) => {
      this.state = 'error'
      this.process = null
      this.emit('error', err.message)
    })

    proc.on('close', (code) => {
      const wasStopping = this.state === 'stopping'
      this.process = null
      this.state = wasStopping || code === 0 ? 'idle' : 'error'

      if (!wasStopping && code !== 0) {
        this.emit('error', this.describeFailure(code))
      }
      this.emit('state', this.state)
      this.emit('ended', { code })
    })
  }

  /**
   * Turn an FFmpeg exit into something an operator can act on. A raw exit code
   * mid-service is useless; the common failures have specific causes.
   */
  private describeFailure(code: number | null): string {
    const tail = this.stderrTail.join('\n')

    if (/Connection refused|Failed to connect|Cannot open connection/i.test(tail)) {
      return 'Could not reach the streaming server. Check the RTMP URL and your internet connection.'
    }
    if (/Invalid stream key|not authorized|403|Authentication/i.test(tail)) {
      return 'The streaming platform rejected the stream key.'
    }
    if (/No space left/i.test(tail)) {
      return 'The disk is full — recording stopped.'
    }
    const lastLine = this.stderrTail[this.stderrTail.length - 1] ?? ''
    return `Encoder exited with code ${code}. ${lastLine}`.trim()
  }

  /** Feed one MediaRecorder chunk to the encoder. */
  /**
   * The last lines FFmpeg printed, for showing an operator why a stream is
   * sitting on "Connecting…". FFmpeg explains itself perfectly well; until
   * 1.0.3 nothing ever showed what it said unless it exited non-zero, so a
   * stream that connected and then delivered nothing looked like a mystery.
   */
  diagnostics(): string[] {
    return [...this.stderrTail]
  }

  write(chunk: Buffer): void {
    const stdin = this.process?.stdin
    if (!stdin || stdin.destroyed) return
    // Backpressure is handled by Node's stream buffering; dropping chunks here
    // would corrupt the WebM container rather than merely delaying it.
    stdin.write(chunk)
  }

  async stop(): Promise<void> {
    const proc = this.process
    if (!proc) return

    this.state = 'stopping'
    this.emit('state', this.state)

    // Closing stdin lets FFmpeg flush and write a clean trailer, which matters
    // for the local recording. Only escalate if it will not exit.
    try { proc.stdin?.end() } catch { /* already closed */ }

    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try { proc.kill('SIGKILL') } catch { /* already gone */ }
        resolve()
      }, 4000)

      proc.once('close', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
}

/**
 * Parse one FFmpeg progress line.
 *
 * Returns null for anything that is not a progress update, so ordinary log
 * chatter never masquerades as telemetry.
 */
export function parseProgress(line: string): EncoderStats | null {
  if (!line.includes('frame=') || !line.includes('time=')) return null

  const num = (pattern: RegExp): number => {
    const match = line.match(pattern)
    return match ? parseFloat(match[1]) : 0
  }

  const bitrate = line.match(/bitrate=\s*(\S+)/)?.[1] ?? 'N/A'
  const time = line.match(/time=(\S+)/)?.[1] ?? '00:00:00.00'

  return {
    frames: num(/frame=\s*(\d+)/),
    fps: num(/fps=\s*([\d.]+)/),
    bitrate,
    time,
    speed: num(/speed=\s*([\d.]+)/),
    dropped: num(/drop=\s*(\d+)/),
  }
}

/**
 * One encoder per programme feed.
 *
 * A vertical feed is a separate encode, not a second destination on the wide
 * one: TikTok, Reels and Shorts want 9:16 at their own bitrate, and a tee
 * can only copy one encoded stream. Keyed by feed id so a feed can be
 * started, stopped and recovered without touching the others — losing the
 * phone feed must never take the main stream off air.
 */
const encoders = new Map<string, Encoder>()

/** The feed every installation has. Matches the compositor's PRIMARY_OUTPUT. */
const PRIMARY_FEED = 'primary'

/**
 * Is anything going out right now?
 *
 * The updater asks before it so much as checks for a new version. Nothing
 * about updating is worth interrupting a service that is on air.
 */
export function anythingEncoding(): boolean {
  for (const e of encoders.values()) if (e.live) return true
  return false
}

function encoderFor(feed: string, wire?: (e: Encoder) => void): Encoder {
  let e = encoders.get(feed)
  if (!e) {
    e = new Encoder()
    wire?.(e)
    encoders.set(feed, e)
  }
  return e
}

/** Register encoder IPC and forward its events to the given window. */
export function registerEncoder(getWindow: () => BrowserWindow | null): void {
  const send = (channel: string, payload?: unknown) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }

  // Every event names its feed, so the UI can show the phone feed failing
  // while the main stream stays up rather than reporting one broken encoder.
  const wire = (feed: string) => (e: Encoder) => {
    e.on('stats', s => send('encoder:stats', { feed, stats: s }))
    e.on('state', st => send('encoder:state', { feed, state: st }))
    e.on('error', m => send('encoder:error', { feed, error: m }))
    e.on('ended', p => send('encoder:ended', { feed, payload: p }))
  }
  const get = (feed: string) => encoderFor(feed, wire(feed))

  // Detection is a property of the machine, not of a feed.
  ipcMain.handle('encoder:available', () => get(PRIMARY_FEED).detect())

  ipcMain.handle('encoder:diagnostics', (_e, feed?: string) => {
    const f = feed ?? PRIMARY_FEED
    return { feed: f, lines: encoders.get(f)?.diagnostics() ?? [] }
  })

  ipcMain.handle('encoder:state', (_e, feed?: string) =>
    feed
      ? (encoders.get(feed)?.currentState ?? 'idle')
      : Object.fromEntries([...encoders].map(([k, v]) => [k, v.currentState])),
  )

  ipcMain.handle('encoder:start', async (_e, feed: string, config: EncoderConfig) => {
    try {
      await get(feed).start(config)
      return { ok: true as const }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('encoder:stop', async (_e, feed?: string) => {
    if (feed) await encoders.get(feed)?.stop()
    else await Promise.all([...encoders.values()].map(e => e.stop()))
    return { ok: true as const }
  })

  // Chunks arrive continuously; `on` (not `handle`) avoids a promise per chunk.
  // A chunk for a feed that is not running is dropped rather than starting
  // one: recorders keep emitting briefly after a stop.
  ipcMain.on('encoder:chunk', (_e, feed: string, chunk: ArrayBuffer) => {
    encoders.get(feed)?.write(Buffer.from(chunk))
  })
}

/** Stop the encoder during app shutdown so FFmpeg never outlives the app. */
export async function shutdownEncoder(): Promise<void> {
  await Promise.all([...encoders.values()].map(e => e.stop()))
}

/**
 * The FFmpeg argument list for a given configuration. A pure function and
 * exported on purpose: this is the part worth testing, and when it lived as
 * a private method the verification script kept its own copy, which drifted
 * until it was checking arguments the product no longer used.
 */
/** Segment length for the clip buffer. Matches the 2s keyframe interval. */
