import { useEffect, useRef, useState } from 'react'
import { ImageUp, Pencil, X } from 'lucide-react'
import { GRAPHIC_THEMES, type GraphicDef, type GraphicStyle } from '@glorycast/media-engine'
import { useGraphicsStore } from '../../stores/graphicsStore'
import { cn } from '../../lib/utils'
import { GraphicPreview } from './GraphicPreview'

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

/** Plates that hold white type legibly over video, plus a clean white. */
const BACKGROUND_SWATCHES: { hex: string; label: string }[] = [
  { hex: '#0a0a12', label: 'Ink' },
  { hex: '#111827', label: 'Charcoal' },
  { hex: '#0b2545', label: 'Navy' },
  { hex: '#1b1035', label: 'Aubergine' },
  { hex: '#0f2a22', label: 'Forest' },
  { hex: '#3b0a0a', label: 'Oxblood' },
  { hex: '#7c3aed', label: 'Violet' },
  { hex: '#b45309', label: 'Amber' },
  { hex: '#f8fafc', label: 'Paper' },
]

export function GfxRow() {
  const presets = useGraphicsStore(s => s.presets)
  const live = useGraphicsStore(s => s.live)
  const show = useGraphicsStore(s => s.show)
  const hide = useGraphicsStore(s => s.hide)
  const updatePreset = useGraphicsStore(s => s.updatePreset)

  /** Index of the slot being edited, or null. */
  const [editing, setEditing] = useState<number | null>(null)
  const [draft, setDraft] = useState<GraphicDef | null>(null)
  const [draftLabel, setDraftLabel] = useState('')
  const rowRef = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const openEditor = (i: number) => {
    const p = presets[i]
    if (!p) return
    setEditing(i)
    setDraft({ ...p.def })
    setDraftLabel(p.label)
  }

  const closeEditor = () => { setEditing(null); setDraft(null) }

  /**
   * Commit as the producer types. A graphic on air has to track the
   * correction immediately; waiting for a Save button means the wrong name
   * stays in front of the congregation while someone hunts for it.
   */
  const patch = (next: Partial<GraphicDef>, label?: string) => {
    if (editing === null || !draft) return
    const merged = { ...draft, ...next }
    setDraft(merged)
    if (label !== undefined) setDraftLabel(label)
    updatePreset(presets[editing].id, merged, label)
  }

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

  const edited = editing !== null ? presets[editing] : null

  return (
    <div ref={rowRef} className="relative flex items-center gap-2 px-3 py-2 rounded-xl bg-chrome border border-white/[0.06]">
      <div className="shrink-0 pr-2 border-r border-white/[0.07]">
        <div className="text-[9px] font-bold uppercase tracking-wider text-white/45">GFX</div>
        <div className="text-[8px] text-white/25 leading-none mt-0.5">1–9 · Esc</div>
      </div>

      <div className="flex gap-1 overflow-x-auto min-w-0">
        {Array.from({ length: slots }, (_, i) => {
          const p = presets[i]
          const liveNow = isLive(i)
          return (
            <div key={i} className="relative shrink-0 group">
              <button
                onClick={() => fire(i)}
                onContextMenu={e => { e.preventDefault(); openEditor(i) }}
                disabled={!p}
                title={p ? `${p.label} — ${p.def.kind}. Right-click to edit.` : 'Empty — save a preset on the Graphics page'}
                className={cn(
                  'w-[94px] h-[34px] px-2 rounded-md border text-left transition-colors relative',
                  !p && 'border-white/[0.05] bg-well cursor-default',
                  p && !liveNow && 'border-white/[0.09] bg-well hover:bg-white/[0.08]',
                  liveNow && 'border-red-500/60 bg-red-600/25',
                )}
              >
                <span className={cn('absolute top-1 left-1.5 text-[8px] font-mono',
                  liveNow ? 'text-red-300' : 'text-white/25')}>{i + 1}</span>
                {p && (
                  <span className={cn('block pt-2.5 text-[9.5px] leading-tight truncate pr-3',
                    liveNow ? 'text-white font-semibold' : 'text-white/70')}>
                    {p.label}
                  </span>
                )}
              </button>
              {p && (
                <button
                  onClick={e => { e.stopPropagation(); openEditor(i) }}
                  title="Edit this graphic"
                  className="absolute top-0.5 right-0.5 p-1 rounded text-white/30 opacity-0 group-hover:opacity-100 hover:text-white hover:bg-white/10 transition-all"
                ><Pencil size={9} /></button>
              )}
            </div>
          )
        })}
      </div>

      <button
        onClick={hide}
        disabled={!live}
        className={cn('shrink-0 ml-auto px-3 py-1.5 rounded-md text-[10px] font-bold uppercase tracking-wider transition-colors',
          live ? 'bg-red-600 text-white hover:bg-red-500' : 'bg-white/[0.05] text-white/25 cursor-not-allowed')}
      >Clear</button>

      {draft && edited && (
        <div className="absolute left-3 right-3 top-full mt-1.5 z-30 rounded-xl bg-chrome border border-white/[0.12] shadow-2xl p-3">
          <div className="flex items-center justify-between mb-2.5">
            <div className="flex items-baseline gap-2 min-w-0">
              <span className="text-[11px] font-semibold text-white/85">Edit slot {(editing ?? 0) + 1}</span>
              <span className="text-[9.5px] text-white/35 capitalize">{draft.kind.replace('-', ' ')}</span>
              {live && live.kind === draft.kind && (
                <span className="text-[9px] font-bold uppercase tracking-wider text-red-400">On air — changes are live</span>
              )}
            </div>
            <button onClick={closeEditor} className="p-1 rounded text-white/40 hover:text-white hover:bg-white/10">
              <X size={12} />
            </button>
          </div>

          <div className="flex gap-3">
          {/* Off-air preview. Clicking a slot fires it straight to air, so
              without this there is no way to see a graphic before the
              audience does — and it is where position is set, since the
              graphic can be moved here while it is still off air. */}
          <div className="shrink-0 w-[260px]">
            <GraphicPreview
              def={draft}
              width={520}
              onMove={(x, y) => patch({ offsetX: x, offsetY: y })}
            />
          </div>

          <div className="flex-1 min-w-0">
          <div className={cn('grid gap-2.5', draft.kind === 'logo' ? 'grid-cols-2' : 'grid-cols-3')}>
            <label className="block">
              <span className="text-[9.5px] uppercase tracking-wider text-white/40">Slot name</span>
              <input
                value={draftLabel}
                onChange={e => patch({}, e.target.value)}
                className="mt-1 w-full px-2 py-1.5 rounded-md bg-well border border-white/[0.08] text-[12px] text-white/85 outline-none focus:border-purple-500/40"
              />
            </label>

            <label className="block">
              <span className="text-[9.5px] uppercase tracking-wider text-white/40">
                {draft.kind === 'lower-third' ? 'Name' : draft.kind === 'countdown' ? 'Caption' : 'Text'}
              </span>
              <input
                autoFocus
                value={draft.primary}
                onChange={e => patch({ primary: e.target.value })}
                className="mt-1 w-full px-2 py-1.5 rounded-md bg-well border border-white/[0.08] text-[12px] text-white/85 outline-none focus:border-purple-500/40"
              />
            </label>

            {(draft.kind === 'lower-third' || draft.kind === 'message') && (
              <label className="block">
                <span className="text-[9.5px] uppercase tracking-wider text-white/40">
                  {draft.kind === 'lower-third' ? 'Role' : 'Sub-line'}
                </span>
                <input
                  value={draft.secondary ?? ''}
                  onChange={e => patch({ secondary: e.target.value })}
                  className="mt-1 w-full px-2 py-1.5 rounded-md bg-well border border-white/[0.08] text-[12px] text-white/85 outline-none focus:border-purple-500/40"
                />
              </label>
            )}

            {draft.kind === 'countdown' && (
              <label className="block">
                <span className="text-[9.5px] uppercase tracking-wider text-white/40">Minutes from now</span>
                <input
                  type="number" min={1} max={120}
                  defaultValue={5}
                  onChange={e => patch({ targetAt: Date.now() + Math.max(1, +e.target.value) * 60_000 })}
                  className="mt-1 w-full px-2 py-1.5 rounded-md bg-well border border-white/[0.08] text-[12px] text-white/85 outline-none focus:border-purple-500/40"
                />
              </label>
            )}

            {draft.kind === 'logo' && (
              <>
                <label className="block">
                  <span className="text-[9.5px] uppercase tracking-wider text-white/40">Image</span>
                  <div className="mt-1 flex items-center gap-1.5">
                    <button
                      onClick={() => fileInput.current?.click()}
                      className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md bg-white/[0.06] hover:bg-white/[0.12] text-[11px] text-white/75 transition-colors"
                    ><ImageUp size={11} /> {draft.imageUrl ? 'Replace' : 'Choose image'}</button>
                    {draft.imageUrl && (
                      <button
                        onClick={() => patch({ imageUrl: undefined })}
                        title="Remove the image"
                        className="p-1.5 rounded-md text-white/35 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                      ><X size={11} /></button>
                    )}
                  </div>
                  <input
                    ref={fileInput}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={e => {
                      const f = e.target.files?.[0]
                      if (!f) return
                      // A blob URL is enough for the session. A logo chosen
                      // from the Media Library carries a gcmedia:// URL
                      // instead and survives a restart.
                      patch({ imageUrl: URL.createObjectURL(f) })
                      e.target.value = ''
                    }}
                  />
                </label>

                <label className="block">
                  <span className="text-[9.5px] uppercase tracking-wider text-white/40">
                    Size — {Math.round((draft.size ?? 0.12) * 100)}% of frame
                  </span>
                  <input
                    type="range" min={3} max={40} value={Math.round((draft.size ?? 0.12) * 100)}
                    onChange={e => patch({ size: +e.target.value / 100 })}
                    className="mt-2 w-full accent-purple-500"
                  />
                </label>

                <label className="block">
                  <span className="text-[9.5px] uppercase tracking-wider text-white/40">
                    Opacity — {Math.round((draft.opacity ?? 0.9) * 100)}%
                  </span>
                  <input
                    type="range" min={10} max={100} value={Math.round((draft.opacity ?? 0.9) * 100)}
                    onChange={e => patch({ opacity: +e.target.value / 100 })}
                    className="mt-2 w-full accent-purple-500"
                  />
                </label>
              </>
            )}

            {draft.kind === 'ticker' && (
              <label className="block">
                <span className="text-[9.5px] uppercase tracking-wider text-white/40">Speed — {draft.speed ?? 120}</span>
                <input
                  type="range" min={40} max={320} step={10} value={draft.speed ?? 120}
                  onChange={e => patch({ speed: +e.target.value })}
                  className="mt-2 w-full accent-purple-500"
                />
              </label>
            )}
          </div>

          {/* Colour and shape, so a look can be matched to the moment without
              leaving the switcher — the palette is as much part of a graphic
              as its words. */}
          {/* Background plate. The accent sets the trim; this sets the slab
              the words sit on, which is what has to match a set, a sponsor
              or a brand — and what has to get out of the way over a bright
              stage. */}
          <div className="mt-3 pt-2.5 border-t border-white/[0.07]">
            <span className="text-[9.5px] uppercase tracking-wider text-white/40">Background</span>
            <div className="flex items-center gap-1.5 mt-1.5">
              {(['solid', 'gradient', 'none'] as const).map(b => (
                <button
                  key={b}
                  onClick={() => patch({ backgroundStyle: b })}
                  className={cn(
                    'px-2.5 py-1 rounded-md text-[10px] font-medium capitalize transition-colors',
                    (draft.backgroundStyle ?? 'solid') === b
                      ? 'bg-purple-600 text-white'
                      : 'bg-white/[0.06] text-white/60 hover:bg-white/[0.12]',
                  )}
                >{b}</button>
              ))}
            </div>

            {(draft.backgroundStyle ?? 'solid') !== 'none' && (
              <>
                <div className="flex flex-wrap items-center gap-1 mt-2">
                  {BACKGROUND_SWATCHES.map(c => (
                    <button
                      key={c.hex}
                      onClick={() => patch({ background: c.hex })}
                      title={c.label}
                      aria-label={c.label}
                      className={cn(
                        'w-5 h-5 rounded-md border transition-all',
                        (draft.background ?? '#0a0a12').toLowerCase() === c.hex
                          ? 'border-white scale-110'
                          : 'border-white/15 hover:border-white/45',
                      )}
                      style={{ background: c.hex }}
                    />
                  ))}
                  <label
                    title="Pick any colour"
                    className="w-5 h-5 rounded-md border border-white/15 hover:border-white/45
                               overflow-hidden cursor-pointer relative"
                    style={{ background: 'conic-gradient(#f87171,#fbbf24,#4ade80,#60a5fa,#c084fc,#f87171)' }}
                  >
                    <input
                      type="color"
                      value={draft.background ?? '#0a0a12'}
                      onChange={e => patch({ background: e.target.value })}
                      className="absolute inset-0 opacity-0 cursor-pointer"
                    />
                  </label>
                </div>

                <div className="flex items-center gap-2 mt-2">
                  <span className="text-[9px] text-white/40 w-12 shrink-0">Opacity</span>
                  <input
                    type="range" min={0} max={100} step={1}
                    value={Math.round((draft.backgroundOpacity ?? 0.88) * 100)}
                    onChange={e => patch({ backgroundOpacity: Number(e.target.value) / 100 })}
                    className="flex-1 accent-purple-500"
                  />
                  <span className="text-[9px] font-mono tabular-nums text-white/55 w-8 text-right">
                    {Math.round((draft.backgroundOpacity ?? 0.88) * 100)}%
                  </span>
                </div>
              </>
            )}
          </div>

          <div className="flex items-start gap-5 mt-3 pt-2.5 border-t border-white/[0.07]">
            <div className="min-w-0">
              <span className="text-[9.5px] uppercase tracking-wider text-white/40">Colour</span>
              <div className="flex flex-wrap gap-1 mt-1.5">
                {Object.keys(GRAPHIC_THEMES).map(key => (
                  <button
                    key={key}
                    onClick={() => patch({ theme: key })}
                    title={key}
                    aria-label={`${key} palette`}
                    className={cn(
                      'w-5 h-5 rounded-md border transition-all capitalize',
                      draft.theme === key
                        ? 'border-white scale-110'
                        : 'border-white/15 hover:border-white/45',
                    )}
                    style={{ background: GRAPHIC_THEMES[key].accent }}
                  />
                ))}
              </div>
              <span className="block text-[9px] text-white/35 mt-1 capitalize">{draft.theme}</span>
            </div>

            {draft.kind === 'lower-third' && (
              <div className="shrink-0">
                <span className="text-[9.5px] uppercase tracking-wider text-white/40">Shape</span>
                <div className="flex gap-1 mt-1.5">
                  {(['panel', 'bar', 'minimal', 'stack'] as GraphicStyle[]).map(st => (
                    <button
                      key={st}
                      onClick={() => patch({ style: st })}
                      className={cn(
                        'px-2.5 py-1 rounded-md text-[10px] font-medium capitalize transition-colors',
                        (draft.style ?? 'panel') === st
                          ? 'bg-purple-600 text-white'
                          : 'bg-white/[0.06] text-white/60 hover:bg-white/[0.12]',
                      )}
                    >{st}</button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <p className="text-[9.5px] text-white/30 mt-2.5">
            Saved as you type. Right-click any slot to edit it.
          </p>
          </div>
          </div>
        </div>
      )}
    </div>
  )
}
