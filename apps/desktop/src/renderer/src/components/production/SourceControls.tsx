/**
 * The controls inside the large source panel.
 *
 * Everything here also exists, in some form, as a tiny badge on the source's
 * card. On a card there is room for an icon; here there is room for a label,
 * which is what an operator working in a dark booth can actually read.
 */
import { useEffect, useRef, useState } from 'react'
import { Play, Pause, Volume2, VolumeX, Headphones, Trash2, Wand2, ChevronLeft, ChevronRight } from 'lucide-react'
import { useMediaEngine, getMediaElement, type MediaSourceMeta, type SourceFit } from '../../hooks/useMediaEngine'
import { getAudioMixer } from '../../hooks/useAudioMixer'
import { ChromaControl } from './ChromaControl'
import { cn } from '../../lib/utils'

const btn = 'h-9 px-3.5 rounded-lg text-[13px] font-semibold flex items-center gap-2 transition-colors disabled:opacity-40 disabled:cursor-not-allowed'
const quiet = 'bg-white/10 text-white/90 hover:bg-white/20'

const clock = (s: number): string => {
  const t = Math.max(0, Math.floor(s)), h = Math.floor(t / 3600)
  const mm = String(Math.floor((t % 3600) / 60)).padStart(h ? 2 : 1, '0')
  return `${h ? `${h}:` : ''}${mm}:${String(t % 60).padStart(2, '0')}`
}

const Label = ({ children }: { children: string }) =>
  <span className="w-16 shrink-0 text-[12px] font-semibold text-white/70">{children}</span>

function Transport({ playing, time, duration, live, disabled, onToggle, onSeek, onLive }: {
  playing: boolean; time: number; duration: number; live?: boolean; disabled?: boolean
  onToggle: () => void; onSeek: (s: number) => void; onLive?: () => void
}) {
  // While the handle is held it shows where it will land, not where the
  // video is; otherwise the next report snatches it back mid-drag.
  const [drag, setDrag] = useState<number | null>(null)
  const drop = () => { if (drag !== null) { onSeek(drag); setDrag(null) } }
  return (
    <div className="flex items-center gap-3">
      <button onClick={onToggle} disabled={disabled} className={cn(btn, 'bg-purple-600 text-white hover:bg-purple-500')}>
        {playing ? <Pause size={16} /> : <Play size={16} />}{playing ? 'Pause' : 'Play'}
      </button>
      {live ? (
        <button onClick={onLive} title="Jump to the newest moment of the stream" className={cn(btn, 'bg-red-600 text-white hover:bg-red-500')}>
          Go to live
        </button>
      ) : (
        <>
          <span className="text-[13px] font-mono tabular-nums text-white/90">{clock(drag ?? time)}</span>
          <input type="range" min={0} max={duration || 1} step={0.1} value={drag ?? Math.min(time, duration || 1)}
                 disabled={disabled || !duration} aria-label="Position"
                 onChange={e => setDrag(+e.target.value)} onPointerUp={drop} onKeyUp={drop} onBlur={drop}
                 className="h-2 flex-1 min-w-0 accent-purple-500" />
          <span className="text-[13px] font-mono tabular-nums text-white/70">{clock(duration)}</span>
        </>
      )}
    </div>
  )
}

/** An online video, driven on its own page. */
export function WebVideoTransport({ id }: { id: string }) {
  type State = Parameters<Parameters<NonNullable<NonNullable<typeof window.glorycast>['browserSource']>['onMedia']>[0]>[0]
  const [m, setM] = useState<State | null>(null)
  const api = window.glorycast?.browserSource
  useEffect(() => api?.onMedia?.(f => { if (f.id === id) setM(f) }), [api, id])
  if (m?.error) {
    return <p className="text-[13px] text-amber-200">The player says: “{m.error}”. If its owner does not allow
      embedding, add the page as a Browser Source instead.</p>
  }
  return (
    <div>
      <Transport playing={m?.playing ?? false} time={m?.time ?? 0} duration={m?.duration ?? 0} live={m?.live}
                 disabled={!m?.found}
                 onToggle={() => void api?.media?.(id, { do: m?.playing ? 'pause' : 'play' })}
                 onSeek={to => void api?.media?.(id, { do: 'seek', to })}
                 onLive={() => void api?.media?.(id, { do: 'live' })} />
      {m && !m.found && <p className="mt-2 text-[12px] text-white/70">No video on this page yet. You can click into
        the picture above to get to one.</p>}
    </div>
  )
}

