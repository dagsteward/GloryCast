import { useEffect, useRef, useState } from 'react'
import { GraphicsRenderer, type GraphicDef } from '@glorycast/media-engine'
import { cn } from '../../lib/utils'

// ─────────────────────────────────────────────────────────────────────────────
// GraphicPreview — a graphic shown off air.
//
// Its own GraphicsRenderer rather than a mirror of the on-air one, which is
// the whole point: the next graphic has to be built, restyled and positioned
// without any of that reaching the audience. It runs the same renderer that
// composites to programme, so what is tuned here is what airs.
// ─────────────────────────────────────────────────────────────────────────────

export interface GraphicPreviewProps {
  def: GraphicDef | null
  /** Drag moved it. Offsets are fractions of the frame. Omit to disable. */
  onMove?: (offsetX: number, offsetY: number) => void
  /** Render height in CSS pixels. Width follows 16:9. */
  width?: number
  className?: string
  /** Hint text under the frame. */
  hint?: boolean
}

export function GraphicPreview({ def, onMove, width = 960, className, hint = true }: GraphicPreviewProps) {
  const host = useRef<HTMLDivElement>(null)
  const renderer = useRef<GraphicsRenderer | null>(null)
  // Latest def, readable from setup without making it a dependency.
  const defRef = useRef(def)
  defRef.current = def

  useEffect(() => {
    // Half the 1920x1080 design frame: text scales exactly and stays sharp.
    const r = new GraphicsRenderer(width, Math.round(width * 9 / 16))
    renderer.current = r
    r.canvas.style.width = '100%'
    r.canvas.style.height = '100%'
    r.canvas.style.display = 'block'
    host.current?.appendChild(r.canvas)
    // Paint immediately. The effect below only fires on a CHANGE, so on a
    // remount a fresh renderer would otherwise sit blank.
    if (defRef.current) r.show(defRef.current)
    return () => {
      // Detach before disposing: a zeroed canvas left in the DOM is stretched
      // to full size by the styling above and hides whatever replaced it.
      r.canvas.remove()
      r.dispose()
      renderer.current = null
    }
  }, [width])

  useEffect(() => {
    const r = renderer.current
    if (!r) return
    if (def) r.show(def)
    else r.hide()
  }, [def])

  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)
  const [dragging, setDragging] = useState(false)

  const down = (e: React.PointerEvent) => {
    if (!def || !onMove) return
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, y: e.clientY, ox: def.offsetX ?? 0, oy: def.offsetY ?? 0 }
    setDragging(true)
  }

  const move = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || !onMove) return
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    // Clamped to a frame either way: dragged further, a graphic could not be
    // found again.
    onMove(
      Math.max(-1, Math.min(1, d.ox + (e.clientX - d.x) / r.width)),
      Math.max(-1, Math.min(1, d.oy + (e.clientY - d.y) / r.height)),
    )
  }

  const up = () => { drag.current = null; setDragging(false) }

  return (
    <div
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onDoubleClick={() => onMove?.(0, 0)}
      className={cn(
        'relative w-full aspect-video rounded-lg overflow-hidden bg-black border touch-none',
        onMove && def && 'cursor-move',
        dragging ? 'border-purple-500/60' : 'border-white/[0.08]',
        className,
      )}
    >
      {/* A lit background, not flat black: a graphic always looks fine on
          black, and legibility over a picture is the only thing worth
          judging before it goes out. */}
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
      {hint && onMove && def && (
        <span className={cn('absolute bottom-1 right-1.5 text-[9px] pointer-events-none transition-colors',
          dragging ? 'text-purple-300' : 'text-white/40')}>
          {(def.offsetX || def.offsetY) ? 'Double-click to reset' : 'Drag to move'}
        </span>
      )}
    </div>
  )
}
