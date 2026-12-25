import { create } from 'zustand'
import type { GraphicDef } from '@glorycast/media-engine'
import { getGraphicsRenderers } from '../hooks/useCompositor'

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
  /**
   * Edit a slot in place. If that slot is currently on air the change goes
   * straight to the layer — a misspelt name has to be fixable while it is
   * up, not after taking it off and putting it back.
   */
  updatePreset: (id: string, def: GraphicDef, label?: string) => void
  /**
   * Move the graphic that is on air. Offsets are fractions of the frame.
   * Persisted back to whichever slot it came from, so a position corrected
   * once during rehearsal is still right next week.
   */
  nudgeLive: (offsetX: number, offsetY: number) => void
  removePreset: (id: string) => void
}

/**
 * Slots any stream needs on day one. Real, working graphics — firing one
 * puts it on air — so the bank is useful before anyone opens the editor,
 * and each doubles as a worked example of a kind and a palette.
 *
 * Deliberately generic. A speaker strap, a welcome card and a notice ticker
 * serve a church service, a podcast, a conference panel or a product launch
 * equally; seeding them with one audience's wording would make every other
 * operator's first job deleting things.
 */
const DEFAULT_PRESETS: GraphicPreset[] = [
  { id: 'p-speaker',   label: 'Speaker',      def: { kind: 'lower-third', style: 'panel',   theme: 'midnight', primary: 'Alex Morgan', secondary: 'Guest Speaker' } },
  { id: 'p-host',      label: 'Host',         def: { kind: 'lower-third', style: 'stack',   theme: 'violet',   primary: 'Jordan Reed', secondary: 'Host' } },
  { id: 'p-topic',     label: 'Topic',        def: { kind: 'lower-third', style: 'bar',     theme: 'news',     primary: 'Today on the show', secondary: 'Building a studio from scratch' } },
  { id: 'p-welcome',   label: 'Welcome',      def: { kind: 'message',     theme: 'grace',    primary: 'Welcome', secondary: 'Thanks for joining us' } },
  { id: 'p-brb',       label: 'Be Right Back',def: { kind: 'message',     theme: 'still',    primary: 'Be right back', secondary: 'We will resume shortly' } },
  { id: 'p-notices',   label: 'Ticker',       def: { kind: 'ticker',      theme: 'news',     primary: 'Welcome to the stream · Drop your questions in the chat · New episodes every week', speed: 120 } },
  { id: 'p-countdown', label: 'Starting Soon',def: { kind: 'countdown',   theme: 'midnight', primary: 'Starting in', completeText: 'Welcome' } },
  { id: 'p-bug',       label: 'Text Bug',     def: { kind: 'bug',         theme: 'royal',    primary: 'LIVE' } },
  // Ships without an image on purpose: a placeholder mark would go to air
  // looking like somebody else's channel. The slot prompts for one.
  { id: 'p-logo',      label: 'Logo',         def: { kind: 'logo',        theme: 'royal',    primary: 'Logo', size: 0.12, opacity: 0.9 } },
  { id: 'p-follow',    label: 'Follow',       def: { kind: 'lower-third', style: 'minimal',  theme: 'gold',     primary: 'Follow the channel', secondary: 'New streams every week' } },
  { id: 'p-service',   label: 'Scripture',    def: { kind: 'lower-third', style: 'panel',    theme: 'worship',  primary: 'Pastor James Wilson', secondary: 'Senior Pastor' } },
]

/** Presets the operator saved, kept across restarts. */
const STORE_KEY = 'gc-graphics-presets'

function loadPresets(): GraphicPreset[] {
  try {
    const raw = localStorage.getItem(STORE_KEY)
    if (!raw) return DEFAULT_PRESETS
    const saved = JSON.parse(raw) as GraphicPreset[]
    return Array.isArray(saved) && saved.length > 0 ? saved : DEFAULT_PRESETS
  } catch {
    // A corrupt entry must not take the Production page down with it.
    return DEFAULT_PRESETS
  }
}

function persist(presets: GraphicPreset[]) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(presets)) } catch { /* quota or private mode */ }
}

export const useGraphicsStore = create<GraphicsState>((set, get) => ({
  live: null,
  presets: loadPresets(),

  show: (def) => {
    for (const r of getGraphicsRenderers()) r.show(def)
    set({ live: def })
  },

  /** Animate off air. The renderer clears itself once the exit finishes. */
  hide: () => {
    for (const r of getGraphicsRenderers()) r.hide()
    set({ live: null })
  },

  /** Immediate removal, no animation — the panic button. */
  clear: () => {
    for (const r of getGraphicsRenderers()) r.clear()
    set({ live: null })
  },

  savePreset: (label, def) => set(s => {
    const presets = [
      { id: `preset-${Date.now()}`, label, def },
      // Replace a preset of the same name rather than accumulating duplicates
      // every time an operator re-saves the one they are tuning.
      ...s.presets.filter(p => p.label !== label),
    ]
    persist(presets)
    return { presets }
  }),

  updatePreset: (id, def, label) => set(s => {
    const presets = s.presets.map(p =>
      p.id === id ? { ...p, def, label: label ?? p.label } : p)
    persist(presets)

    const was = s.presets.find(p => p.id === id)
    const isLive = !!was && !!s.live
      && s.live.kind === was.def.kind && s.live.primary === was.def.primary
    if (isLive) {
      // Same kind, so the renderer updates in place rather than animating
      // off and back on — the correction should not look like a new graphic.
      for (const r of getGraphicsRenderers()) r.show(def)
      return { presets, live: def }
    }
    return { presets }
  }),

  nudgeLive: (offsetX, offsetY) => set(s => {
    if (!s.live) return {}
    const def = { ...s.live, offsetX, offsetY }
    // Same kind, so this updates in place rather than re-animating — the
    // graphic has to follow the pointer, not flash on every move.
    for (const r of getGraphicsRenderers()) r.show(def)

    // Write it back to the slot it came from, matched on what identifies a
    // graphic to the operator rather than on position, which is the thing
    // being changed.
    const slot = s.presets.find(p =>
      p.def.kind === s.live!.kind && p.def.primary === s.live!.primary)
    if (!slot) return { live: def }

    const presets = s.presets.map(p => p.id === slot.id ? { ...p, def } : p)
    persist(presets)
    return { live: def, presets }
  }),

  removePreset: (id) => set(s => {
    const presets = s.presets.filter(p => p.id !== id)
    persist(presets)
    return { presets }
  }),
}))

/** True while anything is on the graphics layer — drives the compositor. */
export const graphicsActive = () => useGraphicsStore.getState().live !== null
