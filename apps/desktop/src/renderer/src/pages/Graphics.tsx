import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Type, Radio, Timer as TimerIcon, MessageSquare, Tag,
  Play, Square, Eraser, Bookmark, Trash2,
} from 'lucide-react'
import { GRAPHIC_THEMES, GraphicsRenderer, type GraphicDef, type GraphicKind, type GraphicStyle } from '@glorycast/media-engine'
import { useGraphicsStore } from '../stores/graphicsStore'
import { cn } from '../lib/utils'

// ─────────────────────────────────────────────────────────────────────────────
// Graphics — lower thirds, ticker, countdown, notices and a corner bug.
//
// The preview is a real GraphicsRenderer, not a mock-up of one. It runs the
// same code that composites onto programme, so what the operator tunes here
// is exactly what goes to air — including the animation.
// ─────────────────────────────────────────────────────────────────────────────

const KINDS: { id: GraphicKind; label: string; icon: typeof Type; hint: string }[] = [
  { id: 'lower-third', label: 'Lower Third', icon: Type,           hint: 'Name and role' },
  { id: 'ticker',      label: 'Ticker',      icon: Radio,          hint: 'Scrolling notices' },
  { id: 'countdown',   label: 'Countdown',   icon: TimerIcon,      hint: 'Time to service' },
  { id: 'message',     label: 'Notice',      icon: MessageSquare,  hint: 'Full-screen message' },
  { id: 'bug',         label: 'Bug',         icon: Tag,            hint: 'Corner ident' },
]

const STYLES: { id: GraphicStyle; label: string }[] = [
  { id: 'panel',   label: 'Panel' },
  { id: 'bar',     label: 'Bar' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'stack',   label: 'Stack' },
]

const THEME_KEYS = Object.keys(GRAPHIC_THEMES)

/** Sensible starting content per kind, so nothing opens blank. */
const SEED: Record<GraphicKind, Partial<GraphicDef>> = {
  'lower-third': { primary: 'Pastor James Wilson', secondary: 'Senior Pastor' },
  ticker:        { primary: 'Welcome to Grace Community Church · Youth meets Wednesday 7pm · Baptism class Sunday after service', speed: 120 },
  countdown:     { primary: 'Service begins in', completeText: 'Welcome' },
  message:       { primary: 'Please stand', secondary: 'as we worship together' },
  bug:           { primary: 'GRACE COMMUNITY' },
}

/**
 * Live preview driven by its own GraphicsRenderer.
 *
 * A second instance rather than mirroring the on-air one: the operator must
 * be able to build the next graphic without it appearing on the projector.
 */
function Preview({ def, onMove }: {
  def: GraphicDef | null
  /** Drag moved the graphic. Offsets are fractions of the frame. */
  onMove?: (offsetX: number, offsetY: number) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const renderer = useRef<GraphicsRenderer | null>(null)
  // Latest def, readable from the setup effect without making it a dependency.
  const defRef = useRef(def)
  defRef.current = def

  useEffect(() => {
    // 960x540 — half the design frame, so text scales exactly and stays sharp.
    const r = new GraphicsRenderer(960, 540)
    renderer.current = r
    r.canvas.style.width = '100%'
    r.canvas.style.height = '100%'
    r.canvas.style.display = 'block'
    host.current?.appendChild(r.canvas)
    // Paint whatever is current straight away. The effect below only fires on
    // a CHANGE to def, so on a remount — StrictMode, or navigating back to
    // this page — a fresh renderer would otherwise sit blank forever.
    if (defRef.current) r.show(defRef.current)
    return () => {
      // Remove before disposing. React remounts this effect (StrictMode in
      // development, and any navigation away and back), and a disposed canvas
      // left in the DOM is stretched to full size by the CSS above — it then
      // sits on top of the live one and hides it completely.
      r.canvas.remove()
      r.dispose()
      renderer.current = null
    }
  }, [])

  useEffect(() => {
    const r = renderer.current
    if (!r) return
    if (def) r.show(def)
    else r.hide()
  }, [def])

  // Drag the graphic where it should sit, rather than typing coordinates.
  // Positioning is a judgement about the picture, so it belongs on the
  // picture.
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)
  const [dragging, setDragging] = useState(false)

  const onDown = (e: React.PointerEvent) => {
    if (!def || !onMove) return
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, y: e.clientY, ox: def.offsetX ?? 0, oy: def.offsetY ?? 0 }
    setDragging(true)
  }

  const onMovePointer = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || !onMove) return
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    // Fractions of the frame, so the position holds at any output size.
    // Clamped to a frame either way, or a graphic can be dragged off screen
    // with no way to find it again.
    const nx = Math.max(-1, Math.min(1, d.ox + (e.clientX - d.x) / r.width))
    const ny = Math.max(-1, Math.min(1, d.oy + (e.clientY - d.y) / r.height))
    onMove(nx, ny)
  }

  const onUp = () => { drag.current = null; setDragging(false) }

  return (
    <div
      onPointerDown={onDown}
      onPointerMove={onMovePointer}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onDoubleClick={() => onMove?.(0, 0)}
      className={cn(
        'relative w-full aspect-video rounded-xl overflow-hidden bg-black border touch-none',
        onMove && def ? 'cursor-move' : '',
        dragging ? 'border-purple-500/60' : 'border-white/[0.08]',
      )}
    >
      {/* A still behind the graphic: legibility over a picture is the only
          thing worth judging, and a graphic always looks fine on flat black. */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse at 30% 25%, rgba(124,58,237,0.42), transparent 58%),' +
            'radial-gradient(ellipse at 72% 70%, rgba(249,115,22,0.30), transparent 55%),' +
            'linear-gradient(160deg, #1b1033 0%, #0a0a14 60%)',
        }}
      />
      <div ref={host} className="absolute inset-0 pointer-events-none" />
      {onMove && def && (
        <span className="absolute bottom-1.5 right-2 text-[9.5px] text-white/35 pointer-events-none">
          {(def.offsetX || def.offsetY)
            ? 'Double-click to reset position'
            : 'Drag the graphic to reposition it'}
        </span>
      )}
    </div>
  )
}

