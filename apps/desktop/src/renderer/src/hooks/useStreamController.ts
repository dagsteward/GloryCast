import { useCallback, useEffect, useState } from 'react'
import { programAudioTrack } from '../lib/programAudio'
import { PRIMARY_OUTPUT } from '@glorycast/media-engine'
import { useFormatStore } from '../stores/formatStore'
import { getCompositor } from './useCompositor'
import { getAudioMixer } from './useAudioMixer'
import { getStreamTransport, type StreamTransport } from '../lib/streamTransport'
import { useAppStore } from '../stores/appStore'
import { capBitrate } from '../lib/platformLimits'

// ─────────────────────────────────────────────────────────────────────────────
// useStreamController — going live.
//
// Chain: compositor canvas (video) + AudioMixer master bus (audio)
//        → MediaRecorder (WebM/VP8+Opus)
//        → IPC chunks → FFmpeg in the main process
//        → H.264/AAC → every enabled RTMP destination
//
// The renderer never touches the network. It produces frames; the main process
// owns the connection, so a renderer crash or reload cannot silently take the
// stream down without the encoder noticing.
// ─────────────────────────────────────────────────────────────────────────────

/** How often MediaRecorder hands us a chunk. */
const CHUNK_MS = 250

export type StreamState = 'idle' | 'starting' | 'live' | 'stopping' | 'error'

export interface StreamStats {
  frames: number
  fps: number
  bitrate: string
  time: string
  /** <1.0 means the encoder is losing ground against real time. */
  speed: number
  dropped: number
}

export interface StreamController {
  state: StreamState
  stats: StreamStats | null
  error: string | null
  /** Not a failure — something the operator should know about the encode. */
  notice: string | null
  /** False when streaming cannot start — the UI must disable Go Live. */
  encoderAvailable: boolean | null
  /**
   * Why streaming is unavailable, or null when it is available. Distinguishes
   * "you are in the browser preview" from "FFmpeg is not installed" — very
   * different problems with very different fixes.
   */
  unavailableReason: string | null
  start: () => Promise<void>
  stop: () => Promise<void>
}

/** One recorder and capture per programme feed, keyed by feed id. */
const _recorders = new Map<string, MediaRecorder>()
const _captures = new Map<string, MediaStream>()

/** Bitrate for what is actually being composed, on the platforms' figures. */
export function bitrateFor(width: number, height: number, fps: number): number {
  const pixels = width * height
  const rateScale = fps > 40 ? 1.5 : 1
  return Math.round(
    (pixels >= 3840 * 2160 ? 20000
      : pixels >= 2560 * 1440 ? 9000
      : pixels >= 1920 * 1080 ? 4500
      : pixels >= 1280 * 720 ? 2500
      : pixels >= 854 * 480 ? 1000
      : 700) * rateScale,
  )
}

/**
 * Shapes for the feeds the vertical platforms expect. 1080x1920 is what
 * TikTok, Instagram and Shorts all ingest.
 */
const VERTICAL_FEEDS: Record<string, { width: number; height: number }> = {
  vertical: { width: 1080, height: 1920 },
}

/**
 * How far back the clip button can reach. Three minutes covers the moment
 * someone noticed plus however long it takes them to reach the mouse, at a
 * few hundred MB of bounded disk.
 */
export const CLIP_BUFFER_SECONDS = 180

/** Pick the best container the runtime will actually give us. */
export function chooseMimeType(): string | null {
  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ]
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) return type
  }
  return null
}

/** The transport in use while live, so stop() ends the same one start() began. */
let _transport: StreamTransport | null = null

