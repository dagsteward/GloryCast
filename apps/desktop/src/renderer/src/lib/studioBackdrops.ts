/**
 * Ready-made studio backdrops.
 *
 * Once a presenter's real background is keyed or cut away, something has to
 * go behind them. A flat colour reads as a green-screen failure and asking
 * every operator to find their own photograph is not a feature.
 *
 * These are drawn rather than shipped as images, which is a deliberate
 * trade. A set of photographic backdrops at the resolutions GloryCast
 * outputs — 1080p and 4K, landscape and vertical — would add tens of
 * megabytes to an installer that is already 127 MB, and each one would need
 * its licence checked. Drawn backdrops weigh nothing, stay sharp at any
 * size including 2160x3840, and can be re-rendered to match whatever frame
 * the output happens to be. The cost is that they are lit shapes and
 * gradients, not photographs of a real room: they suit a clean studio look,
 * and a producer who wants their own set photograph still loads an image.
 *
 * Every backdrop is deterministic. The same preset at the same size paints
 * identically each time, so a shot does not change behind a presenter
 * between the preview and the programme.
 */

export type BackdropId =
  | 'cyclorama'
  | 'spotlight'
  | 'bokeh'
  | 'horizon'
  | 'panel'
  | 'aurora'

export interface Backdrop {
  id: BackdropId
  label: string
  /** What an operator is choosing, in the words they would use. */
  hint: string
}

export const BACKDROPS: Backdrop[] = [
  { id: 'cyclorama', label: 'Cyclorama', hint: 'Seamless studio sweep, floor into wall' },
  { id: 'spotlight', label: 'Spotlight', hint: 'Dark set with one wash of light behind' },
  { id: 'bokeh',     label: 'Bokeh',     hint: 'Out-of-focus lights, warm evening room' },
  { id: 'horizon',   label: 'Horizon',   hint: 'Dark floor meeting a lit backdrop' },
  { id: 'panel',     label: 'Panel',     hint: 'Acoustic panelling, news desk' },
  { id: 'aurora',    label: 'Aurora',    hint: 'Soft colour wash, modern keynote' },
]

export function isBackdropId(v: unknown): v is BackdropId {
  return typeof v === 'string' && BACKDROPS.some(b => b.id === v)
}

/**
 * A small deterministic generator.
 *
 * Math.random would repaint the bokeh differently every time the backdrop
 * is re-rendered — on a resize, a format change, or simply being reselected
 * — and a background that reshuffles itself behind a presenter mid-service
 * is worse than one that is merely plain.
 */
function seeded(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0x100000000
  }
}

/** Accent, read from the running theme so a backdrop matches the brand. */
function accent(): [number, number, number] {
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
    const parts = raw.split(/[\s,]+/).map(Number).filter(n => Number.isFinite(n))
    if (parts.length >= 3) return [parts[0], parts[1], parts[2]]
  } catch { /* fall through to the default */ }
  return [139, 92, 246] // the product purple
}

function rgb(c: [number, number, number]): string {
  return `rgb(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])})`
}

/** Blend two colours, so a backdrop can be tinted without going translucent. */
function mix(
  base: [number, number, number], tint: [number, number, number], t: number,
): [number, number, number] {
  return [
    base[0] + (tint[0] - base[0]) * t,
    base[1] + (tint[1] - base[1]) * t,
    base[2] + (tint[2] - base[2]) * t,
  ]
}

