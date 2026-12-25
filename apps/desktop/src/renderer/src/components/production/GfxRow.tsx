import { useEffect } from 'react'
import { useGraphicsStore } from '../../stores/graphicsStore'
import { cn } from '../../lib/utils'

// ─────────────────────────────────────────────────────────────────────────────
// GfxRow — numbered graphics slots, fired straight to air.
//
// The Graphics page is where a look gets built; this is where it gets used.
// Mid-service nobody opens an editor to put the preacher's name up — they hit
// the slot. Keys 1-9 fire the first nine, because an operator riding audio
// with one hand needs the other on the keyboard, not hunting a button.
// ─────────────────────────────────────────────────────────────────────────────

/** Slots always shown, so the row reads as a bank rather than a list. */
const MIN_SLOTS = 12

export function GfxRow() {
  const presets = useGraphicsStore(s => s.presets)
  const live = useGraphicsStore(s => s.live)
  const show = useGraphicsStore(s => s.show)
  const hide = useGraphicsStore(s => s.hide)

  /** Live if this exact graphic is the one on the layer. */
  const isLive = (i: number) => {
    const p = presets[i]
    return !!p && !!live && live.kind === p.def.kind && live.primary === p.def.primary
  }

  const fire = (i: number) => {
    const p = presets[i]
    if (!p) return
    if (isLive(i)) hide()
    else show(p.def)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Never steal a digit the operator is typing into a field.
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key >= '1' && e.key <= '9') fire(+e.key - 1)
      // Escape clears the layer: the one thing an operator needs to find
      // instantly when a graphic is wrong on air.
      if (e.key === 'Escape' && live) hide()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const slots = Math.max(MIN_SLOTS, presets.length)

  return (
    <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-chrome border border-white/[0.06]">
      <div className="shrink-0 pr-2 border-r border-white/[0.07]">
        <div className="text-[9px] font-bold uppercase tracking-wider text-white/45">GFX</div>
        <div className="text-[8px] text-white/25 leading-none mt-0.5">1–9 · Esc</div>
      </div>

      <div className="flex gap-1 overflow-x-auto min-w-0">
        {Array.from({ length: slots }, (_, i) => {
          const p = presets[i]
          const liveNow = isLive(i)
          return (
            <button
              key={i}
              onClick={() => fire(i)}
              disabled={!p}
              title={p ? `${p.label} — ${p.def.kind}` : 'Empty — save a preset on the Graphics page'}
              className={cn(
                'shrink-0 w-[94px] h-[34px] px-2 rounded-md border text-left transition-colors relative',
                !p && 'border-white/[0.05] bg-black/20 cursor-default',
                p && !liveNow && 'border-white/[0.09] bg-well hover:bg-white/[0.08]',
                liveNow && 'border-red-500/60 bg-red-600/25',
              )}
            >
              <span className={cn('absolute top-1 left-1.5 text-[8px] font-mono',
                liveNow ? 'text-red-300' : 'text-white/25')}>{i + 1}</span>
              {p && (
                <span className={cn('block pt-2.5 text-[9.5px] leading-tight truncate',
                  liveNow ? 'text-white font-semibold' : 'text-white/70')}>
                  {p.label}
                </span>
              )}
            </button>
          )
        })}
      </div>

      <button
        onClick={hide}
        disabled={!live}
        className={cn('shrink-0 ml-auto px-3 py-1.5 rounded-md text-[10px] font-bold uppercase tracking-wider transition-colors',
          live ? 'bg-red-600 text-white hover:bg-red-500' : 'bg-white/[0.05] text-white/25 cursor-not-allowed')}
      >Clear</button>
    </div>
  )
}
