import { create } from 'zustand'
import { refuseVertical } from '../lib/limits'

/**
 * The vertical programme feed: whether it exists, and how each shot is
 * framed inside it.
 *
 * Kept separate from the output format, which is the shape of the MAIN
 * programme. This is a second feed composed alongside it — the point being
 * that one production serves a wide platform and a phone-shaped one at
 * once, each properly framed rather than one being a crop of the other.
 */

export const VERTICAL_FEED = 'vertical'

export interface VerticalShape {
  label: string
  width: number
  height: number
}

/** What TikTok, Instagram and Shorts ingest, plus a lighter option. */
export const VERTICAL_SHAPES: VerticalShape[] = [
  { label: '1080 × 1920', width: 1080, height: 1920 },
  // Worth offering, and not only to save CPU: cropping 9:16 out of a 1080p
  // camera leaves about 608 real pixels, so 720x1280 upscales far less.
  { label: '720 × 1280', width: 720, height: 1280 },
]

export interface Framing { x: number; y: number; zoom: number }

/**
 * How a source that is not already 9:16 meets the vertical frame.
 *
 *  fill — crop to fill. Loses the sides, which on a 16:9 camera is most of
 *         the picture: 9:16 out of 16:9 keeps under a third of its width.
 *  fit  — the whole frame, pillarboxed. Loses nothing, but a phone screen
 *         is then mostly black.
 *  blur — the whole frame centred over a blurred, zoomed copy of itself.
 *         Loses nothing AND fills the screen, which is what the vertical
 *         platforms themselves do. The right default for a wide source.
 *
 * None of this applies to a source that is natively 9:16 — a phone, or a
 * camera turned on its side — which fills the frame exactly, with nothing
 * cropped and nothing upscaled. That is why a feed can have its own source.
 */
export type VerticalFit = 'fill' | 'fit' | 'blur'

interface VerticalState {
  enabled: boolean
  shape: VerticalShape
  /** A camera of this feed's own, or null to follow programme. */
  sourceId: string | null
  fit: VerticalFit
  /** Where graphics sit on this feed, independent of the wide one. */
  gfx: { x: number; y: number; scale: number }
  /** Per-source framing, so each shot is placed once and stays placed. */
  framing: Record<string, Framing>
  setEnabled: (v: boolean) => void
  setShape: (s: VerticalShape) => void
  /** A source of this feed's own; null follows programme. */
  setSource: (id: string | null) => void
  setFit: (fit: VerticalFit) => void
  setGfx: (g: Partial<{ x: number; y: number; scale: number }>) => void
  resetGfx: () => void
  setFraming: (sourceId: string, f: Partial<Framing>) => void
  resetFraming: (sourceId: string) => void
}

const KEY = 'gc-vertical-feed'

function load(): Pick<VerticalState, 'enabled' | 'shape' | 'framing' | 'sourceId' | 'fit' | 'gfx'> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    const shape = VERTICAL_SHAPES.find(s => s.width === raw?.shape?.width) ?? VERTICAL_SHAPES[0]
    return {
      // Off by default. A second feed is a second encode, and nobody should
      // pay for it because they opened the app.
      enabled: raw?.enabled === true,
      shape,
      framing: typeof raw?.framing === 'object' && raw.framing ? raw.framing : {},
      // The source is deliberately not persisted: it would point at a
      // camera that is not plugged in next week, and the feed would go to
      // air black with no sign of why.
      sourceId: null,
      fit: ['fill', 'fit', 'blur'].includes(raw?.fit) ? raw.fit : 'blur',
      gfx: typeof raw?.gfx === 'object' && raw.gfx
        ? { x: +raw.gfx.x || 0, y: +raw.gfx.y || 0, scale: +raw.gfx.scale || 1 }
        : { x: 0, y: 0, scale: 1 },
    }
  } catch {
    return { enabled: false, shape: VERTICAL_SHAPES[0], framing: {}, sourceId: null,
             fit: 'blur', gfx: { x: 0, y: 0, scale: 1 } }
  }
}

function persist(s: Pick<VerticalState, 'enabled' | 'shape' | 'framing' | 'fit' | 'gfx'>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ enabled: s.enabled, shape: s.shape, framing: s.framing, fit: s.fit, gfx: s.gfx }))
  } catch { /* a full quota must not stop a service */ }
}

export const useVerticalStore = create<VerticalState>((set, get) => ({
  ...load(),

  setEnabled: (enabled) => {
    // Gated in the store, not only in the button, so no other route into
    // the vertical feed - a scene recall, a restored session - can turn on
    // something the free edition does not include.
    if (enabled && refuseVertical()) return
    set({ enabled }); persist({ ...get(), enabled })
  },
  setShape: (shape) => { set({ shape }); persist({ ...get(), shape }) },
  setSource: (sourceId) => set({ sourceId }),
  setFit: (fit) => { set({ fit }); persist({ ...get(), fit }) },

  setGfx: (g) => {
    const cur = get().gfx
    const gfx = {
      x: Math.max(-1, Math.min(1, g.x ?? cur.x)),
      y: Math.max(-1, Math.min(1, g.y ?? cur.y)),
      // Half size to double: smaller is unreadable, larger overruns the frame.
      scale: Math.max(0.5, Math.min(2, g.scale ?? cur.scale)),
    }
    set({ gfx }); persist({ ...get(), gfx })
  },

  resetGfx: () => {
    const gfx = { x: 0, y: 0, scale: 1 }
    set({ gfx }); persist({ ...get(), gfx })
  },

  setFraming: (sourceId, f) => {
    const current = get().framing[sourceId] ?? { x: 0, y: 0, zoom: 1 }
    const next = {
      x: clamp(f.x ?? current.x),
      y: clamp(f.y ?? current.y),
      zoom: Math.max(1, Math.min(3, f.zoom ?? current.zoom)),
    }
    const framing = { ...get().framing, [sourceId]: next }
    set({ framing }); persist({ ...get(), framing })
  },

  resetFraming: (sourceId) => {
    const framing = { ...get().framing }
    delete framing[sourceId]
    set({ framing }); persist({ ...get(), framing })
  },
}))

function clamp(v: number): number {
  return Math.max(-1, Math.min(1, v))
}
