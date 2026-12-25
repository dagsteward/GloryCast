import { create } from 'zustand'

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

interface VerticalState {
  enabled: boolean
  shape: VerticalShape
  /** Per-source framing, so each shot is placed once and stays placed. */
  framing: Record<string, Framing>
  setEnabled: (v: boolean) => void
  setShape: (s: VerticalShape) => void
  setFraming: (sourceId: string, f: Partial<Framing>) => void
  resetFraming: (sourceId: string) => void
}

const KEY = 'gc-vertical-feed'

function load(): { enabled: boolean; shape: VerticalShape; framing: Record<string, Framing> } {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    const shape = VERTICAL_SHAPES.find(s => s.width === raw?.shape?.width) ?? VERTICAL_SHAPES[0]
    return {
      // Off by default. A second feed is a second encode, and nobody should
      // pay for it because they opened the app.
      enabled: raw?.enabled === true,
      shape,
      framing: typeof raw?.framing === 'object' && raw.framing ? raw.framing : {},
    }
  } catch {
    return { enabled: false, shape: VERTICAL_SHAPES[0], framing: {} }
  }
}

function persist(s: Pick<VerticalState, 'enabled' | 'shape' | 'framing'>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ enabled: s.enabled, shape: s.shape, framing: s.framing }))
  } catch { /* a full quota must not stop a service */ }
}

export const useVerticalStore = create<VerticalState>((set, get) => ({
  ...load(),

  setEnabled: (enabled) => { set({ enabled }); persist({ ...get(), enabled }) },
  setShape: (shape) => { set({ shape }); persist({ ...get(), shape }) },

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
