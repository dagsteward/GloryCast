import { useRef, type PointerEvent as RPointerEvent } from 'react'
import { cn } from '../../lib/utils'

/**
 * A channel fader on a marked dB scale.
 *
 * Drawn as a real throw rather than a browser slider: an operator reads a
 * desk by where the caps sit relative to each other and to unity, and a
 * native range input gives neither a scale nor a cap you can line up.
 */

/** Scale marks, top to bottom, as the desk prints them. */
const MARKS = [10, 5, 0, -5, -10, -20, -40]

/** Fader travel is not linear in gain: dB is how a desk is read. */
export function gainToDb(gain: number): number {
  return gain <= 0.0001 ? -60 : 20 * Math.log10(gain)
}
export function dbToGain(db: number): number {
  return db <= -59.5 ? 0 : Math.pow(10, db / 20)
}

const TOP_DB = 10
const BOTTOM_DB = -60

/** Where a dB value sits down the throw, 0 at the top. */
function dbToFraction(db: number): number {
  // Expanded around unity, compressed at the bottom — the same taper a
  // physical fader has, so the useful range is not crammed into a few pixels.
  const t = (TOP_DB - db) / (TOP_DB - BOTTOM_DB)
  return Math.max(0, Math.min(1, Math.pow(t, 0.62)))
}
function fractionToDb(f: number): number {
  const t = Math.pow(Math.max(0, Math.min(1, f)), 1 / 0.62)
  return TOP_DB - t * (TOP_DB - BOTTOM_DB)
}

export function Fader({
  gain, onChange, disabled, height = 190, tone = 'grey', scale = true,
}: {
  gain: number
  onChange: (gain: number) => void
  disabled?: boolean
  height?: number
  /** Desks colour the master cap so the hand finds it without looking. */
  tone?: 'grey' | 'red'
  /** Off in a short throw, where the printed numbers would collide and be
   *  unreadable anyway. The travel and the cap are unchanged. */
  scale?: boolean
}) {
  const track = useRef<HTMLDivElement>(null)
  const db = gainToDb(gain)
  const frac = dbToFraction(db)

  const move = (clientY: number) => {
    const box = track.current?.getBoundingClientRect()
    if (!box || box.height === 0) return
    onChange(dbToGain(fractionToDb((clientY - box.top) / box.height)))
  }

  const down = (e: RPointerEvent) => {
    if (disabled) return
    e.currentTarget.setPointerCapture(e.pointerId)
    move(e.clientY)
  }

  return (
    <div className="flex gap-1 select-none" style={{ height }}>
      {/* Printed scale. */}
      {scale && (
      <div className="relative w-5 shrink-0">
        {MARKS.map(m => (
          <div
            key={m}
            className="absolute right-0 flex items-center gap-[2px] -translate-y-1/2"
            style={{ top: `${dbToFraction(m) * 100}%` }}
          >
            <span className={cn('text-[7px] font-mono leading-none tabular-nums',
              m === 0 ? 'text-white/55' : 'text-white/28')}>
              {m > 0 ? `+${m}` : m}
            </span>
            <span className={cn('block h-px', m === 0 ? 'w-1.5 bg-white/45' : 'w-1 bg-white/20')} />
          </div>
        ))}
      </div>
      )}

      {/* Throw. */}
      <div
        ref={track}
        onPointerDown={down}
        onPointerMove={e => { if (e.buttons === 1) move(e.clientY) }}
        onDoubleClick={() => !disabled && onChange(1)}
        title="Drag to set level · double-click for unity"
        className={cn('relative flex-1 min-w-[26px] rounded',
          disabled ? 'cursor-not-allowed opacity-45' : 'cursor-ns-resize')}
        style={{ background: 'linear-gradient(180deg,rgba(0,0,0,.42),rgba(0,0,0,.22))' }}
      >
        {/* Slot the cap runs in. */}
        <span className="absolute left-1/2 top-1.5 bottom-1.5 w-[3px] -translate-x-1/2 rounded-full bg-black/60 shadow-inner" />

        {/* Unity line: the one position worth finding without reading. */}
        <span
          className="absolute left-0 right-0 h-px bg-white/25"
          style={{ top: `${dbToFraction(0) * 100}%` }}
        />

        {/* Cap. */}
        <div
          className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 w-[26px] h-[17px] rounded-[3px] pointer-events-none"
          style={{
            top: `${frac * 100}%`,
            background: tone === 'red'
              ? 'linear-gradient(180deg,#f0868a 0%,#c8363f 42%,#8e1f27 52%,#dc4b55 62%,#a52831 100%)'
              : 'linear-gradient(180deg,#f2f4f7 0%,#c6cbd4 42%,#8d939e 52%,#d8dce2 62%,#9aa0aa 100%)',
            boxShadow: '0 1px 3px rgba(0,0,0,.65), inset 0 0 0 1px rgba(255,255,255,.35)',
          }}
        >
          {/* Grip line, and the edge the eye actually reads the level from. */}
          <span className="absolute left-1 right-1 top-1/2 h-px -translate-y-1/2 bg-black/55" />
        </div>
      </div>
    </div>
  )
}
