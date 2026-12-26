import { create } from 'zustand'

/**
 * The overlay bus: four channels that sit over the programme.
 *
 * Numbered rather than named, and stacked in that order — 1 at the back,
 * 4 on top — so a producer can reason about what covers what without
 * opening anything. It is the arrangement every vMix operator already has
 * in their hands, and the reason it works is that the number IS the answer
 * to "which one wins".
 *
 * Each channel holds a source and a layout, and is punched on and off
 * independently. Assignments and layouts persist; what is ON does not. An
 * overlay that came back live because the app restarted would put a guest
 * or a holding card on air with nobody having asked for it.
 */

export type OverlayLayout =
  | 'full'   // edge to edge, for a full-frame card or a cutaway
  | 'tl' | 'tr' | 'bl' | 'br'   // inset in a corner
  | 'left' | 'right'            // half frame, for an interview two-shot
  | 'lower'                     // a band across the bottom third

export interface OverlayRect { x: number; y: number; width: number; height: number }

export interface OverlayChannel {
  sourceId: string | null
  visible: boolean
  layout: OverlayLayout
  /** Inset size as a fraction of frame width. Corner layouts only. */
  size: number
  /** Corner rounding as a fraction of the inset height. */
  radius: number
}

/** Breathing room from the frame edge, as a fraction of width. */
const MARGIN = 0.04

export function rectForLayout(layout: OverlayLayout, size: number): OverlayRect {
  switch (layout) {
    case 'full':
      return { x: 0, y: 0, width: 1, height: 1 }
    case 'left':
      return { x: 0, y: 0, width: 0.5, height: 1 }
    case 'right':
      return { x: 0.5, y: 0, width: 0.5, height: 1 }
    case 'lower':
      // The lower third proper: a third of the height, hard to the bottom,
      // inset from the sides so it does not fight the frame edge.
      return { x: MARGIN, y: 1 - 0.33, width: 1 - MARGIN * 2, height: 0.3 }
    default: {
      const w = size
      const h = size
      const x = layout === 'tl' || layout === 'bl' ? MARGIN : 1 - MARGIN - w
      const y = layout === 'tl' || layout === 'tr' ? MARGIN : 1 - MARGIN - h
      return { x, y, width: w, height: h }
    }
  }
}

function blank(): OverlayChannel {
  return { sourceId: null, visible: false, layout: 'br', size: 0.3, radius: 0.04 }
}

interface OverlayState {
  channels: OverlayChannel[]
  assign:     (i: number, sourceId: string | null) => void
  toggle:     (i: number) => void
  setVisible: (i: number, visible: boolean) => void
  setLayout:  (i: number, layout: OverlayLayout) => void
  setSize:    (i: number, size: number) => void
  clear:      (i: number) => void
  /** Pull everything off air at once — the panic button before a cut. */
  allOff:     () => void
}

const KEY = 'gc-overlays'

function load(): OverlayChannel[] {
  const fresh = [blank(), blank(), blank(), blank()]
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return fresh
    const saved = JSON.parse(raw)
    if (!Array.isArray(saved)) return fresh
    return fresh.map((d, i) => {
      const s = saved[i]
      if (!s || typeof s !== 'object') return d
      return {
        ...d,
        sourceId: typeof s.sourceId === 'string' ? s.sourceId : null,
        layout: s.layout ?? d.layout,
        size: typeof s.size === 'number' ? s.size : d.size,
        radius: typeof s.radius === 'number' ? s.radius : d.radius,
        // Never restored. See the note at the top.
        visible: false,
      }
    })
  } catch {
    return fresh
  }
}

function persist(channels: OverlayChannel[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(
      channels.map(c => ({ sourceId: c.sourceId, layout: c.layout, size: c.size, radius: c.radius })),
    ))
  } catch { /* a full or locked store must never stop a show */ }
}

function edit(
  set: (fn: (s: OverlayState) => Partial<OverlayState>) => void,
  i: number,
  patch: (c: OverlayChannel) => OverlayChannel,
): void {
  set(s => {
    if (i < 0 || i >= s.channels.length) return {}
    const channels = s.channels.map((c, n) => (n === i ? patch(c) : c))
    persist(channels)
    return { channels }
  })
}

export const useOverlayStore = create<OverlayState>(set => ({
  channels: load(),

  // Assigning a source does not put it on air. Punching it up is a separate,
  // deliberate act — the same separation as preview and programme.
  assign: (i, sourceId) => edit(set, i, c => ({ ...c, sourceId })),

  toggle: (i) => edit(set, i, c => (c.sourceId ? { ...c, visible: !c.visible } : c)),

  setVisible: (i, visible) => edit(set, i, c => ({ ...c, visible: c.sourceId ? visible : false })),

  setLayout: (i, layout) => edit(set, i, c => ({ ...c, layout })),

  setSize: (i, size) => edit(set, i, c => ({ ...c, size: Math.max(0.1, Math.min(0.6, size)) })),

  clear: (i) => edit(set, i, () => blank()),

  allOff: () => set(s => {
    const channels = s.channels.map(c => ({ ...c, visible: false }))
    persist(channels)
    return { channels }
  }),
}))