export function GraphicsPage() {
  const live = useGraphicsStore(s => s.live)
  const presets = useGraphicsStore(s => s.presets)
  const show = useGraphicsStore(s => s.show)
  const hide = useGraphicsStore(s => s.hide)
  const savePreset = useGraphicsStore(s => s.savePreset)
  const removePreset = useGraphicsStore(s => s.removePreset)

  const [kind, setKind] = useState<GraphicKind>('lower-third')
  const [style, setStyle] = useState<GraphicStyle>('panel')
  const [theme, setTheme] = useState('worship')
  const [primary, setPrimary] = useState(SEED['lower-third'].primary ?? '')
  const [secondary, setSecondary] = useState(SEED['lower-third'].secondary ?? '')
  const [minutes, setMinutes] = useState(5)
  const [speed, setSpeed] = useState(120)
  const [offset, setOffset] = useState({ x: 0, y: 0 })

  // Switching kind swaps in that kind's seed content rather than carrying a
  // preacher's name over into a ticker.
  const pickKind = (k: GraphicKind) => {
    setKind(k)
    setPrimary(SEED[k].primary ?? '')
    setSecondary(SEED[k].secondary ?? '')
    if (SEED[k].speed) setSpeed(SEED[k].speed!)
  }

  const def: GraphicDef = useMemo(() => ({
    kind, style, theme,
    offsetX: offset.x, offsetY: offset.y,
    primary,
    secondary: secondary || undefined,
    speed,
    // Recomputed on every edit so the countdown preview stays truthful.
    targetAt: Date.now() + minutes * 60_000,
    completeText: SEED.countdown.completeText,
  }), [kind, style, theme, primary, secondary, minutes, speed, offset])

  const isLive = live?.kind === kind && live?.primary === primary
  const supportsStyle = kind === 'lower-third'
  const supportsSecondary = kind === 'lower-third' || kind === 'message'

  return (
    <div className="w-full h-full overflow-y-auto p-6 text-white/90">
      <div className="max-w-[1180px] mx-auto space-y-5">

        <div className="flex items-end justify-between gap-6 flex-wrap">
          <div>
            <h1 className="text-xl font-bold text-white/90">Graphics</h1>
            <p className="text-[13px] text-white/45 mt-1 max-w-xl leading-relaxed">
              Lower thirds, tickers, countdowns and notices, composited straight onto
              programme. {THEME_KEYS.length} palettes across {STYLES.length} shapes — the
              preview below is the real renderer, animation and all.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {live && (
              <span className="flex items-center gap-1.5 text-[11.5px] font-semibold text-red-400 mr-1">
                <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" /> On air
              </span>
            )}
            <button
              onClick={() => show(def)}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-[13px] font-semibold text-white transition-colors"
            ><Play size={13} /> Put on air</button>
            <button
              onClick={hide}
              disabled={!live}
              className="flex items-center gap-2 px-3 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-35 text-[13px] text-white/75 transition-colors"
            ><Square size={12} /> Take off</button>
          </div>
        </div>

        <div className="grid gap-5" style={{ gridTemplateColumns: 'minmax(0,1fr) 330px' }}>
          {/* ── Preview + kinds ── */}
          <div className="space-y-4 min-w-0">
            <Preview def={def} onMove={(x, y) => setOffset({ x, y })} />

            <div className="flex flex-wrap gap-2">
              {KINDS.map(k => (
                <button
                  key={k.id}
                  onClick={() => pickKind(k.id)}
                  className={cn(
                    'flex items-center gap-2 px-3.5 py-2 rounded-lg text-[12.5px] font-medium transition-colors border',
                    kind === k.id
                      ? 'bg-purple-600/20 border-purple-500/40 text-purple-200'
                      : 'bg-chrome border-white/[0.07] text-white/60 hover:text-white/90',
                  )}
                  title={k.hint}
                >
                  <k.icon size={13} /> {k.label}
                </button>
              ))}
            </div>

            {/* ── Themes ── */}
            <div className="rounded-xl bg-chrome border border-white/[0.06] p-4">
              <p className="text-[10.5px] uppercase tracking-wider text-white/40 mb-3">Palette</p>
              <div className="flex flex-wrap gap-2">
                {THEME_KEYS.map(key => {
                  const t = GRAPHIC_THEMES[key]
                  return (
                    <button
                      key={key}
                      onClick={() => setTheme(key)}
                      title={key}
                      className={cn(
                        'group flex items-center gap-2 pl-1.5 pr-3 py-1.5 rounded-lg border text-[12px] capitalize transition-colors',
                        theme === key
                          ? 'border-purple-500/50 bg-purple-600/15 text-white'
                          : 'border-white/[0.07] text-white/55 hover:text-white/85',
                      )}
                    >
                      <span className="w-5 h-5 rounded-md border border-white/15" style={{ background: t.accent }} />
                      {key}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>

          {/* ── Inspector ── */}
          <div className="space-y-4">
            <div className="rounded-xl bg-chrome border border-white/[0.06] p-4 space-y-3.5">
              <p className="text-[10.5px] uppercase tracking-wider text-white/40">Content</p>

              <label className="block">
                <span className="text-[11.5px] text-white/50">
                  {kind === 'lower-third' ? 'Name' : kind === 'countdown' ? 'Caption' : 'Text'}
                </span>
                <input
                  value={primary}
                  onChange={e => setPrimary(e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-lg bg-well border border-white/[0.08] text-[13px] text-white/85 outline-none focus:border-purple-500/40"
                />
              </label>

              {supportsSecondary && (
                <label className="block">
                  <span className="text-[11.5px] text-white/50">
                    {kind === 'lower-third' ? 'Role' : 'Sub-line'}
                  </span>
                  <input
                    value={secondary}
                    onChange={e => setSecondary(e.target.value)}
                    className="mt-1 w-full px-3 py-2 rounded-lg bg-well border border-white/[0.08] text-[13px] text-white/85 outline-none focus:border-purple-500/40"
                  />
                </label>
              )}

              {kind === 'countdown' && (
                <label className="block">
                  <span className="text-[11.5px] text-white/50">Minutes from now — {minutes}</span>
                  <input type="range" min={1} max={60} value={minutes}
                    onChange={e => setMinutes(+e.target.value)}
                    className="mt-2 w-full accent-purple-500" />
                </label>
              )}

              {kind === 'ticker' && (
                <label className="block">
                  <span className="text-[11.5px] text-white/50">Scroll speed — {speed}</span>
                  <input type="range" min={40} max={320} step={10} value={speed}
                    onChange={e => setSpeed(+e.target.value)}
                    className="mt-2 w-full accent-purple-500" />
                </label>
              )}

              {supportsStyle && (
                <div>
                  <span className="text-[11.5px] text-white/50">Shape</span>
                  <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                    {STYLES.map(st => (
                      <button
                        key={st.id}
                        onClick={() => setStyle(st.id)}
                        className={cn(
                          'py-1.5 rounded-md text-[11.5px] font-medium transition-colors',
                          style === st.id
                            ? 'bg-purple-600 text-white'
                            : 'bg-white/[0.06] text-white/60 hover:bg-white/[0.12]',
                        )}
                      >{st.label}</button>
                    ))}
                  </div>
                </div>
              )}

              <button
                onClick={() => savePreset(primary.slice(0, 40) || kind, def)}
                className="w-full flex items-center justify-center gap-2 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-[12.5px] text-white/75 transition-colors"
              ><Bookmark size={12} /> Save as preset</button>
            </div>

            {/* ── Presets ── */}
            <div className="rounded-xl bg-chrome border border-white/[0.06] p-4">
              <p className="text-[10.5px] uppercase tracking-wider text-white/40 mb-3">
                Presets {presets.length > 0 && `(${presets.length})`}
              </p>
              {presets.length === 0 ? (
                <p className="text-[12px] text-white/30 leading-relaxed">
                  Save a look you use every week — the preacher's strap, the welcome
                  notice — and fire it in one click.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {presets.map(p => (
                    <div key={p.id} className="flex items-center gap-2 group">
                      <button
                        onClick={() => show(p.def)}
                        className="flex-1 min-w-0 text-left px-2.5 py-2 rounded-lg bg-well hover:bg-white/[0.08] transition-colors"
                      >
                        <div className="text-[12px] text-white/80 truncate">{p.label}</div>
                        <div className="text-[10px] text-white/35 capitalize">{p.def.kind.replace('-', ' ')}</div>
                      </button>
                      <button
                        onClick={() => removePreset(p.id)}
                        className="opacity-0 group-hover:opacity-100 p-1.5 rounded text-white/35 hover:text-red-400 transition-all"
                      ><Trash2 size={12} /></button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <button
              onClick={() => useGraphicsStore.getState().clear()}
              className="w-full flex items-center justify-center gap-2 py-2 rounded-lg text-[12px] text-white/40 hover:text-red-300 hover:bg-red-500/10 transition-colors"
            ><Eraser size={12} /> Clear layer immediately</button>
          </div>
        </div>
      </div>
    </div>
  )
}