export function useStreamController(): StreamController {
  const [state, setState] = useState<StreamState>('idle')
  const [stats, setStats] = useState<StreamStats | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [encoderAvailable, setEncoderAvailable] = useState<boolean | null>(null)
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null)

  const destinations = useAppStore(s => s.destinations)
  const setStreaming = useAppStore(s => s.setIsStreaming)

  // ── Probe for FFmpeg once ────────────────────────────────────────────────
  useEffect(() => {
    const transport = getStreamTransport()
    void transport.available()
      .then(({ ok, reason }) => {
        setEncoderAvailable(ok)
        setUnavailableReason(ok ? null : reason ?? null)
      })
      .catch(() => {
        setEncoderAvailable(false)
        setUnavailableReason('Could not reach the encoder.')
      })
  }, [])

  // ── Subscribe to encoder events ──────────────────────────────────────────
  useEffect(() => {
    const api = window.glorycast
    if (!api) return

    // The main process wraps every encoder event as { feed, ... }, because one
    // production can run a wide feed and a vertical one at once. These handlers
    // used to cast that wrapper straight to its payload, so `state` was an
    // object, `state === 'live'` was never true, and the button sat on
    // "Connecting…" for a whole service however well the stream was going.
    const onStats = (payload: unknown) => {
      const p = payload as { feed?: string; stats?: StreamStats }
      if (p?.feed && p.feed !== PRIMARY_OUTPUT) return   // the wide feed drives the UI
      if (p?.stats) setStats(p.stats)
    }
    const onState = (payload: unknown) => {
      const p = payload as { feed?: string; state?: StreamState }
      if (p?.feed && p.feed !== PRIMARY_OUTPUT) return
      const next = p?.state
      if (!next) return
      setState(next)
      setStreaming(next === 'live')
    }
    const onError = (payload: unknown) => {
      const p = payload as { feed?: string; error?: string }
      setError(p?.error ? String(p.error) : String(payload))
      setState('error')
      setStreaming(false)
      stopRecorder()
    }

    api.on('encoder:stats', onStats)
    api.on('encoder:state', onState)
    api.on('encoder:error', onError)

    return () => {
      api.off('encoder:stats', onStats)
      api.off('encoder:state', onState)
      api.off('encoder:error', onError)
    }
  }, [setStreaming])

  const start = useCallback(async () => {
    const transport = getStreamTransport()
    const probe = await transport.available()
    if (!probe.ok) {
      setError(probe.reason ?? 'No encoder is available.')
      setState('error')
      return
    }
    _transport = transport

    const compositor = getCompositor()
    if (!compositor) {
      setError('The compositor is not running, so there is no program output to stream.')
      setState('error')
      return
    }

    const enabled = destinations.filter(d => d.enabled)
    if (enabled.length === 0) {
      setError('No stream destinations are enabled. Add one in Settings → Streaming.')
      setState('error')
      return
    }

    // Refuse to start rather than connect to a URL with a missing key: FFmpeg
    // would fail seconds later, mid-service, with an opaque error.
    const unconfigured = enabled.filter(d => !d.rtmpUrl?.trim() || !d.streamKey?.trim())
    if (unconfigured.length > 0) {
      setError(
        `Missing stream key for ${unconfigured.map(d => d.name).join(', ')}. ` +
        'Add it in Settings → Streaming.',
      )
      setState('error')
      return
    }

    // Licence gate. Deliberately checked only when STARTING: an expired
    // licence must never interrupt a broadcast already on air. A church
    // mid-service is the worst possible moment to enforce billing.
    const licence = await window.glorycast?.licence?.status().catch(() => null)
    if (licence?.blockNewBroadcast) {
      setError(licence.message)
      setState('error')
      return
    }

    const mimeType = chooseMimeType()
    if (!mimeType) {
      setError('This build has no WebM encoder available for capture.')
      setState('error')
      return
    }

    setError(null)
    setState('starting')

    try {
      // An AudioContext created before any user gesture starts suspended, and
      // a suspended context emits silence — a stream that looks fine and has
      // no sound. Resuming here, inside the click handler, is the fix.
      const mixer = getAudioMixer()
      await mixer?.resume()

      // Whatever mix the operator pointed at the stream — an aux bus for a
      // clean feed, or the master by default.
      const audioTrack = programAudioTrack('stream')

      // Destinations are grouped by the feed they carry, so one production
      // serves a wide platform and a phone-shaped one at once. Anything
      // saved before feeds existed is treated as the main programme.
      const byFeed = new Map<string, typeof enabled>()
      for (const d of enabled) {
        const feed = d.feed || PRIMARY_OUTPUT
        const list = byFeed.get(feed) ?? []
        list.push(d)
        byFeed.set(feed, list)
      }

      const { format } = useFormatStore.getState()
      const failures: string[] = []

      for (const [feed, dests] of byFeed) {
        // A feed only exists once something asks for it, so the second
        // encode is never paid for by someone streaming to one platform.
        if (feed !== PRIMARY_OUTPUT && !compositor.getOutput(feed)) {
          const shape = VERTICAL_FEEDS[feed] ?? { width: format.height, height: format.width }
          compositor.addOutput(feed, shape.width, shape.height)
        }
        const out = compositor.getOutput(feed)
        if (!out) { failures.push(`${feed}: no such programme feed`); continue }

        const capture = compositor.captureOutputStream(feed)
        if (!capture) { failures.push(`${feed}: could not capture`); continue }
        // Same mix on every feed: it is one service, not two.
        if (audioTrack) capture.addTrack(audioTrack)
        _captures.set(feed, capture)

        // What the picture deserves, then what the platforms will take.
        // One feed is encoded once and fanned out, so the ceiling is the
        // lowest among the destinations actually on it — exceeding it makes
        // the strictest platform throttle or refuse while the others look
        // fine, which is close to impossible to diagnose from the outside.
        const wanted = bitrateFor(out.width, out.height, compositor.config.fps)
        const cap = capBitrate(wanted, dests.map(d => d.id))
        const bitrate = cap.kbps
        if (cap.limitedBy) {
          setNotice(`Encoding at ${cap.kbps} kbps — ${cap.limitedBy} does not accept more. Stream it on its own feed for higher quality.`)
        }

        // Every live feed records a rolling buffer, so the clip button can
        // reach into the past. Cheap: a stream-copy branch on the tee, no
        // second encode, and the ring is bounded so it cannot fill a disk.
        const bufferDir = await window.glorycast?.clips?.prepare?.(feed)

        const started = await transport.start(feed, {
          bufferDir,
          bufferSeconds: CLIP_BUFFER_SECONDS,
          destinations: dests.map(d => ({
            id: d.id,
            name: d.name,
            // Join base URL and key, tolerating a missing or doubled slash.
            url: `${d.rtmpUrl.replace(/\/+$/, '')}/${d.streamKey.replace(/^\/+/, '')}`,
          })),
          width: out.width,
          height: out.height,
          fps: compositor.config.fps,
          // Matched to what this feed is actually composing. A flat 6000
          // starved a 4K programme and wasted half the uplink on a vertical.
          videoBitrate: bitrate,
          audioBitrate: 160,
          preset: 'veryfast',
          encoder: 'auto',
          latency: 'normal',
        })

        if (!started.ok) { failures.push(`${dests[0]?.name ?? feed}: ${started.error}`); continue }

        const recorder = new MediaRecorder(capture, {
          mimeType,
          // The capture feeding FFmpeg must carry at least what will be sent
          // out, or the encoder is re-compressing something already thrown
          // away. Headroom, since MediaRecorder treats this as a target.
          videoBitsPerSecond: Math.round(bitrate * 1000 * 1.25),
          audioBitsPerSecond: 160_000,
        })
        _recorders.set(feed, recorder)

        recorder.ondataavailable = async (event) => {
          if (event.data.size === 0) return
          // An async handler swallows its own rejections. Without this catch a
          // broken transport looks exactly like a working one: FFmpeg stays
          // connected to the platform, receives nothing, and the platform sits
          // on "connecting" forever with nothing shown to the operator.
          try {
            transport.chunk(feed, await event.data.arrayBuffer())
          } catch (err) {
            setError(`Could not send the ${feed} feed: ${err instanceof Error ? err.message : String(err)}`)
            setState('error')
          }
        }
        recorder.onerror = () => {
          setError(`Capture failed on the ${feed} feed.`)
          setState('error')
        }
        recorder.start(CHUNK_MS)
      }

      // One feed failing must not take the others off air — a phone stream
      // being refused is no reason to drop the main one.
      if (_recorders.size === 0) {
        setError(failures.join('; ') || 'No programme feed could be started.')
        setState('error')
        await (_transport ?? getStreamTransport()).stop()
        cleanupCapture()
        return
      }
      if (failures.length > 0) setError(`Streaming, but: ${failures.join('; ')}`)

    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setState('error')
      cleanupCapture()
    }
  }, [destinations])

  const stop = useCallback(async () => {
    setState('stopping')
    stopRecorder()
    // Give the recorder a moment to flush its final chunk before FFmpeg's
    // stdin closes, so the recording gets a valid trailer.
    await new Promise(resolve => setTimeout(resolve, CHUNK_MS * 2))
    await (_transport ?? getStreamTransport()).stop()
    _transport = null
    cleanupCapture()
    setStats(null)
    setState('idle')
    setStreaming(false)
  }, [setStreaming])

  return { state, stats, error, notice, encoderAvailable, unavailableReason, start, stop }
}

function stopRecorder(): void {
  for (const r of _recorders.values()) {
    if (r.state !== 'inactive') {
      try { r.stop() } catch { /* already stopped */ }
    }
  }
  _recorders.clear()
}

function cleanupCapture(): void {
  // Only stop the video tracks we created; the audio track belongs to the
  // mixer, is shared by every feed, and must keep running for the next
  // stream. Stopping it here would leave the mixer with a dead output.
  for (const capture of _captures.values()) {
    for (const track of capture.getVideoTracks()) track.stop()
  }
  _captures.clear()
}
