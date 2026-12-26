import { useState } from 'react'
import { Crop, RotateCcw, Check } from 'lucide-react'
import { useMediaEngine, type SourceFit } from '../../hooks/useMediaEngine'
import { cn } from '../../lib/utils'

/**
 * Framing, as a global choice rather than a per-source chore.
 *
 * Every source already carries its own fit and its own position and zoom,
 * but the default was hard-coded and the only way to change a show full of
 * sources was to click through them one at a time, every session. A producer
 * who always crops to fill, or always wants the whole frame, should say so
 * once.
 *
 * Three separate things live here on purpose:
 *   - the DEFAULT, which only new sources inherit, so changing it never
 *     disturbs what is already framed and possibly on air;
 *   - APPLY TO ALL, which deliberately does disturb them, for when the
 *     default was wrong and the show is already built;
 *   - RESET FRAMING, which drops hand-placed position and zoom and leaves
 *     the fit alone, because those are different kinds of mistake.
 */

const FITS: { id: SourceFit; label: string; hint: string }[] = [
  { id: 'contain', label: 'Fit',     hint: 'Whole picture, bars where it does not match' },
  { id: 'cover',   label: 'Fill',    hint: 'Fills the frame, edges cropped off' },
  { id: 'fill',    label: 'Stretch', hint: 'Fills the frame, picture distorted' },
  { id: 'blur',    label: 'Blur',    hint: 'Whole picture, blurred copy behind it' },
]

export function FramingPicker({ compact = false }: { compact?: boolean }) {
  const [open, setOpen] = useState(false)
  const [applied, setApplied] = useState<string | null>(null)

  const defaultFit      = useMediaEngine(s => s.defaultFit)
  const setDefaultFit   = useMediaEngine(s => s.setDefaultFit)
  const applyFitToAll   = useMediaEngine(s => s.applyFitToAll)
  const resetAllFraming = useMediaEngine(s => s.resetAllFraming)
  const count           = useMediaEngine(s => s.sources.filter(x => x.hasVideo).length)

  const current = FITS.find(f => f.id === defaultFit) ?? FITS[0]

  function flash(msg: string) {
    setApplied(msg)
    setTimeout(() => setApplied(null), 1600)
  }

  return (
    <div className="relative shrink-0">
      <button
        onClick={() => setOpen(o => !o)}
        title={`Default framing: ${current.label}`}
        className={cn(
          'flex items-center gap-1.5 rounded-md border border-white/10 text-[11px]',
          'text-white/75 hover:text-white hover:border-white/20 transition-colors',
          compact ? 'px-2 py-1' : 'px-2.5 py-1.5',
        )}
      >
        <Crop size={11} className="opacity-70" />
        <span className="font-medium">{current.label}</span>
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-8 z-40 w-64 rounded-lg bg-chrome border border-white/10 shadow-2xl p-2">
            <p className="px-1.5 pb-1.5 text-[9px] font-bold uppercase tracking-wider text-white/40">
              Default for new sources
            </p>

            <div className="space-y-0.5">
              {FITS.map(f => (
                <button
                  key={f.id}
                  onClick={() => setDefaultFit(f.id)}
                  className={cn(
                    'w-full text-left px-2 py-1.5 rounded-md transition-colors',
                    f.id === defaultFit ? 'bg-purple-600/20' : 'hover:bg-white/[0.06]',
                  )}
                >
                  <span className="flex items-center gap-1.5">
                    <span className={cn('text-[11px] font-semibold',
                      f.id === defaultFit ? 'text-purple-200' : 'text-white/85')}>{f.label}</span>
                    {f.id === defaultFit && <Check size={10} className="text-purple-300" />}
                  </span>
                  <span className="block text-[9.5px] leading-tight text-white/45 mt-0.5">{f.hint}</span>
                </button>
              ))}
            </div>

            <div className="mt-2 pt-2 border-t border-white/[0.07] space-y-1">
              <button
                disabled={!count}
                onClick={() => { applyFitToAll(defaultFit); flash(`${current.label} applied to ${count} source${count === 1 ? '' : 's'}`) }}
                className={cn(
                  'w-full px-2 py-1.5 rounded-md text-[10.5px] font-medium transition-colors',
                  count ? 'bg-white/[0.07] text-white/85 hover:bg-white/[0.12]'
                        : 'text-white/30 cursor-not-allowed',
                )}
              >
                Apply {current.label} to all {count || ''} source{count === 1 ? '' : 's'}
              </button>
              <button
                disabled={!count}
                onClick={() => { resetAllFraming(); flash('Position and zoom cleared') }}
                className={cn(
                  'w-full flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-[10.5px] font-medium transition-colors',
                  count ? 'text-white/70 hover:bg-white/[0.08] hover:text-white/90'
                        : 'text-white/30 cursor-not-allowed',
                )}
              >
                <RotateCcw size={10} /> Reset position and zoom
              </button>
            </div>

            <p className="px-1.5 pt-2 text-[9px] leading-snug text-white/35">
              Any source you have framed yourself keeps its own setting until you
              apply to all. Drag on the preview to move, scroll to zoom.
            </p>

            {applied && (
              <p className="px-1.5 pt-1.5 text-[9.5px] font-medium text-emerald-300/90">{applied}</p>
            )}
          </div>
        </>
      )}
    </div>
  )
}