function rgba(c: [number, number, number], a: number): string {
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`
}

/**
 * Paint a backdrop across the whole canvas.
 *
 * Everything is placed as a fraction of width and height, never in pixels,
 * so the same preset reads correctly at 1920x1080 and at 2160x3840 instead
 * of putting the horizon through the presenter's chin on a vertical feed.
 */
export function drawBackdrop(
  ctx: CanvasRenderingContext2D,
  id: BackdropId,
  w: number,
  h: number,
): void {
  const a = accent()
  ctx.save()
  ctx.clearRect(0, 0, w, h)

  // An opaque floor under everything.
  //
  // A backdrop is the thing a presenter is composited onto, so a single
  // see-through pixel shows whatever is behind the layer. Gradients that
  // abut on a fractional boundary - a horizon two-thirds down a 540px
  // frame - leave exactly that: a hairline of partial alpha along the
  // seam. Rounding each case would work until the next one is added, so
  // the guarantee is made once, here.
  ctx.fillStyle = '#07070b'
  ctx.fillRect(0, 0, w, h)

  switch (id) {
    // A real cyclorama is a curved wall lit from above; what the camera sees
    // is a bright band high up falling away into shadow at the floor, with
    // no visible join.
    case 'cyclorama': {
      // A real cyc is a curved wall lit from above: bright high up, falling
      // into shadow where the wall sweeps into the floor, with no join.
      const g = ctx.createLinearGradient(0, 0, 0, h)
      g.addColorStop(0,    rgb(mix([46, 46, 56], a, 0.10)))
      g.addColorStop(0.34, rgb(mix([34, 34, 43], a, 0.07)))
      g.addColorStop(0.66, 'rgb(22, 22, 28)')
      g.addColorStop(0.86, 'rgb(13, 13, 17)')
      g.addColorStop(1,    'rgb(8, 8, 11)')
      ctx.fillStyle = g
      ctx.fillRect(0, 0, w, h)

      // The key light: a wide pool behind where a presenter stands, placed
      // high so the brightest part is behind the head and shoulders.
      const pool = ctx.createRadialGradient(w * 0.5, h * 0.26, 0, w * 0.5, h * 0.3, Math.max(w, h) * 0.62)
      pool.addColorStop(0,   'rgba(255,255,255,0.13)')
      pool.addColorStop(0.5, 'rgba(255,255,255,0.04)')
      pool.addColorStop(1,   'rgba(255,255,255,0)')
      ctx.fillStyle = pool
      ctx.fillRect(0, 0, w, h)

      // Corners pulled down, which is what stops a flat sweep looking like
      // a plain grey fill.
      const vig = ctx.createRadialGradient(
        w * 0.5, h * 0.45, Math.min(w, h) * 0.25,
        w * 0.5, h * 0.5,  Math.max(w, h) * 0.8)
      vig.addColorStop(0, 'rgba(0,0,0,0)')
      vig.addColorStop(1, 'rgba(0,0,0,0.5)')
      ctx.fillStyle = vig
      ctx.fillRect(0, 0, w, h)
      break
    }

    case 'spotlight': {
      ctx.fillStyle = '#08080c'
      ctx.fillRect(0, 0, w, h)
      const beam = ctx.createRadialGradient(w * 0.5, h * 0.42, 0, w * 0.5, h * 0.42, Math.max(w, h) * 0.52)
      beam.addColorStop(0,    rgba(a, 0.30))
      beam.addColorStop(0.45, rgba(a, 0.10))
      beam.addColorStop(1,    'rgba(0,0,0,0)')
      ctx.fillStyle = beam
      ctx.fillRect(0, 0, w, h)
      break
    }

    // Out-of-focus highlights. Larger discs sit further back and dimmer,
    // which is what gives the illusion of depth rather than confetti.
    case 'bokeh': {
      const g = ctx.createLinearGradient(0, 0, w, h)
      g.addColorStop(0, '#14121c')
      g.addColorStop(1, '#0a0a10')
      ctx.fillStyle = g
      ctx.fillRect(0, 0, w, h)

      const rand = seeded(0x5747d10)
      const unit = Math.min(w, h)
      for (let i = 0; i < 46; i++) {
        const r  = unit * (0.015 + rand() * 0.075)
        const x  = rand() * w
        const y  = rand() * h
        const warm = rand() > 0.45
        const tint: [number, number, number] = warm ? [255, 196, 128] : a
        const alpha = 0.05 + (1 - r / (unit * 0.09)) * 0.16

        const disc = ctx.createRadialGradient(x, y, 0, x, y, r)
        disc.addColorStop(0,    rgba(tint, alpha))
        disc.addColorStop(0.72, rgba(tint, alpha * 0.55))
        disc.addColorStop(1,    rgba(tint, 0))
        ctx.fillStyle = disc
        ctx.beginPath()
        ctx.arc(x, y, r, 0, Math.PI * 2)
        ctx.fill()
      }
      break
    }

    case 'horizon': {
      // Backdrop above, floor below, meeting about two-thirds down: low
      // enough that a head-and-shoulders shot sits against the lit half.
      //
      // Every stop here is opaque. An earlier version ended the wall on a
      // translucent accent, which left the backdrop part transparent and
      // washed out to near-white over a light surface - it read as a cheap
      // sky rather than a lit set.
      const line = Math.round(h * 0.66)
      const lit = mix([18, 18, 30], a, 0.42)

      const wall = ctx.createLinearGradient(0, 0, 0, line)
      wall.addColorStop(0,    'rgb(14, 14, 20)')
      wall.addColorStop(0.55, rgb(mix([18, 18, 30], a, 0.18)))
      wall.addColorStop(1,    rgb(lit))
      ctx.fillStyle = wall
      ctx.fillRect(0, 0, w, line)

      const floor = ctx.createLinearGradient(0, line, 0, h)
      floor.addColorStop(0,    rgb(mix([6, 6, 9], lit, 0.30)))
      floor.addColorStop(0.35, 'rgb(9, 9, 13)')
      floor.addColorStop(1,    'rgb(4, 4, 6)')
      ctx.fillStyle = floor
      ctx.fillRect(0, line, w, h - line)

      // The reflection, drawn after the floor so it is actually visible,
      // and fading fast the way a polished surface behaves.
      const sheen = ctx.createLinearGradient(0, line, 0, line + (h - line) * 0.45)
      sheen.addColorStop(0, rgba(a, 0.22))
      sheen.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = sheen
      ctx.fillRect(0, line, w, (h - line) * 0.45)

      // A soft pool of light on the wall, so the join is not a hard band.
      const pool = ctx.createRadialGradient(w * 0.5, line, 0, w * 0.5, line, w * 0.55)
      pool.addColorStop(0, rgba(a, 0.16))
      pool.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = pool
      ctx.fillRect(0, 0, w, h)
      break
    }

    case 'panel': {
      ctx.fillStyle = '#15151b'
      ctx.fillRect(0, 0, w, h)
      // Vertical slats, counted rather than spaced in pixels so the rhythm
      // holds on a vertical frame instead of becoming a picket fence.
      const slats = 26
      const step = w / slats
      for (let i = 0; i < slats; i++) {
        ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.022)' : 'rgba(0,0,0,0.22)'
        ctx.fillRect(i * step, 0, step * 0.55, h)
      }
      const wash = ctx.createLinearGradient(0, 0, 0, h)
      wash.addColorStop(0,   rgba(a, 0.12))
      wash.addColorStop(0.6, 'rgba(0,0,0,0)')
      wash.addColorStop(1,   'rgba(0,0,0,0.45)')
      ctx.fillStyle = wash
      ctx.fillRect(0, 0, w, h)
      break
    }

    case 'aurora': {
      ctx.fillStyle = '#0a0a12'
      ctx.fillRect(0, 0, w, h)
      const rand = seeded(0xa0a0a)
      const blobs: Array<[number, number, number, [number, number, number]]> = [
        [0.22, 0.28, 0.55, a],
        [0.78, 0.22, 0.46, [56, 189, 248]],
        [0.58, 0.74, 0.60, [236, 72, 153]],
        [0.12, 0.80, 0.42, a],
      ]
      for (const [fx, fy, fr, tint] of blobs) {
        const jitter = 0.96 + rand() * 0.08
        const g = ctx.createRadialGradient(
          w * fx, h * fy, 0,
          w * fx, h * fy, Math.max(w, h) * fr * jitter,
        )
        g.addColorStop(0,    rgba(tint, 0.26))
        g.addColorStop(0.55, rgba(tint, 0.08))
        g.addColorStop(1,    rgba(tint, 0))
        ctx.fillStyle = g
        ctx.fillRect(0, 0, w, h)
      }
      // Pull the edges down so a presenter is the brightest thing in frame.
      const vig = ctx.createRadialGradient(w * 0.5, h * 0.45, Math.min(w, h) * 0.2, w * 0.5, h * 0.5, Math.max(w, h) * 0.78)
      vig.addColorStop(0, 'rgba(0,0,0,0)')
      vig.addColorStop(1, 'rgba(0,0,0,0.55)')
      ctx.fillStyle = vig
      ctx.fillRect(0, 0, w, h)
      break
    }
  }

  ctx.restore()
}
