/**
 * Programme layouts: more than one source on screen at once.
 *
 * Until now programme was one shot, with an inset and four overlay channels
 * on top. That covers a camera with a logo in the corner; it does not cover
 * the arrangements a presenter actually asks for - me and my slides side by
 * side, three guests across, a panel of four, a speaker with the screen share
 * beside them. Each of those was a manual fight with the inset.
 *
 * A layout is a set of boxes. The operator picks the shape, drops a source in
 * each box, and the compositor draws them. Boxes are fractions of the frame,
 * so one layout serves the wide output and the vertical one.
 *
 * Slots are drawn through insetLayers, which means a source that is keyed
 * stays keyed inside a layout - a presenter cut out of a green screen sits in
 * their box over the backdrop, rather than bringing the green with them.
 */
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'

export interface Slot { x: number; y: number; width: number; height: number }

export type LayoutId =
  | 'solo' | 'side' | 'main-side' | 'three' | 'quad'
  | 'stack' | 'spotlight' | 'band'

export interface LayoutDef {
  id: LayoutId
  label: string
  /** What it is for, in the operator's words, not the geometry's. */
  note: string
  slots: Slot[]
}

/* A gutter so boxes do not touch; the frame reads as composed rather than
   sliced. Kept small - a presenter wants screen area, not margins. */
const G = 0.012

export const LAYOUTS: LayoutDef[] = [
  { id: 'solo', label: 'Full frame', note: 'One source, the whole frame', slots: [
    { x: 0, y: 0, width: 1, height: 1 },
  ] },
  { id: 'side', label: 'Side by side', note: 'Two equal — a conversation', slots: [
    { x: G,            y: 0.25, width: 0.5 - G * 1.5, height: 0.5 },
    { x: 0.5 + G / 2,  y: 0.25, width: 0.5 - G * 1.5, height: 0.5 },
  ] },
  { id: 'main-side', label: 'Main + side', note: 'Slides large, presenter beside', slots: [
    { x: G,     y: 0.14, width: 0.66,        height: 0.72 },
    { x: 0.68 + G, y: 0.32, width: 0.31 - G * 2, height: 0.36 },
  ] },
  { id: 'three', label: 'Three across', note: 'Three guests, equal weight', slots: [
    { x: G,                 y: 0.32, width: 1 / 3 - G * 1.4, height: 0.36 },
    { x: 1 / 3 + G / 2,     y: 0.32, width: 1 / 3 - G * 1.4, height: 0.36 },
    { x: 2 / 3 + G / 2,     y: 0.32, width: 1 / 3 - G * 1.4, height: 0.36 },
  ] },
  { id: 'quad', label: 'Quad', note: 'Four — a panel, or four cameras', slots: [
    { x: G,           y: G,           width: 0.5 - G * 1.5, height: 0.5 - G * 1.5 },
    { x: 0.5 + G / 2, y: G,           width: 0.5 - G * 1.5, height: 0.5 - G * 1.5 },
    { x: G,           y: 0.5 + G / 2, width: 0.5 - G * 1.5, height: 0.5 - G * 1.5 },
    { x: 0.5 + G / 2, y: 0.5 + G / 2, width: 0.5 - G * 1.5, height: 0.5 - G * 1.5 },
  ] },
  { id: 'stack', label: 'Stacked', note: 'One above the other — reads well vertical', slots: [
    { x: 0.14, y: G,           width: 0.72, height: 0.5 - G * 1.5 },
    { x: 0.14, y: 0.5 + G / 2, width: 0.72, height: 0.5 - G * 1.5 },
  ] },
  { id: 'spotlight', label: 'Spotlight', note: 'One large, two small below', slots: [
    { x: 0.11,          y: 0.06, width: 0.78,          height: 0.56 },
    { x: 0.11,          y: 0.64, width: 0.39 - G,      height: 0.28 },
    { x: 0.50 + G,      y: 0.64, width: 0.39 - G,      height: 0.28 },
  ] },
  { id: 'band', label: 'Speaker + band', note: 'Speaker full, a strip across the foot', slots: [
    { x: 0,    y: 0,    width: 1,    height: 1 },
    { x: 0.06, y: 0.70, width: 0.88, height: 0.22 },
  ] },
]

export function layoutDef(id: LayoutId): LayoutDef {
  return LAYOUTS.find(l => l.id === id) ?? LAYOUTS[0]!
}

interface LayoutState {
  layout: LayoutId
  /** One source per box, by index. A hole is a box left empty on purpose. */
  slots: (string | null)[]
  radius: number
  setLayout: (id: LayoutId) => void
  assign: (index: number, sourceId: string | null) => void
  clearAll: () => void
  setRadius: (r: number) => void
}

export const useLayoutStore = create<LayoutState>()(devtools(persist((set, get) => ({
  layout: 'solo',
  slots: [],
  // Normalised to the box's height and clamped to 0.5 by the compositor, so
  // 10 was not "ten pixels" but a stadium. The inset uses 0.06; a layout box
  // is far larger, and the same fraction on a large box reads as a lozenge
  // rather than a rounded rectangle.
  radius: 0.02,

  setLayout: (id) => set(() => {
    // Sources already placed keep their box where the new shape has one, so
    // switching from three-across to quad does not empty the frame mid-show.
    const want = layoutDef(id).slots.length
    const kept = get().slots.slice(0, want)
    while (kept.length < want) kept.push(null)
    return { layout: id, slots: kept }
  }),

  assign: (index, sourceId) => set(s => {
    const next = [...s.slots]
    while (next.length <= index) next.push(null)
    // The same source in two boxes is a copy of one shot beside itself, which
    // is almost always a misclick rather than an effect.
    if (sourceId) for (let i = 0; i < next.length; i++) if (next[i] === sourceId) next[i] = null
    next[index] = sourceId
    return { slots: next }
  }),

  clearAll: () => set({ slots: [] }),
  setRadius: (radius) => set({ radius: Math.max(0, Math.min(0.5, radius)) }),
}), { name: 'glorycast-layout' })))
