import { create } from 'zustand'
import type { GraphicDef } from '@glorycast/media-engine'
import { getGraphicsRenderer } from '../hooks/useCompositor'

// ─────────────────────────────────────────────────────────────────────────────
// graphicsStore — what is on the broadcast graphics layer right now.
//
// The renderer itself lives in the media engine and animates on its own clock.
// This store is the thin bridge: React decides WHAT should be on air, the
// renderer decides how it gets there. Keeping the canvas out of React state
// matters — it repaints at 60fps and must never drive a re-render.
// ─────────────────────────────────────────────────────────────────────────────

/** A saved look the operator can fire without rebuilding it each week. */
export interface GraphicPreset {
  id: string
  label: string
  def: GraphicDef
}

interface GraphicsState {
  /** What is on air, or null. Mirrors the renderer so the UI can reflect it. */
  live: GraphicDef | null
  /** Saved looks, persisted by the caller if it wants them to survive. */
  presets: GraphicPreset[]

  show: (def: GraphicDef) => void
  hide: () => void
  clear: () => void
  savePreset: (label: string, def: GraphicDef) => void
  removePreset: (id: string) => void
}

export const useGraphicsStore = create<GraphicsState>((set, get) => ({
  live: null,
  presets: [],

  show: (def) => {
    getGraphicsRenderer()?.show(def)
    set({ live: def })
  },

  /** Animate off air. The renderer clears itself once the exit finishes. */
  hide: () => {
    getGraphicsRenderer()?.hide()
    set({ live: null })
  },

  /** Immediate removal, no animation — the panic button. */
  clear: () => {
    getGraphicsRenderer()?.clear()
    set({ live: null })
  },

  savePreset: (label, def) => set(s => ({
    presets: [
      { id: `preset-${Date.now()}`, label, def },
      // Replace a preset of the same name rather than accumulating duplicates
      // every time an operator re-saves the one they are tuning.
      ...s.presets.filter(p => p.label !== label),
    ],
  })),

  removePreset: (id) => set(s => ({ presets: s.presets.filter(p => p.id !== id) })),
}))

/** True while anything is on the graphics layer — drives the compositor. */
export const graphicsActive = () => useGraphicsStore.getState().live !== null
