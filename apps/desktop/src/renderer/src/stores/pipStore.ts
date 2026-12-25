import { create } from 'zustand'

/**
 * Picture in picture: a second source inset over programme.
 *
 * A compositor layer, unlike the safe-area guides — this one is meant to go
 * out on the stream. It sits above the base shot and below the graphics, so
 * a name strap still reads over the inset rather than being hidden by it.
 */

export type PipCorner = 'tl' | 'tr' | 'bl' | 'br'

export interface PipRect { x: number; y: number; width: number; height: number }

/** Inset as a fraction of the frame, so it holds at any output resolution. */
const MARGIN = 0.035

export function rectFor(corner: PipCorner, size: number): PipRect {
  // Equal in normalised space IS the output's own shape: a fraction of the
  // width and the same fraction of the height describe a box with the
  // frame's aspect, whatever that frame is. Scaling the height by the
  // aspect ratio instead made the inset half again as tall as it was wide.
  const width = size
  const height = size
  const x = corner === 'tl' || corner === 'bl' ? MARGIN : 1 - MARGIN - width
  const y = corner === 'tl' || corner === 'tr' ? MARGIN : 1 - MARGIN - height
  return { x, y, width, height }
}

interface PipState {
  /** The inset source, or null for no PiP. */
  sourceId: string | null
  corner: PipCorner
  /** Inset width as a fraction of the frame. */
  size: number
  /**
   * Rounded corners as a fraction of the inset's height, which is the unit
   * the compositor's shader takes. Passing pixels here put every pixel
   * outside the rounded box and the inset vanished entirely.
   */
  radius: number
  setSource: (id: string | null) => void
  setCorner: (c: PipCorner) => void
  setSize: (s: number) => void
  setRadius: (r: number) => void
  clear: () => void
}

const KEY = 'gc-pip'

function load(): Pick<PipState, 'corner' | 'size' | 'radius'> {
  try {
    const r = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return {
      corner: ['tl', 'tr', 'bl', 'br'].includes(r?.corner) ? r.corner : 'br',
      size: typeof r?.size === 'number' ? clamp(r.size) : 0.28,
      radius: typeof r?.radius === 'number' ? Math.max(0, Math.min(0.5, r.radius)) : 0.06,
    }
  } catch {
    return { corner: 'br', size: 0.28, radius: 0.06 }
  }
}

export const usePipStore = create<PipState>((set, get) => ({
  // The source itself is never persisted: it would point at a camera that
  // no longer exists next time, and PiP would come back on air by itself.
  sourceId: null,
  ...load(),

  setSource: (sourceId) => set({ sourceId }),
  setCorner: (corner) => { set({ corner }); persist({ ...get(), corner }) },
  setSize: (size) => { const s = clamp(size); set({ size: s }); persist({ ...get(), size: s }) },
  setRadius: (r) => {
    const radius = Math.max(0, Math.min(0.5, r))
    set({ radius }); persist({ ...get(), radius })
  },
  clear: () => set({ sourceId: null }),
}))

function clamp(v: number): number {
  // Below about a sixth of the frame an inset face is unreadable on a phone;
  // above half it is no longer an inset.
  return Math.max(0.15, Math.min(0.5, v))
}

function persist(s: Pick<PipState, 'corner' | 'size' | 'radius'>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ corner: s.corner, size: s.size, radius: s.radius }))
  } catch { /* a full quota must not stop a show */ }
}
