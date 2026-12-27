import { useCallback, useRef, useState } from 'react'
import { cn } from '../../lib/utils'

// ─────────────────────────────────────────────────────────────────────────────
// Knob — a rotary control that behaves like one on a desk.
//
// Drag vertically rather than in a circle. Circular tracking sounds right and
// is awful in practice: the pointer leaves the control, the angle flips as it
// crosses the top, and fine adjustment is impossible. Every real plugin uses
// vertical drag, and so do we — with a Shift modifier for fine work and
// double-click to return to default.
// ─────────────────────────────────────────────────────────────────────────────

export interface KnobProps {
  value: number
  min: number
  max: number
  /** Where double-click returns to, and where the arc is drawn from. */
  defaultValue?: number
  onChange: (v: number) => void
  /**
   * Optional: a knob in a labelled table column or send matrix is already
   * named by its header, and repeating it is clutter. The row is omitted
   * when absent, and aria-label falls back to nothing rather than 'undefined'.
   */
  label?: string
  /** Rendered under the label. Falsy hides the row entirely. */
  display?: string
  size?: number
  /** Arc colour. Defaults to the app accent. */
  color?: string
  /**
   * Bipolar controls (pan, EQ gain) fill outward from the centre; unipolar
   * ones (level) fill from the minimum.
   */
  bipolar?: boolean
}

/** Degrees swept by the full range — 270 leaves a readable gap at the bottom. */
const SWEEP = 270
const START = -135

/** Pixels of vertical travel for the whole range. */
const TRAVEL = 160

export function Knob({
  value, min, max, defaultValue, onChange, label, display,
  size = 42, color = '#a855f7', bipolar = false,
}: KnobProps) {
  const [dragging, setDragging] = useState(false)
  const drag = useRef<{ y: number; start: number } | null>(null)

  const norm = (value - min) / (max - min)
  const angle = START + norm * SWEEP

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    // Capture so the knob keeps tracking when the pointer leaves it — the
    // whole reason circular tracking fails.
    ;(e.target as Element).setPointerCapture(e.pointerId)
    drag.current = { y: e.clientY, start: value }
    setDragging(true)
  }, [value])

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    if (!drag.current) return
    const dy = drag.current.y - e.clientY
    const scale = e.shiftKey ? 4 : 1
    const next = drag.current.start + (dy / (TRAVEL * scale)) * (max - min)
    onChange(Math.max(min, Math.min(max, next)))
  }, [min, max, onChange])

  const end = useCallback(() => { drag.current = null; setDragging(false) }, [])

  const r = size / 2
  const track = r - 4

  /** Arc path from one angle to another, in SVG coordinates. */
  const arc = (fromDeg: number, toDeg: number) => {
    const pt = (deg: number) => {
      const rad = ((deg - 90) * Math.PI) / 180
      return [r + track * Math.cos(rad), r + track * Math.sin(rad)]
    }
    const [x1, y1] = pt(fromDeg)
    const [x2, y2] = pt(toDeg)
    const large = Math.abs(toDeg - fromDeg) > 180 ? 1 : 0
    const sweepFlag = toDeg > fromDeg ? 1 : 0
    return `M ${x1} ${y1} A ${track} ${track} 0 ${large} ${sweepFlag} ${x2} ${y2}`
  }

  const fillFrom = bipolar ? START + SWEEP / 2 : START

  return (
    <div className="flex flex-col items-center gap-1 select-none">
      <svg
        width={size} height={size} viewBox={`0 0 ${size} ${size}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={end}
        onPointerCancel={end}
        onDoubleClick={() => defaultValue !== undefined && onChange(defaultValue)}
        className={cn('cursor-ns-resize touch-none', dragging && 'opacity-90')}
        role="slider"
        aria-label={label}
        aria-valuenow={Math.round(value * 100) / 100}
        aria-valuemin={min}
        aria-valuemax={max}
      >
        <circle cx={r} cy={r} r={track} fill="rgba(255,255,255,0.03)" />
        <path d={arc(START, START + SWEEP)} fill="none" stroke="rgba(255,255,255,0.10)" strokeWidth="3" strokeLinecap="round" />
        {/* Only draw the value arc when it has length; a zero-length arc
            renders as a stray dot at the centre detent. */}
        {Math.abs(angle - fillFrom) > 0.5 && (
          <path d={arc(fillFrom, angle)} fill="none" stroke={color} strokeWidth="3" strokeLinecap="round" />
        )}
        <circle cx={r} cy={r} r={track - 6} fill="var(--gc-control)" stroke="rgba(128,128,128,0.25)" />
        <line
          x1={r} y1={r}
          x2={r + (track - 7) * Math.cos(((angle - 90) * Math.PI) / 180)}
          y2={r + (track - 7) * Math.sin(((angle - 90) * Math.PI) / 180)}
          stroke={color} strokeWidth="2" strokeLinecap="round"
        />
      </svg>
      <div className="text-center leading-none">
        {label && <div className="text-[8.5px] uppercase tracking-wider text-white/40">{label}</div>}
        {display && <div className="text-[9px] font-mono tabular-nums text-white/65 mt-0.5">{display}</div>}
      </div>
    </div>
  )
}
