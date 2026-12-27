import { useEffect, useRef, useState } from 'react'
import { Check, Monitor, Plus, Smartphone, Square as SquareIcon, Trash2, X } from 'lucide-react'
import { useFormatStore, OUTPUT_FORMATS, type OutputFormat } from '../../stores/formatStore'
import { cn } from '../../lib/utils'

// ─────────────────────────────────────────────────────────────────────────────
// FormatPicker — the shape of the programme.
//
// One control wherever output is set, because the format is a property of
// the production. Setting it in two places invites them to disagree, and a
// graphic composed against one frame going out against another is the sort
// of fault nobody sees until it is live.
// ─────────────────────────────────────────────────────────────────────────────

function iconFor(f: OutputFormat) {
  const r = f.width / f.height
  if (r > 1.2) return Monitor
  if (r < 0.9) return Smartphone
  return SquareIcon
}

export function FormatPicker({ compact = false }: { compact?: boolean }) {
  const format    = useFormatStore(s => s.format)
  const custom    = useFormatStore(s => s.custom)
  const setFormat = useFormatStore(s => s.setFormat)
  const addCustom = useFormatStore(s => s.addCustom)
  const removeCustom = useFormatStore(s => s.removeCustom)
  const refusal      = useFormatStore(s => s.refusal)
  const dismiss      = useFormatStore(s => s.dismissRefusal)

  // 16:9 is what a programme is unless someone deliberately changed it, so
  // anything else is worth saying out loud.
  const wide = Math.abs(format.width / format.height - 16 / 9) < 0.01

  const [open, setOpen] = useState(false)
  const [w, setW] = useState('')
  const [h, setH] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  const Icon = iconFor(format)

  const submitCustom = () => {
    const made = addCustom(Number(w), Number(h))
    if (!made) {
      setErr('Give a size between 128 and 7680 on each side.')
      return
    }
    setW(''); setH(''); setErr(null); setOpen(false)
  }

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen(o => !o)}
        title={wide
          ? `Output format — ${format.width} × ${format.height}`
          : `Programme is ${format.ratio.replace(/ /g, '')} — ${format.width} × ${format.height}. Every output and recording is this shape.`}
        className={cn('flex items-center gap-1.5 rounded-lg transition-colors',
          compact ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1.5 text-[11.5px]',
          // A programme that is not 16:9 is stated, not left to be noticed.
          // This is how a vertical output went unremarked for a whole
          // session and read as the app changing it by itself: nothing on
          // screen said the programme had stopped being widescreen.
          wide
            ? 'bg-well hover:bg-white/[0.12] text-white/75'
            : 'bg-amber-500/15 border border-amber-400/40 text-amber-200 hover:bg-amber-500/25',
        )}
      >
        <Icon size={compact ? 11 : 12} />
        <span className="font-medium">{format.label}</span>
        {!wide && <span className="font-mono text-[9.5px] opacity-80">{format.ratio.replace(/ /g, '')}</span>}
        {!compact && (
          <span className="text-white/35 font-mono text-[10px]">
            {format.width}×{format.height}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1.5 z-50 w-[300px] rounded-xl bg-chrome border border-white/[0.1] shadow-2xl p-2">
          <div className="flex items-center justify-between px-1.5 pb-1.5">
            <span className="text-[10px] uppercase tracking-wider text-white/40">Output format</span>
            <button onClick={() => setOpen(false)} className="text-white/30 hover:text-white/70">
              <X size={12} />
            </button>
          </div>

          {/* A declined change says so here. Silently ignoring the click
              would look like the app had frozen, and the operator would
              keep pressing it during a live show. */}
          {refusal && (
            <div className="mb-1.5 rounded-lg bg-amber-500/10 border border-amber-500/25 px-2.5 py-2">
              <p className="text-[11px] leading-snug text-amber-200/90">{refusal}</p>
              <button
                onClick={dismiss}
                className="mt-1.5 text-[10px] uppercase tracking-wider text-amber-200/60 hover:text-amber-200"
              >
                Dismiss
              </button>
            </div>
          )}

          <div className="max-h-[260px] overflow-y-auto space-y-0.5">
            {[...OUTPUT_FORMATS, ...custom].map(f => {
              const FIcon = iconFor(f)
              const active = f.id === format.id
              return (
                <button
                  key={f.id}
                  onClick={() => { setFormat(f.id); setOpen(false) }}
                  className={cn('group w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left transition-colors',
                    active ? 'bg-purple-600/25 ring-1 ring-purple-500/40' : 'hover:bg-white/[0.06]')}
                >
                  <FIcon size={13} className={active ? 'text-purple-300' : 'text-white/40'} />
                  <div className="min-w-0 flex-1">
                    <p className={cn('text-[12px] truncate', active ? 'text-white font-medium' : 'text-white/80')}>
                      {f.label}
                      <span className="ml-1.5 text-[10px] font-mono text-white/35">
                        {f.width}×{f.height}
                      </span>
                    </p>
                    <p className="text-[10px] text-white/35 truncate">{f.hint}</p>
                  </div>
                  {active && <Check size={12} className="text-purple-300 shrink-0" />}
                  {f.id.startsWith('custom-') && !active && (
                    <span
                      role="button"
                      tabIndex={0}
                      onClick={e => { e.stopPropagation(); removeCustom(f.id) }}
                      onKeyDown={e => { if (e.key === 'Enter') { e.stopPropagation(); removeCustom(f.id) } }}
                      title="Remove this size"
                      className="p-0.5 rounded text-white/25 hover:text-red-400 opacity-0 group-hover:opacity-100 shrink-0"
                    ><Trash2 size={11} /></span>
                  )}
                </button>
              )
            })}
          </div>

          {/* Anything the presets do not cover: an LED wall, a lobby screen,
              a platform that wants a shape nobody anticipated. */}
          <div className="mt-1.5 pt-1.5 border-t border-white/[0.07] px-1.5 pb-0.5">
            <span className="text-[10px] uppercase tracking-wider text-white/40">Custom size</span>
            <div className="mt-1.5 flex items-center gap-1.5">
              <input
                value={w} onChange={e => { setW(e.target.value.replace(/\D/g, '')); setErr(null) }}
                onKeyDown={e => e.key === 'Enter' && submitCustom()}
                placeholder="Width" inputMode="numeric"
                className="w-full min-w-0 px-2 py-1.5 rounded-md bg-well text-[11.5px] text-white/85 placeholder:text-white/25 outline-none focus:ring-1 focus:ring-purple-500/50"
              />
              <span className="text-white/25 text-[11px]">×</span>
              <input
                value={h} onChange={e => { setH(e.target.value.replace(/\D/g, '')); setErr(null) }}
                onKeyDown={e => e.key === 'Enter' && submitCustom()}
                placeholder="Height" inputMode="numeric"
                className="w-full min-w-0 px-2 py-1.5 rounded-md bg-well text-[11.5px] text-white/85 placeholder:text-white/25 outline-none focus:ring-1 focus:ring-purple-500/50"
              />
              <button
                onClick={submitCustom}
                disabled={!w || !h}
                title="Add this size"
                className="p-1.5 rounded-md bg-purple-600 hover:bg-purple-500 text-white disabled:opacity-25 shrink-0 transition-colors"
              ><Plus size={12} /></button>
            </div>
            {err && <p className="text-[10px] text-amber-400 mt-1">{err}</p>}
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * A frame of the current output shape. Wrap anything that must be the shape
 * of the programme — a monitor, a stage, a player — rather than hard-coding
 * aspect-video, which is a lie on a vertical production.
 */
export function FormatFrame({ children, className }: { children: React.ReactNode; className?: string }) {
  const format = useFormatStore(s => s.format)
  return (
    <div className={cn('relative mx-auto', className)}
      style={{ aspectRatio: format.ratio, maxWidth: '100%', maxHeight: '100%' }}>
      {children}
    </div>
  )
}
