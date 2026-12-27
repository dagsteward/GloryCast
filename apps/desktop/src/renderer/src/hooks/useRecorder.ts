import { useCallback, useEffect, useRef, useState } from 'react'
import { programAudioTrack } from '../lib/programAudio'
import { getCompositor } from './useCompositor'
import { getAudioMixer } from './useAudioMixer'
import { getStreamTransport } from '../lib/streamTransport'
import { bitrateFor, chooseMimeType } from './useStreamController'
import { useFormatStore } from '../stores/formatStore'

/**
 * Recording the show to disk.
 *
 * Deliberately its own encoder feed rather than a file branch on the live
 * stream's tee. A tee branch would be free, but recording could then only
 * be decided before going live: FFmpeg cannot be given a new output
 * mid-run, so arming it later would mean restarting the encoder and
 * dropping the broadcast. Producers decide to record halfway through all
 * the time. One extra encode is a fair price for a record button that can
 * never take the stream down — and for one that works with no stream at
 * all, which is most of what recording is for.
 */

const FEED = 'record'
const CHUNK_MS = 250

let _recorder: MediaRecorder | null = null
let _capture: MediaStream | null = null
let _path: string | null = null

export interface RecorderController {
  isRecording: boolean
  /** Seconds since recording began. */
  elapsed: number
  /** Where the current or last recording is being written. */
  path: string | null
  error: string | null
  start: (label?: string) => Promise<void>
  stop: () => Promise<void>
  reveal: () => void
}

export function useRecorder(): RecorderController {
  const [isRecording, setRecording] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [path, setPath] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const startedAt = useRef<number | null>(null)

  useEffect(() => {
    if (!isRecording) return
    const t = setInterval(() => {
      setElapsed(startedAt.current ? (Date.now() - startedAt.current) / 1000 : 0)
    }, 1000)
    return () => clearInterval(t)
  }, [isRecording])

  const start = useCallback(async (label?: string) => {
    setError(null)
    const api = window.glorycast
    if (!api?.recordings) { setError('Recording is only available in the desktop app.'); return }

    const compositor = getCompositor()
    if (!compositor) { setError('The compositor is not running, so there is nothing to record.'); return }

    const mimeType = chooseMimeType()
    if (!mimeType) { setError('This build has no WebM encoder available for capture.'); return }

    const transport = getStreamTransport()
    const probe = await transport.available()
    if (!probe.ok) { setError(probe.reason ?? 'Could not reach the encoder.'); return }

    try {
      // Same reason as the live path: a context created outside a gesture
      // starts suspended and records silence.
      const mixer = getAudioMixer()
      await mixer?.resume()

      const { format } = useFormatStore.getState()
      if (!compositor.getOutput(FEED)) {
        compositor.addOutput(FEED, format.width, format.height)
      }
      const out = compositor.getOutput(FEED)
      if (!out) { setError('Could not create a recording feed.'); return }

      const capture = compositor.captureOutputStream(FEED)
      if (!capture) { setError('Could not capture the recording feed.'); return }
      // The archive can carry a different mix from the broadcast: an aux
      // bus chosen on the mixer, or the master when nothing is chosen.
      const audioTrack = programAudioTrack('record')
      if (audioTrack) capture.addTrack(audioTrack)
      _capture = capture

      const target = await api.recordings.path(label)
      _path = target
      setPath(target)

      // An archive is kept, re-edited and re-uploaded, so it is worth more
      // bitrate than the live stream, which is thrown away after one pass
      // through someone's broadband.
      const bitrate = Math.round(bitrateFor(out.width, out.height, compositor.config.fps) * 1.6)

      const started = await transport.start(FEED, {
        recordPath: target,
        destinations: [],
        width: out.width,
        height: out.height,
        fps: compositor.config.fps,
        videoBitrate: bitrate,
        audioBitrate: 192,
        preset: 'veryfast',
        encoder: 'auto',
        latency: 'normal',
      })
      if (!started.ok) { setError(started.error ?? 'The recorder would not start.'); return }

      const recorder = new MediaRecorder(capture, {
        mimeType,
        videoBitsPerSecond: Math.round(bitrate * 1000 * 1.25),
        audioBitsPerSecond: 192_000,
      })
      _recorder = recorder
      recorder.ondataavailable = async (event) => {
        if (event.data.size === 0) return
        // See useStreamController: an async handler hides its own rejections,
        // and a recording that writes nothing must not look like one that works.
        try {
          transport.chunk(FEED, await event.data.arrayBuffer())
        } catch (err) {
          setError(`Could not write the recording: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      recorder.onerror = () => setError('Capture failed while recording.')
      recorder.start(CHUNK_MS)

      startedAt.current = Date.now()
      setElapsed(0)
      setRecording(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  const stop = useCallback(async () => {
    try {
      // Flush what the recorder is holding before the encoder is told to
      // finish, or the last quarter second never reaches the file.
      if (_recorder && _recorder.state !== 'inactive') {
        _recorder.requestData()
        _recorder.stop()
      }
      _recorder = null
      await new Promise(r => setTimeout(r, 300))
      await getStreamTransport().stop(FEED)
      _capture?.getTracks().forEach(t => t.stop())
      _capture = null
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      startedAt.current = null
      setRecording(false)
    }
  }, [])

  const reveal = useCallback(() => {
    void window.glorycast?.recordings?.reveal(_path ?? undefined)
  }, [])

  return { isRecording, elapsed, path, error, start, stop, reveal }
}
