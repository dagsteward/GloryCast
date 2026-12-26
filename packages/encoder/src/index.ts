// ─────────────────────────────────────────────────────────────────────────────
// Encoder settings, shared by the desktop app and the cloud ingest service.
//
// These began life inside the Electron main process. A browser cannot speak
// RTMP — no API exists — so streaming from the browser means the picture
// leaves as encoded chunks and a server does the pushing. That server has to
// produce byte-for-byte the same output as the desktop does, or "the same
// product in the browser" is a claim rather than a fact.
//
// Keeping one argument builder is what makes that true. Nothing here touches
// Electron or the DOM; it is pure string building, which is also why it can
// be tested without starting either.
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
    // empty_moov is deliberately absent here, and present on the direct
    // write below. Under the tee muxer it produces an undecodable file
    // whenever the capture has no audio track — 950KB of data that no
    // player will open. frag_keyframe alone survives that case and still
    // writes fragments as it goes, so a crash costs the tail rather than
    // the recording.
    outputs.push(`[f=mp4:movflags=+frag_keyframe]${teePath(config.recordPath)}`)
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

  // Nowhere to send the output.
  //
  // Without this the function returned a perfectly ordinary command line
  // ending in an empty string for the output path, and FFmpeg failed on it
  // with something unrelated-looking. The caller in the main process does
  // guard, but nothing else did — not the verification script, and not
  // anything written against this package later. Refusing here puts the
  // check where the mistake is made.
  if (outputs.length === 0 && !config.recordPath && !config.bufferDir) {
    throw new Error(
      'Nothing to encode to: give at least one destination, a recordPath, or a bufferDir.',
    )
  }

  if (outputs.length === 1 && !config.recordPath && !config.bufferDir) {
    // Single destination — skip the tee muxer entirely.
    args.push('-f', 'flv', config.destinations[0].url)
  } else if (config.recordPath && config.destinations.length === 0 && !config.bufferDir) {
    // Recording and nothing else: write the file directly rather than
    // through a tee with one branch. Besides avoiding the muxer's
    // single-stream bug, it is the only way to keep empty_moov, which is
    // what makes a half-written recording playable after a crash — the
    // case that matters most for an archive nobody can re-run.
    args.push(
      '-movflags', '+frag_keyframe+empty_moov+default_base_moof',
      '-map', '0:v', '-map', '0:a?',
      '-f', 'mp4', config.recordPath,
    )
  } else {
    // onfail=ignore keeps the service on air if one platform rejects us.
    // '0:a?' — the trailing question mark makes the audio map optional.
    // Without it a capture carrying no audio track is fatal: FFmpeg refuses
    // the whole output with "Stream map '0:a' matches no streams" and exits
    // before writing a byte. That is not a corner case. A canvas feed with
    // no microphone added yet has no audio stream at all, so recording a
    // holding slide, or going live before anyone has plugged a mic in,
    // killed the encoder instantly — and because it died during startup it
    // never reached the running state that reports errors, so the UI sat
    // showing a healthy counter over a process that had already exited.
    args.push('-f', 'tee', '-map', '0:v', '-map', '0:a?', outputs.join('|'))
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
