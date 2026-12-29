import { useCallback, useRef, useState } from 'react'
import { cn } from '../../lib/utils'

// ─────────────────────────────────────────────────────────────────────────────
// TBar — manual transition control.
//
// The defining control of a hardware switcher, and the reason an operator
// can hold a dissolve half-way on a held note rather than being stuck with
// whatever duration was typed into a box. Dragging it drives the compositor
// directly; reaching the far end completes the take and the bar re-arms at
// the opposite end, exactly as a real one does.
// ─────────────────────────────────────────────────────────────────────────────

export interface TBarProps {
  /** Begin a hand-driven transition. Return false if one cannot start. */
  onBegin: () => boolean
  onProgress: (p: number) => void
  /** Reached the far end — the take completed. */
  onComplete: () => void
  /** Released before completing: abandon and stay on air. */
  onCancel: () => void
  disabled?: boolean
  height?: number
  /**
   * Which way the bar throws. Vertical is the desk convention and stays the
   * default; horizontal is for the transition bar under the switcher, where a
   * tall fader would set the height of the whole row.
   */
  orientation?: 'vertical' | 'horizontal'
  /** Track length along the throw when horizontal. */
  width?: number
}

export function TBar({
  onBegin, onProgress, onComplete, onCancel, disabled,
  height = 120, orientation = 'vertical', width = 150,
}: TBarProps) {
  const horizontal = orientation === 'horizontal'
  /** 0 = parked at the near end, 1 = thrown fully. */
  const [pos, setPos] = useState(0)
  const [active, setActive] = useState(false)
  /**
   * Which end the bar is parked at. A real T-bar does not spring back after
   * a take: it stays where it was thrown and the next take travels the other
   * way. Snapping home would make every second take start from the wrong end.
   */
  const [inverted, setInverted] = useState(false)
  const track = useRef<HTMLDivElement>(null)

  const posFromEvent = useCallback((clientX: number, clientY: number) => {
    const el = track.current
    if (!el) return 0
    const r = el.getBoundingClientRect()
    const raw = horizontal ? (clientX - r.left) / r.width : (clientY - r.top) / r.height
    return Math.min(1, Math.max(0, inverted ? 1 - raw : raw))
  }, [inverted, horizontal])

  const down = (e: React.PointerEvent) => {
    if (disabled) return
    if (!onBegin()) return
    ;(e.target as Element).setPointerCapture(e.pointerId)
    setActive(true)
    const p = posFromEvent(e.clientX, e.clientY)
    setPos(p)
    onProgress(p)
  }

  const move = (e: React.PointerEvent) => {
    if (!active) return
    const p = posFromEvent(e.clientX, e.clientY)
    setPos(p)
    onProgress(p)
    if (p >= 1) {
      // Completed mid-drag. End here rather than waiting for release, so the
      // take lands the instant the bar hits the stop.
      onComplete()
      setActive(false)
      setInverted(v => !v)
      setPos(0)
    }
  }

  const up = () => {
    if (!active) return
    setActive(false)
    if (pos >= 1) { onComplete(); setInverted(v => !v) }
    else onCancel()
    setPos(0)
  }

  // Fill grows from whichever end the bar is parked at.
  const span = `${pos * 100}%`
  const fillStyle = horizontal
    ? (inverted ? { right: 0, width: span } : { left: 0, width: span })
    : (inverted ? { bottom: 0, height: span } : { top: 0, height: span })
  const handleStyle = horizontal
    ? (inverted ? { right: `calc(${span} - 7px)` } : { left: `calc(${span} - 7px)` })
    : (inverted ? { bottom: `calc(${span} - 7px)` } : { top: `calc(${span} - 7px)` })

  return (
    <div className={cn('flex items-center gap-1.5 select-none', horizontal ? 'flex-row' : 'flex-col')}>
      <span className={cn('text-[8.5px] font-bold uppercase tracking-wider transition-colors',
        inverted ? 'text-red-400' : 'text-emerald-400')}>
        {inverted ? 'Program' : 'Preview'}
      </span>

      <div
        ref={track}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        className={cn(
          'relative rounded-md border touch-none',
          horizontal ? 'h-7' : 'w-9',
          disabled ? 'cursor-not-allowed opacity-40 border-white/[0.06] bg-well'
                   : cn('border-white/[0.10] bg-well', horizontal ? 'cursor-ew-resize' : 'cursor-ns-resize'),
        )}
        style={horizontal ? { width } : { height }}
        role="slider"
        aria-label="Transition T-bar"
        aria-valuenow={Math.round(pos * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={cn('absolute bg-gradient-to-b from-purple-600/55 to-purple-500/20',
            horizontal ? 'top-0 bottom-0' : 'left-0 right-0')}
          style={fillStyle}
        />
        {/* Travel guides, so the throw has somewhere to read against. */}
        {[0.25, 0.5, 0.75].map(t => (
          <div
            key={t}
            className={cn('absolute bg-white/[0.07]', horizontal ? 'top-1 bottom-1 w-px' : 'left-1 right-1 h-px')}
            style={horizontal ? { left: `${t * 100}%` } : { top: `${t * 100}%` }}
          />
        ))}
        <div
          className={cn(
            'absolute rounded-[3px] border shadow-lg transition-colors',
            horizontal ? 'top-0.5 bottom-0.5 w-3.5' : 'left-0.5 right-0.5 h-3.5',
            active ? 'bg-purple-400 border-purple-200' : 'border-white/25',
          )}
          style={{ ...handleStyle, background: active ? undefined : 'var(--gc-control)' }}
        >
          <div className={cn('absolute bg-white/30',
            horizontal ? 'inset-y-1.5 left-1/2 -translate-x-1/2 w-px' : 'inset-x-1.5 top-1/2 -translate-y-1/2 h-px')} />
        </div>
      </div>

      <span className={cn('text-[8.5px] font-bold uppercase tracking-wider transition-colors',
        inverted ? 'text-emerald-400' : 'text-red-400')}>
        {inverted ? 'Preview' : 'Program'}
      </span>
    </div>
  )
}
