import { useEffect, useRef } from 'react'

// ─────────────────────────────────────────────────────────────────────────────
// Meter — a PPM-style level meter on a dB scale.
//
// The engine reports linear peak, 0..1. Plotting that directly is useless:
// speech at a healthy -12 dBFS is 0.25 linear, so a linear meter sits in the
// bottom quarter all service and tells the operator nothing. Mapping to dB
// puts normal programme level in the upper half, which is where a desk
// operator expects to read it.
//
// Drawn on a canvas rather than DOM: this repaints every frame per channel,
// and animating a div's height at 60fps across a dozen strips is layout
// thrash for no benefit.
// ─────────────────────────────────────────────────────────────────────────────

/** Floor of the scale — matches the engine's own floor. */
const MIN_DB = -60

/** Marks worth labelling — the ones an operator actually aims at. */
const TICKS = [0, -6, -12, -18, -24, -36, -48]

/** dB → 0..1 up the meter. */
const dbToPos = (db: number) => Math.max(0, Math.min(1, (db - MIN_DB) / (0 - MIN_DB)))

export interface MeterProps {
  /**
   * Level in dBFS, as the engine reports it: -60 silent, 0 full scale.
   * Deliberately not a linear amplitude — passing one in made every meter
   * read empty forever, because -60 linear is far below the bottom of the
   * scale and 0 dB full scale looks like silence.
   */
  db: number
  height?: number
  width?: number
  /** Draw the dB scale beside the bar. */
  scale?: boolean
  /** Two bars for the master bus. */
  stereo?: boolean
}

export function Meter({ db, height = 150, width = 10, scale = false, stereo = false }: MeterProps) {
  const ref = useRef<HTMLCanvasElement>(null)
  /** Peak-hold decays slowly so a transient stays visible long enough to see. */
  const hold = useRef(MIN_DB)
  const holdAt = useRef(0)

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const dpr = window.devicePixelRatio || 1
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr
      canvas.height = h * dpr
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)

    const now = performance.now()
    // Hold decays in dB per frame, not in linear amplitude.
    if (db >= hold.current) { hold.current = db; holdAt.current = now }
    else if (now - holdAt.current > 900) {
      hold.current = Math.max(db, hold.current - 0.6)
    }

    const bars = stereo ? 2 : 1
    const gap = stereo ? 2 : 0
    const barW = (w - gap * (bars - 1)) / bars

    for (let i = 0; i < bars; i++) {
      const x = i * (barW + gap)

      ctx.fillStyle = 'rgba(0,0,0,0.55)'
      ctx.fillRect(x, 0, barW, h)

      const pos = dbToPos(db)
      const barH = pos * h

      if (barH > 0) {
        // Green to about -12, amber to -3, red above: the standard reading
        // so a volunteer trained anywhere else is immediately at home.
        const grad = ctx.createLinearGradient(0, h, 0, 0)
        grad.addColorStop(0, '#10b981')
        grad.addColorStop(dbToPos(-12), '#34d399')
        grad.addColorStop(dbToPos(-6), '#fbbf24')
        grad.addColorStop(dbToPos(-3), '#f97316')
        grad.addColorStop(1, '#ef4444')
        ctx.fillStyle = grad
        ctx.fillRect(x, h - barH, barW, barH)
      }

      const holdPos = dbToPos(hold.current)
      if (holdPos > 0.01) {
        ctx.fillStyle = holdPos >= dbToPos(-3) ? '#ef4444' : 'rgba(255,255,255,0.85)'
        ctx.fillRect(x, h - holdPos * h - 1, barW, 2)
      }
    }

    // Graticule across the bar, so level can be read without the side scale.
    ctx.fillStyle = 'rgba(255,255,255,0.14)'
    for (const db of TICKS) {
      const y = h - dbToPos(db) * h
      ctx.fillRect(0, y, w, 1)
    }
  }, [db, stereo])

  return (
    <div className="flex items-stretch gap-1" style={{ height }}>
      {scale && (
        <div className="relative w-[18px]" aria-hidden>
          {TICKS.map(db => (
            <span
              key={db}
              className="absolute right-0 text-[7px] font-mono text-white/30 leading-none -translate-y-1/2"
              style={{ top: `${(1 - dbToPos(db)) * 100}%` }}
            >{db === 0 ? '0' : db}</span>
          ))}
        </div>
      )}
      <canvas
        ref={ref}
        className="rounded-[2px]"
        style={{ width: stereo ? width * 2 + 2 : width, height: '100%' }}
      />
    </div>
  )
}
