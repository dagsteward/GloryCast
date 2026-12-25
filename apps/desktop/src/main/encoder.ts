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

export interface Destination {
  id: string
  name: string
  /** Full RTMP target including the stream key. */
  url: string
}

export interface EncoderConfig {
  destinations: Destination[]
  width: number
  height: number
  fps: number
  /** Video bitrate in kbps. */
  videoBitrate: number
  /** Audio bitrate in kbps. */
  audioBitrate: number
  /** x264 preset. 'veryfast' is the sane live default. */
  preset: string
  /** Optional local recording path. */
  recordPath?: string
  /**
   * Directory for the rolling clip buffer, or omitted for none.
   *
   * The moment worth clipping is always the one that just happened, so the
   * buffer records continuously and a clip is cut out of the past rather
   * than started in advance.
   */
  bufferDir?: string
  /** How far back a clip can reach, in seconds. */
  bufferSeconds?: number
  /**
   * Encoder to use. 'auto' picks a hardware encoder when one is present and
   * falls back to libx264. Hardware frees the CPU for compositing, which on
   * a mid-range machine is the difference between 30 and 60fps on programme.
   */
  encoder?: EncoderChoice
  /**
   * Latency profile. 'normal' lets x264 use B-frames and lookahead, which is
   * worth several hundred kbps of apparent quality. 'low' gives them up for
   * responsiveness, and only matters when someone is interacting live.
   */
  latency?: 'normal' | 'low'
}

export type EncoderChoice = 'auto' | 'x264' | 'nvenc' | 'qsv' | 'amf' | 'videotoolbox'

/**
 * Bitrate guidance by pixel count and frame rate, in kbps, from what YouTube
 * and Facebook publish. Returned as a suggestion for the UI — a producer on
 * a thin uplink still has the final say.
 */
export function suggestedBitrate(width: number, height: number, fps: number): number {
  const pixels = width * height
  // Above 30fps both platforms ask for roughly half as much again.
  const rate = fps > 40 ? 1.5 : 1
  let base: number
  if (pixels >= 3840 * 2160) base = 20000
  else if (pixels >= 2560 * 1440) base = 9000
  else if (pixels >= 1920 * 1080) base = 4500
  else if (pixels >= 1280 * 720) base = 2500
  else if (pixels >= 854 * 480) base = 1000
  else base = 700
  return Math.round(base * rate)
}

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
export const BUFFER_SEGMENT_SECONDS = 2

/**
 * The container a destination needs, from its URL.
 *
 * RTMP carries FLV and nothing else. SRT and plain UDP carry MPEG-TS —
 * handing them FLV fails outright, which is the whole reason an SRT
 * destination could not simply be typed into the existing field.
 *
 * latency is in microseconds and SRT's own default (120ms) is tuned for a
 * clean link; 200ms survives a real internet path between two studios
 * without the picture breaking up, which is what SRT is for.
 */
export function muxerFor(url: string): string {
  if (url.startsWith('srt://')) return 'f=mpegts:latency=200000'
  if (url.startsWith('udp://') || url.startsWith('rtp://')) return 'f=mpegts'
  return 'f=flv'
}

export function buildEncoderArgs(
config: EncoderConfig,
resolved: Exclude<EncoderChoice, 'auto'> = 'x264',
): string[] {
  const gop = config.fps * 2
  const lowLatency = config.latency === 'low'
  const bitrate = config.videoBitrate

  const args = [
    '-hide_banner',
    '-loglevel', 'info',
    // MediaRecorder's timestamps drift and occasionally go backwards.
    // Without this a long service accumulates A/V skew that no platform
    // corrects, and the audio ends up seconds adrift by the sermon.
    '-fflags', '+genpts+discardcorrupt',
    // Read the live WebM stream from stdin.
    '-f', 'matroska',
    '-i', 'pipe:0',
  ]

  args.push(...videoArgs(config, gop, lowLatency, bitrate, resolved))

  args.push(
    // ── Audio ──
    '-c:a', 'aac',
    '-b:a', `${config.audioBitrate}k`,
    // 48kHz, not 44.1: it is what both YouTube and Facebook ask for, and
    // what every capture device produces. Resampling 48 to 44.1 costs
    // quality for nothing.
    '-ar', '48000',
    '-ac', '2',
    // Hold audio to the video clock. A live source that runs slightly fast
    // or slow drifts out of lip-sync over an hour; this stretches it
    // rather than letting the gap accumulate.
    '-af', 'aresample=async=1:min_hard_comp=0.100:first_pts=0',
  )

/**
 * A path the tee muxer will not mangle.
 *
 * Inside a tee slave specification a backslash is the escape character, so
 * a Windows path went in as C:\\Users\\... and came out as CUsers... --
 * ffmpeg then failed to open it and the whole tee collapsed, taking the
 * stream with it. Forward slashes mean the same thing to Windows and carry
 * no meaning to tee. The brackets and pipe that delimit slaves still have
 * to be escaped, which a folder name is allowed to contain.
 */
function teePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/([[\]|])/g, '\\$1')
}

  const outputs: string[] = config.destinations.map(
    d => `[${muxerFor(d.url)}:onfail=ignore]${d.url}`,
  )
  if (config.recordPath) {
    // Fragmented MP4. A normal MP4 writes its index at the end, so a crash,
    // a power cut or a force-quit leaves the entire recording unplayable —
    // the one copy of a service that cannot be repeated. Fragments are
    // written as they go, so whatever was captured survives.
    outputs.push(`[f=mp4:movflags=+frag_keyframe+empty_moov+default_base_moof]${teePath(config.recordPath)}`)
  }

  if (config.bufferDir) {
    // A ring of short MPEG-TS segments. TS because, unlike MP4, a segment is
    // self-contained and concatenates by stream copy, so cutting a clip is
    // a file operation rather than a second encode competing with the one
    // that is on air.
    //
    // segment_wrap bounds the disk: filenames cycle, so an eight-hour
    // service cannot quietly fill the drive. The segment time matches the
    // keyframe interval, so every segment starts on one and a clip is
    // frame-accurate at its edges without re-encoding.
    const span = Math.max(30, config.bufferSeconds ?? 120)
    const count = Math.ceil(span / BUFFER_SEGMENT_SECONDS) + 1
    outputs.push(
      `[f=segment:segment_time=${BUFFER_SEGMENT_SECONDS}` +
      `:segment_wrap=${count}:segment_format=mpegts` +
      `:reset_timestamps=1]${teePath(config.bufferDir)}/seg_%03d.ts`,
    )
  }

  if (outputs.length === 1 && !config.recordPath && !config.bufferDir) {
    // Single destination — skip the tee muxer entirely.
    args.push('-f', 'flv', config.destinations[0].url)
  } else {
    // onfail=ignore keeps the service on air if one platform rejects us.
    args.push('-f', 'tee', '-map', '0:v', '-map', '0:a', outputs.join('|'))
  }

  return args
}

