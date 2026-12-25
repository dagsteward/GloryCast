import { useEffect, useRef, useState } from 'react'
import { History, Loader2, Circle } from 'lucide-react'
import { PRIMARY_OUTPUT } from '@glorycast/media-engine'
import { useMediaEngine, getMediaElement } from '../../hooks/useMediaEngine'
import { cn } from '../../lib/utils'

/**
 * Instant replay.
 *
 * Built on the clip buffer rather than a second mechanism: a replay IS the
 * last few seconds of programme, which is exactly what the buffer already
 * holds. Grabbing it produces a file, that file becomes a source, and the
 * source lands in preview — so it is taken to air with the same TAKE and
 * the same transition as anything else, instead of a separate path that
 * behaves differently under pressure.
 *
 * The buffer is a branch of a running encoder, so replay needs one. While
 * streaming there already is one; off air, arming starts an encoder with no
 * destinations that writes only the buffer.
 */

const SPEEDS = [1, 0.5, 0.25] as const

export function ReplayBar({ streaming }: { streaming: boolean }) {
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [speed, setSpeed] = useState<number>(SPEEDS[0])
  const replayId = useRef<string | null>(null)

  const addLibraryAsset = useMediaEngine(s => s.addLibraryAsset)
  const setPreview = useMediaEngine(s => s.assignToPreview)
  const removeSource = useMediaEngine(s => s.removeSource)

  // Streaming already runs an encoder with a buffer behind it, so replay is
  // available without arming anything.
  const ready = streaming || armed

  const arm = async () => {
    const clips = window.glorycast?.clips
    const enc = window.glorycast?.encoder
    if (!clips || !enc) { setNote('Replay needs the desktop app.'); return }
    setBusy(true); setNote(null)
    try {
      const bufferDir = await clips.prepare(REPLAY_FEED)
      // No destinations and no recording: this encoder exists only to keep
      // the buffer full, which is what makes replay work off air.
      const r = await enc.start(REPLAY_FEED, {
        destinations: [], bufferDir, bufferSeconds: 120,
        width: 1280, height: 720, fps: 30,
        videoBitrate: 2500, audioBitrate: 128,
        preset: 'veryfast', encoder: 'auto', latency: 'normal',
      })
      if (!r?.ok) { setNote(r?.error ?? 'Could not arm the replay buffer.'); return }
      setArmed(true)
    } finally { setBusy(false) }
  }

  const disarm = async () => {
    await window.glorycast?.encoder?.stop(REPLAY_FEED)
    setArmed(false)
  }

  // An armed buffer holds an encoder open; leaving Production must not
  // strand it running for the rest of the session.
  useEffect(() => () => { if (armed) void window.glorycast?.encoder?.stop(REPLAY_FEED) }, [armed])

  const replay = async (seconds: number) => {
    const clips = window.glorycast?.clips
    if (!clips) { setNote('Replay needs the desktop app.'); return }
    setBusy(true); setNote(null)
    // While streaming the live buffer is the better source: it is the feed
    // that actually went out.
    const feed = streaming ? PRIMARY_OUTPUT : REPLAY_FEED
    const r = await clips.grab(feed, seconds, 'replay')
    setBusy(false)
    if (!r.ok || !r.path) { setNote(r.error ?? 'Nothing to replay yet.'); return }

    // Replace the previous replay rather than piling them up on the rail.
    if (replayId.current) removeSource(replayId.current)
    const url = `gcmedia://${encodeURI(r.path.replace(/\\/g, '/'))}`
    const id = addLibraryAsset(url, `REPLAY ${r.seconds}s`, 'video')
    replayId.current = id
    setPreview(id)

    // Slow motion is a property of the element, applied once it can accept
    // it; setting it before metadata arrives is silently dropped.
    const el = getMediaElement(id)
    if (el) {
      const apply = () => { el.playbackRate = speed }
      el.readyState >= 1 ? apply() : el.addEventListener('loadedmetadata', apply, { once: true })
    }
    setNote(`${r.seconds}s in preview${speed < 1 ? ` at ${speed}×` : ''}`)
    window.setTimeout(() => setNote(null), 5000)
  }

  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      <span className="flex items-center gap-1 text-[10px] font-bold text-white/45 shrink-0">
        {busy ? <Loader2 size={11} className="animate-spin" /> : <History size={11} />}
        REPLAY
      </span>

      {[10, 20, 30].map(s => (
        <button
          key={s}
          onClick={() => replay(s)}
          disabled={!ready || busy}
          title={ready ? `Put the last ${s} seconds into preview` : 'Arm the buffer, or go live, first'}
          className="px-2 py-1 rounded text-[10px] font-bold bg-white/5 text-white/70 hover:bg-white/15 disabled:opacity-25 disabled:hover:bg-white/5 transition-colors"
        >{s}s</button>
      ))}

      <span className="flex items-center gap-0.5 ml-1">
        {SPEEDS.map(v => (
          <button
            key={v}
            onClick={() => setSpeed(v)}
            title={v === 1 ? 'Full speed' : `${v}× slow motion`}
            className={cn('px-1.5 py-1 rounded text-[9.5px] font-bold transition-colors',
              speed === v ? 'bg-[rgb(var(--accent))] text-white' : 'bg-white/5 text-white/45 hover:bg-white/15')}
          >{v === 1 ? '1×' : `${v}×`}</button>
        ))}
      </span>

      {!streaming && (
        <button
          onClick={() => (armed ? disarm() : arm())}
          disabled={busy}
          title={armed
            ? 'Stop buffering'
            : 'Keep a rolling buffer while off air, so replay works in rehearsal'}
          className={cn('flex items-center gap-1 px-2 py-1 rounded text-[9.5px] font-bold transition-colors',
            armed ? 'bg-red-500/20 text-red-300 hover:bg-red-500/30' : 'bg-white/5 text-white/45 hover:bg-white/15')}
        >
          <Circle size={8} className={armed ? 'fill-current' : ''} />
          {armed ? 'BUFFERING' : 'ARM'}
        </button>
      )}

      {note && <span className="text-[10px] text-white/50 truncate">{note}</span>}
    </div>
  )
}

/** Its own feed id, so arming off air never collides with a live encode. */
const REPLAY_FEED = 'replay'