/** An imported clip, driven through its own element. */
function ClipTransport({ source }: { source: MediaSourceMeta }) {
  const toggle = useMediaEngine(s => s.toggleMediaPlayback)
  const seek = useMediaEngine(s => s.seekMedia)
  const [at, setAt] = useState({ time: 0, duration: 0 })
  useEffect(() => {
    const t = setInterval(() => {
      const v = getMediaElement(source.id)
      if (v) setAt({ time: v.currentTime, duration: Number.isFinite(v.duration) ? v.duration : 0 })
    }, 250)
    return () => clearInterval(t)
  }, [source.id])
  return <Transport playing={source.playing ?? false} {...at} onToggle={() => toggle(source.id)} onSeek={s => seek(source.id, s)} />
}

/** This source's channel on the desk, and whether this machine can hear it. */
function Sound({ source }: { source: MediaSourceMeta }) {
  const mixer = getAudioMixer()
  const [, redraw] = useState(0)
  const bar = useRef<HTMLDivElement>(null)
  const ch = mixer?.getChannels().find(c => c.id === source.id)

  useEffect(() => {
    let raf = 0
    const tick = () => {
      const l = getAudioMixer()?.readLevels()[source.id]
      if (bar.current) bar.current.style.width = // Decibels, -60 (silence) to 0 (full scale).
        `${Math.max(0, Math.min(1, ((l?.peak ?? -60) + 60) / 60)) * 100}%`
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [source.id])

  if (!mixer || !ch) return null
  const act = (fn: () => void) => { void mixer.resume(); fn(); redraw(n => n + 1) }
  return (
    <div className="flex items-center gap-3">
      <Label>Sound</Label>
      <button onClick={() => act(() => mixer.setMuted(source.id, !ch.muted))}
              className={cn(btn, ch.muted ? 'bg-red-600 text-white' : quiet)}>
        {ch.muted ? <VolumeX size={16} /> : <Volume2 size={16} />}{ch.muted ? 'Muted' : 'Mute'}
      </button>
      <input type="range" min={0} max={1.5} step={0.01} value={ch.gain} aria-label="Volume"
             onChange={e => act(() => mixer.setGain(source.id, +e.target.value))}
             className="h-2 flex-1 min-w-0 accent-emerald-500" />
      <span className="w-11 text-right text-[13px] font-mono tabular-nums text-white/90">{Math.round(ch.gain * 100)}%</span>
      <div title="Level" className="h-2.5 w-28 shrink-0 overflow-hidden rounded-full bg-white/10">
        <div ref={bar} className="h-full bg-emerald-400" />
      </div>
      <button onClick={() => act(() => mixer.setMonitor(!mixer.monitoring))}
              title="Play the mix through this computer's speakers. What goes to the stream does not change."
              className={cn(btn, 'shrink-0', mixer.monitoring ? 'bg-amber-400 text-black' : quiet)}>
        <Headphones size={16} />{mixer.monitoring ? 'Listening' : 'Listen here'}
      </button>
    </div>
  )
}

const FITS: { id: SourceFit; label: string }[] = [
  { id: 'contain', label: 'Show all' }, { id: 'blur', label: 'Blur edges' },
  { id: 'cover', label: 'Fill & crop' }, { id: 'fill', label: 'Stretch' },
]

/** Types with a background that can be taken away. */
const KEYABLE = ['camera', 'ndi', 'network', 'media', 'screen', 'guest', 'browser', 'image', 'pattern']

export function SourceControls({ source, onRemoved }: { source: MediaSourceMeta; onRemoved: () => void }) {
  const { previewId, programId, assignToPreview, assignToProgram, setSourceFit, showSlide, removeSource } = useMediaEngine()
  const [keying, setKeying] = useState(false)
  const [sure, setSure] = useState(false)
  const onAir = programId === source.id
  const spec = source.spec
  const keyed = source.chroma?.enabled || source.removeBackground

  return (
    <div className="space-y-3 border-t border-white/15 bg-chrome px-4 py-3">
      {source.error && <p className="text-[13px] text-amber-200">{source.error}</p>}
      {source.type === 'media' && <ClipTransport source={source} />}
      {spec?.kind === 'browser' && spec.player && <WebVideoTransport id={source.id} />}
      {spec?.kind === 'presentation' && (
        <div className="flex items-center gap-3">
          <Label>Slide</Label>
          <button onClick={() => showSlide(source.id, (spec.page ?? 1) - 1)} disabled={(spec.page ?? 1) <= 1}
                  className={cn(btn, quiet)}><ChevronLeft size={16} />Previous</button>
          <span className="text-[14px] font-mono tabular-nums text-white">{spec.page ?? 1} / {spec.pages}</span>
          <button onClick={() => showSlide(source.id, (spec.page ?? 1) + 1)} disabled={(spec.page ?? 1) >= spec.pages}
                  className={cn(btn, quiet)}>Next<ChevronRight size={16} /></button>
        </div>
      )}
      {source.hasAudio && <Sound source={source} />}
      {source.hasVideo && (
        <div className="flex flex-wrap items-center gap-2">
          <Label>Picture</Label>
          {FITS.map(f => (
            <button key={f.id} onClick={() => setSourceFit(source.id, f.id)} aria-pressed={(source.fit ?? 'contain') === f.id}
                    className={cn(btn, (source.fit ?? 'contain') === f.id ? 'bg-purple-600 text-white' : quiet)}>{f.label}</button>
          ))}
          {KEYABLE.includes(source.type) && (
            <button onClick={() => setKeying(k => !k)} aria-expanded={keying}
                    className={cn(btn, keyed ? 'bg-emerald-600 text-white' : quiet)}>
              <Wand2 size={16} />Background
            </button>
          )}
        </div>
      )}
      {keying && <div className="max-h-64 w-72 overflow-y-auto rounded-lg border border-white/15 p-3"><ChromaControl sourceId={source.id} /></div>}
      <div className="flex items-center gap-2 border-t border-white/10 pt-3">
        {source.hasVideo && (
          <>
            <button onClick={() => assignToPreview(source.id)} disabled={previewId === source.id}
                    className={cn(btn, 'bg-emerald-600 text-white hover:bg-emerald-500')}>
              {previewId === source.id ? 'On Preview' : 'Send to Preview'}
            </button>
            <button onClick={() => assignToProgram(source.id)} disabled={onAir}
                    className={cn(btn, 'bg-red-600 text-white hover:bg-red-500')}>
              {onAir ? 'On Program' : 'Send to Program'}
            </button>
          </>
        )}
        <button
          onClick={() => {
            // Two presses on air: one would take the picture off the stream.
            if (onAir && !sure) { setSure(true); return }
            removeSource(source.id); onRemoved()
          }}
          onBlur={() => setSure(false)}
          className={cn(btn, 'ml-auto', sure ? 'bg-red-600 text-white' : 'bg-white/10 text-red-200 hover:bg-red-600 hover:text-white')}
        >
          <Trash2 size={16} />{sure ? 'On air — press again to remove' : 'Remove source'}
        </button>
      </div>
    </div>
  )
}