/**
 * Video arguments for the chosen encoder. Hardware encoders take different
 * flags for the same ideas, and silently ignore x264's, so they cannot
 * share one list.
 */
function videoArgs(
config: EncoderConfig, gop: number, lowLatency: boolean, bitrate: number,
choice: Exclude<EncoderChoice, 'auto'>,
): string[] {
  const common = [
    '-pix_fmt', 'yuv420p',
    '-b:v', `${bitrate}k`,
    '-maxrate', `${bitrate}k`,
    // Two seconds of buffer. Both platforms size their jitter buffer to
    // about this, and a larger one lets quality swing visibly between
    // scenes.
    '-bufsize', `${bitrate * 2}k`,
    '-g', String(gop),
    '-keyint_min', String(gop),
    // Keyframes on a fixed cadence and nowhere else: platforms cut HLS
    // segments on keyframe boundaries, and an irregular cadence shows up
    // as stalling for viewers.
    '-sc_threshold', '0',
    '-r', String(config.fps),
  ]

  // The compositor's own size, so the stream is what was composed. Scaling
  // here would be a second resample of an already-encoded picture.
  // setsar=1 is not optional. -s scales but carries the source's sample
  // aspect through, so composing 9:16 from a 16:9 capture produced a
  // 1080x1920 frame tagged SAR 256:81 / DAR 16:9 — correct pixel count,
  // and every player would have stretched it back to a squashed wide
  // picture. On the vertical platforms that is the entire feed ruined.
  const scale = [
    '-vf', `scale=${config.width}:${config.height}:flags=bicubic,setsar=1`,
  ]

  switch (choice) {
    case 'nvenc':
      return [
        '-c:v', 'h264_nvenc',
        '-preset', lowLatency ? 'p1' : 'p5',
        '-tune', lowLatency ? 'ull' : 'hq',
        '-rc', 'cbr',
        // Two passes and look-ahead cost the GPU, not the CPU, which is
        // the whole reason for using it.
        '-multipass', lowLatency ? 'disabled' : 'qres',
        '-rc-lookahead', lowLatency ? '0' : '20',
        '-bf', lowLatency ? '0' : '2',
        '-profile:v', 'high',
        ...scale, ...common,
      ]
    case 'qsv':
      return [
        '-c:v', 'h264_qsv',
        '-preset', lowLatency ? 'veryfast' : 'medium',
        '-profile:v', 'high',
        '-look_ahead', lowLatency ? '0' : '1',
        ...scale, ...common,
      ]
    case 'amf':
      return [
        '-c:v', 'h264_amf',
        '-quality', lowLatency ? 'speed' : 'quality',
        '-rc', 'cbr',
        '-profile:v', 'high',
        ...scale, ...common,
      ]
    case 'videotoolbox':
      return [
        '-c:v', 'h264_videotoolbox',
        '-profile:v', 'high',
        '-realtime', '1',
        ...scale, ...common,
      ]
    default:
      return [
        '-c:v', 'libx264',
        '-preset', config.preset,
        // zerolatency was wrong here. It switches off B-frames and
        // lookahead, which costs real quality at a given bitrate, and buys
        // sub-second latency that matters to a video call and not at all
        // to a platform that buffers ten seconds anyway. Only used when
        // someone is genuinely interacting live.
        ...(lowLatency ? ['-tune', 'zerolatency'] : []),
        '-profile:v', 'high',
        '-level', '4.2',
        ...(lowLatency ? [] : ['-bf', '3', '-refs', '3', '-rc-lookahead', '30']),
        // True CBR. Platforms police the ceiling and will throttle or drop
        // a stream that overshoots, and VBV alone still lets it spike.
        '-x264-params', `nal-hrd=cbr:force-cfr=1:keyint=${gop}:min-keyint=${gop}`,
        ...scale, ...common,
      ]
  }
}
