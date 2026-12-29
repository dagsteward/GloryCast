import { useState } from 'react'
import { ArrowRight } from 'lucide-react'
import type { CompositorController } from '../../hooks/useCompositor'
import { useMediaEngine } from '../../hooks/useMediaEngine'
import { TBar } from './TBar'
import { cn } from '../../lib/utils'

/** UI label → compositor transition. "MOVE" is a slide in broadcast parlance. */
export const TRANSITIONS = [
  { label: 'Cut',  kind: 'cut'   as const },
  { label: 'Fade', kind: 'fade'  as const },
  { label: 'Move', kind: 'slide' as const },
  { label: 'Wipe', kind: 'wipe'  as const },
]

export const DURATIONS = [0.5, 1.0, 1.5, 2.0]

/**
 * How preview reaches programme.
 *
 * This used to live inside the preview panel, which made that column tall
 * enough to hang well below programme and put the most-pressed control on
 * the page inside a box about one of the two monitors it moves between. It
 * belongs across both, which is where the design has it and where a desk
 * puts it.
 */
export function TransitionBar({ compositor }: { compositor: CompositorController }) {
  const previewId = useMediaEngine(s => s.previewId)
  const [trans, setTrans] = useState<typeof TRANSITIONS[number]>(TRANSITIONS[1])
  const [duration, setDuration] = useState(1.0)
  const [busy, setBusy] = useState(false)

  const take = () => {
    if (!previewId || busy) return
    if (trans.kind === 'cut') {
      compositor.cut()
      return
    }
    // Lock TAKE for the duration of the move so a second press can't fire
    // mid-transition — a double-punched take during a service is a real risk.
    setBusy(true)
    compositor.take(trans.kind, duration * 1000)
    setTimeout(() => setBusy(false), duration * 1000)
  }

  const ready = Boolean(previewId) && !busy

  return (
    <section className="rounded-xl bg-chrome border border-white/[0.06] px-3 py-2 flex flex-wrap items-center gap-x-3 gap-y-2">
      <span className="flex items-center gap-1.5 text-[11px] font-semibold text-white/55 shrink-0">
        <ArrowRight size={13} className="text-accent" />
        Transition
      </span>

      <div className="flex items-center gap-1">
        {TRANSITIONS.map(t => (
          <button
            key={t.label}
            type="button"
            onClick={() => setTrans(t)}
            className={cn(
              'px-3 h-7 rounded-lg text-[11px] font-bold tracking-wide transition-colors',
              trans.label === t.label
                ? 'bg-[var(--gc-purple)] text-white'
                : 'bg-white/[0.05] text-white/55 hover:bg-white/10',
            )}
          >{t.label}</button>
        ))}
      </div>

      <div className="flex items-center gap-1">
        {DURATIONS.map(d => (
          <button
            key={d}
            type="button"
            onClick={() => setDuration(d)}
            disabled={trans.kind === 'cut'}
            title={trans.kind === 'cut' ? 'A cut is instant — it has no duration' : undefined}
            className={cn(
              'px-2 h-7 rounded-md text-[10.5px] font-mono transition-colors',
              trans.kind === 'cut'
                ? 'text-white/20 cursor-not-allowed'
                : duration === d
                  ? 'bg-white/15 text-white/90'
                  : 'text-white/45 hover:bg-white/[0.07]',
            )}
          >{d.toFixed(1)}s</button>
        ))}
      </div>

      {/* A cut has no midpoint, so there is nothing for a bar to sit in. */}
      <div className="flex-1 min-w-[150px] flex items-center">
        <TBar
          orientation="horizontal"
          width={220}
          disabled={!ready || trans.kind === 'cut'}
          onBegin={() => compositor.beginManual(trans.kind, duration * 1000)}
          onProgress={compositor.setProgress}
          onComplete={compositor.completeManual}
          onCancel={compositor.cancelManual}
        />
      </div>

      <button
        type="button"
        onClick={take}
        disabled={!ready}
        title={!previewId ? 'Put a source on preview first' : undefined}
        className={cn(
          'px-7 h-9 rounded-lg text-[13px] font-bold tracking-wider transition-colors shrink-0',
          !ready
            ? 'bg-white/[0.05] text-white/25 cursor-not-allowed'
            : 'bg-gradient-to-r from-purple-600 to-fuchsia-600 text-white hover:from-purple-500 hover:to-fuchsia-500',
        )}
      >
        {busy ? `${trans.label}\u2026` : 'TAKE'}
      </button>

      <p className="basis-full text-[9.5px] text-white/30 leading-snug">
        TAKE runs the set duration. Drag the bar to mix by hand and hold part-way.
      </p>
    </section>
  )
}
