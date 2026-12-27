import { useEffect, useRef, useState } from 'react'
import { Smartphone, RotateCcw, ZoomIn, Scissors, Loader2, Lock } from 'lucide-react'
import { getCompositor, ensureVerticalGraphics, disposeVerticalGraphics, getVerticalGraphics} from '../../hooks/useCompositor'
import { useMediaEngine } from '../../hooks/useMediaEngine'
import { useVerticalStore, VERTICAL_FEED, VERTICAL_SHAPES } from '../../stores/verticalStore'
import { segmentedId } from '../../lib/backgroundRemover'
import { cn } from '../../lib/utils'
import { refuseVertical } from '../../lib/limits'
import { monitorFrame } from '../../lib/monitorFrame'

/**
 * The phone-shaped programme feed, beside the wide one.
 *
 * It is a monitor and a framing tool at once, because the two cannot be
 * separated in practice: filling 9:16 from a wide camera throws away about
 * two thirds of the width, and the only way to judge what should survive is
 * to watch it against the picture while dragging.
 */
export function VerticalMonitor({ streaming }: { streaming: boolean }) {
  const { enabled, shape, framing, sourceId, fit,
          setEnabled, setShape, setFraming, resetFraming, setSource, setFit } = useVerticalStore()
  const programId = useMediaEngine(s => s.programId)
  const sources = useMediaEngine(s => s.sources)
  // Audio-only sources would compose as a black frame.
  const videoSources = sources.filter(s => s.hasVideo !== false)

  const hostRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const [softness, setSoftness] = useState<number | null>(null)

  // Create or tear down the feed, and keep its shape current.
  useEffect(() => {
    const c = getCompositor()
    if (!c) return
    if (!enabled) {
      c.removeOutput(VERTICAL_FEED)
      disposeVerticalGraphics()
      return
    }
    c.addOutput(VERTICAL_FEED, shape.width, shape.height)
    // Its own graphics canvas, at its own shape. Sharing programme's would
    // crop a full-frame overlay to a third of its width.
    ensureVerticalGraphics(shape.width, shape.height)
  }, [enabled, shape.width, shape.height])

  // Attach the feed's own surface. It is the real composed output, not a
  // preview of it, so what the operator frames is exactly what is sent.
  useEffect(() => {
    const c = getCompositor()
    const host = hostRef.current
    if (!c || !host || !enabled) return
    const out = c.getOutput(VERTICAL_FEED)
    if (!out) return
    const canvas = out.canvas
    canvas.style.cssText = 'width:100%;height:100%;display:block;object-fit:contain'
    host.appendChild(canvas)
    return () => { if (canvas.parentElement === host) host.removeChild(canvas) }
  }, [enabled, shape.width, shape.height])

  // Push framing into the compositor whenever it changes.
  useEffect(() => {
    const c = getCompositor()
    if (!c || !enabled) return
    c.clearReframe(VERTICAL_FEED)
    for (const [id, f] of Object.entries(framing)) {
      c.setReframe(VERTICAL_FEED, id, f)
      // The compositor resolves framing by the texture a layer samples, and
      // a source with background removal on is sampled from its cut-out
      // instead. Without this the operator's framing is silently discarded
      // the moment they turn Auto on — the drag still moves the monitor's
      // own overlay, so it looks like the output is ignoring them.
      c.setReframe(VERTICAL_FEED, segmentedId(id), f)
    }
  }, [enabled, framing])

  // How much of the shot actually survives the crop, so a soft feed is
  // explained rather than mysterious.
  useEffect(() => {
    if (!enabled || !programId) { setSoftness(null); return }
    const c = getCompositor()
    const t = window.setInterval(() => {
      const tex = c?.sourceSize?.(programId)
      if (!tex?.width) { setSoftness(null); return }
      const f = framing[programId] ?? { x: 0, y: 0, zoom: 1 }
      const kept = (tex.width / tex.height) / (shape.width / shape.height)
      const frac = (kept > 1 ? 1 / kept : 1) / f.zoom
      setSoftness((tex.width * frac) / shape.width)
    }, 1000)
    return () => window.clearInterval(t)
  }, [enabled, programId, framing, shape.width, shape.height])

  const current = programId ? (framing[programId] ?? { x: 0, y: 0, zoom: 1 }) : null
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)

  const down = (e: React.PointerEvent) => {
    if (!programId || !current) return
    drag.current = { x: e.clientX, y: e.clientY, ox: current.x, oy: current.y }
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
  }
  const move = (e: React.PointerEvent) => {
    const d = drag.current
    const box = frameRef.current?.getBoundingClientRect()
    if (!d || !box || !programId) return
    // Dragging moves the picture, so the frame follows the hand: pulling
    // left should reveal what is to the right.
    setFraming(programId, {
      x: d.ox - (e.clientX - d.x) / box.width * 2,
      y: d.oy - (e.clientY - d.y) / box.height * 2,
    })
  }
  const up = () => { drag.current = null }

  // ── Placing graphics on this feed ──────────────────────────────────────
  // The automatic layout is a default, not a verdict: a strap that reads
  // well over a wide stage shot can land on someone's face once the same
  // show is framed for a phone, and only the operator can see that.
  const { gfx, setGfx, resetGfx } = useVerticalStore()
  const [gfxMode, setGfxMode] = useState(false)
  const gfxDrag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)

  // Push it at the feed's own graphics canvas, leaving the wide one alone.
  useEffect(() => {
    const r = getVerticalGraphics()
    if (!r) return
    r.placement = gfx
    const live = r.current
    if (live) r.show(live)
  }, [gfx.x, gfx.y, gfx.scale, enabled])

  const gDown = (e: React.PointerEvent) => {
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    gfxDrag.current = { x: e.clientX, y: e.clientY, ox: gfx.x, oy: gfx.y }
  }
  const gMove = (e: React.PointerEvent) => {
    const d = gfxDrag.current
    if (!d) return
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setGfx({ x: d.ox + (e.clientX - d.x) / r.width, y: d.oy + (e.clientY - d.y) / r.height })
  }
  const gUp = () => { gfxDrag.current = null }
  const gWheel = (e: React.WheelEvent) => {
    // Read the live value: a spin fires many events before React re-renders.
    const live = useVerticalStore.getState().gfx
    setGfx({ scale: live.scale * (e.deltaY < 0 ? 1.06 : 1 / 1.06) })
  }

  return (
    <div className={cn(
      'rounded-xl overflow-hidden border flex flex-col',
      streaming && enabled ? 'border-red-500/40' : 'border-white/10',
      'bg-chrome',
    )}>
      <div className="flex items-center justify-between px-3 h-8 border-b border-white/[0.05]">
        <span className="flex items-center gap-2 text-[12px] font-bold">
          <Smartphone size={12} className="text-white/50" />
          <span className="text-white/60">VERTICAL</span>
          <span className="text-white/40 font-medium text-[11px]">
            {enabled ? `${shape.width}×${shape.height}` : 'off'}
          </span>
        </span>
        <div className="flex items-center gap-1.5">
        {enabled && (
          <button
            onClick={() => setGfxMode(v => !v)}
            title="Place graphics on this feed — drag to move, scroll to resize"
            className={cn('text-[9px] px-1.5 py-0.5 rounded font-bold transition-colors',
              gfxMode ? 'bg-emerald-500 text-white' : 'bg-white/5 text-white/45 hover:bg-white/10')}
          >
            GFX
          </button>
        )}
        <button
          onClick={() => setEnabled(!enabled)}
          className={cn(
            'text-[10px] font-bold px-2 py-0.5 rounded transition-colors',
            enabled ? 'bg-[rgb(var(--accent))] text-white' : 'bg-white/10 text-white/60 hover:bg-white/20',
          )}
        >
          {enabled ? 'ON' : 'OFF'}
        </button>
        </div>
      </div>

      {(

        <div className="flex-1 flex flex-col gap-2 p-2 min-h-0">
          <div
            ref={frameRef}
            onPointerDown={gfxMode ? gDown : down}
            onPointerMove={gfxMode ? gMove : move}
            onPointerUp={gfxMode ? gUp : up}
            onPointerCancel={gfxMode ? gUp : up}
            onWheel={gfxMode ? gWheel : undefined}
            onDoubleClick={() => gfxMode ? resetGfx() : programId && resetFraming(programId)}
            title={gfxMode
              ? 'Drag to move the graphics · scroll to resize · double-click resets'
              : programId ? 'Drag to frame · double-click to reset' : undefined}
            className="relative mx-auto bg-black rounded-lg overflow-hidden touch-none cursor-grab active:cursor-grabbing"
            style={monitorFrame(shape.width / shape.height, '32vh')}
          >
            <div ref={hostRef} className="absolute inset-0" />
            {gfxMode && (
              <span className="absolute bottom-1 right-1.5 text-[9px] text-emerald-300 pointer-events-none font-mono whitespace-nowrap bg-black/55 px-1 rounded">
                GFX {Math.round(gfx.scale * 100)}%
              </span>
            )}
            {!programId && (
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                <span className="text-[10px] text-white/30">No Program</span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <ZoomIn size={11} className="text-white/35 shrink-0" />
            <input
              type="range" min={1} max={3} step={0.05}
              value={current?.zoom ?? 1}
              disabled={!programId}
              onChange={e => programId && setFraming(programId, { zoom: +e.target.value })}
              className="flex-1 h-1 accent-[rgb(var(--accent))] disabled:opacity-30"
            />
            <span className="text-[10px] font-mono tabular-nums text-white/45 w-8 text-right">
              {(current?.zoom ?? 1).toFixed(2)}×
            </span>
            <button
              onClick={() => programId && resetFraming(programId)}
              disabled={!programId}
              title="Reset framing"
              className="p-1 rounded hover:bg-white/10 disabled:opacity-30"
            >
              <RotateCcw size={11} className="text-white/55" />
            </button>
          </div>

          {softness !== null && softness < 0.85 && (
            <p className="text-[9.5px] text-amber-300/80 leading-snug px-0.5">
              Cropping keeps {Math.round(softness * 100)}% of the width this feed needs.
              {' '}A higher-resolution camera, or a smaller vertical size, keeps it sharp.
            </p>
          )}

          {/* Its own camera. A phone or a camera turned on its side is
              natively 9:16, so it fills the frame with nothing cropped and
              nothing upscaled — the only way this feed loses no detail at
              all. Following programme crops the wide shot instead. */}
          <select
            value={sourceId ?? ''}
            onChange={e => setSource(e.target.value || null)}
            title="Give this feed its own camera, or follow programme"
            className="w-full h-[24px] rounded bg-well border border-white/10 text-[10px] text-white/80 px-1 outline-none focus:border-[rgb(var(--accent))]"
          >
            <option value="">Follows programme</option>
            {videoSources.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>

          {/* Only meaningful on a source that is not already 9:16. */}
          {sourceId && (
            <div className="flex gap-1">
              {([
                ['blur', 'BLUR', 'Whole frame over a blurred copy of itself — fills the screen, crops nothing'],
                ['fit',  'FIT',  'Whole frame with bars either side — crops nothing'],
                ['fill', 'FILL', 'Crops the sides to fill the frame'],
              ] as const).map(([k, label, title]) => (
                <button
                  key={k} onClick={() => setFit(k)} title={title}
                  className={cn('flex-1 text-[9px] py-1 rounded font-bold transition-colors',
                    fit === k ? 'bg-[rgb(var(--accent))] text-white'
                              : 'bg-white/5 text-white/45 hover:bg-white/10')}
                >{label}</button>
              ))}
            </div>
          )}

          <div className="flex gap-1">
            {VERTICAL_SHAPES.map(s => (
              <button
                key={s.label}
                onClick={() => setShape(s)}
                className={cn(
                  'flex-1 text-[10px] py-1 rounded font-medium transition-colors',
                  s.width === shape.width
                    ? 'bg-white/15 text-white' : 'bg-white/5 text-white/45 hover:bg-white/10',
                )}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/** Turning the feed on, for when the panel is not shown. */
export function VerticalToggle() {
  const setEnabled = useVerticalStore(s => s.setEnabled)
  // Shown locked rather than hidden. Someone deciding whether to buy should
  // be able to see that the vertical feed is there.
  const locked = refuseVertical()
  return (
    <button
      onClick={() => { if (locked) { window.location.hash = '#/settings'; return } setEnabled(true) }}
      title={locked ?? 'Compose a second 9:16 feed for TikTok, Reels and Shorts'}
      className={cn(
        'flex items-center gap-1.5 text-[10px] font-bold transition-colors',
        locked ? 'text-white/25 hover:text-white/45' : 'text-white/45 hover:text-white/80',
      )}
    >
      <Smartphone size={11} />
      ADD VERTICAL FEED
      {locked && <Lock size={9} className="text-amber-300/70" />}
    </button>
  )
}

/** Grab the last N seconds of a feed, already in that feed's shape. */
export function ClipButton({ feed, label, live }: { feed: string; label: string; live: boolean }) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  const grab = async (seconds: number) => {
    const api = window.glorycast?.clips
    if (!api) { setNote('Clipping needs the desktop app.'); return }
    setBusy(true); setNote(null)
    const r = await api.grab(feed, seconds, label)
    setBusy(false)
    setNote(r.ok ? `Saved ${r.seconds}s clip` : (r.error ?? 'Could not clip.'))
    window.setTimeout(() => setNote(null), 5000)
  }

  return (
    <div className="flex items-center gap-1.5">
      <span className="flex items-center gap-1 text-[10px] font-bold text-white/45 shrink-0">
        {busy ? <Loader2 size={11} className="animate-spin" /> : <Scissors size={11} />}
        CLIP
      </span>
      {[30, 60, 90].map(s => (
        <button
          key={s}
          onClick={() => grab(s)}
          // Only while live: the buffer is a branch of the running encoder,
          // so before go-live there is simply nothing recorded to reach back into.
          disabled={!live || busy}
          title={live ? `Save the last ${s} seconds of ${label}` : 'Available once the stream is live'}
          className="px-2 py-1 rounded text-[10px] font-bold bg-white/5 text-white/70 hover:bg-white/15 disabled:opacity-25 disabled:hover:bg-white/5 transition-colors"
        >
          {s}s
        </button>
      ))}
      <button
        onClick={() => window.glorycast?.clips?.reveal()}
        title="Open the clips folder"
        className="px-2 py-1 rounded text-[10px] bg-white/5 text-white/45 hover:bg-white/15 transition-colors"
      >
        Open
      </button>
      {note && <span className="text-[10px] text-white/50 truncate">{note}</span>}
    </div>
  )
}
