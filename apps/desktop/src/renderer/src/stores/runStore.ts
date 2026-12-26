import { create } from 'zustand'

/**
 * The run of show: what happens, in what order, for how long.
 *
 * A live event is a schedule before it is a set of camera angles, and the
 * question that actually goes wrong is "are we over, and by how much" —
 * which no switcher answers. This holds the plan and measures the show
 * against it.
 *
 * Planned durations and actual durations are kept apart on purpose. A
 * segment that was meant to take six minutes and took eleven is the single
 * most useful thing to know when deciding what to cut, and overwriting the
 * plan with what happened would destroy it.
 */

export interface Segment {
  id: string
  title: string
  /** Planned length in seconds. 0 means open-ended. */
  planned: number
  /** Source armed when this segment is taken. */
  sourceId: string | null
  notes: string
  /** Seconds this segment actually ran. Set when it ends. */
  actual: number | null
}

interface RunState {
  segments: Segment[]
  /** Index of the segment on air; null before the show starts. */
  current: number | null
  /** Epoch ms the current segment began. */
  startedAt: number | null
  /** Epoch ms the whole show began. */
  showStartedAt: number | null

  add:      (title?: string) => void
  update:   (id: string, patch: Partial<Segment>) => void
  remove:   (id: string) => void
  move:     (id: string, by: number) => void
  go:       (index: number) => void
  next:     () => void
  end:      () => void
  resetRun: () => void
}

const KEY = 'gc-run-of-show'

function newSegment(title = 'New segment'): Segment {
  return { id: `seg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
           title, planned: 300, sourceId: null, notes: '', actual: null }
}

/**
 * A blank page is the wrong thing to hand someone: it gives no idea what a
 * segment is meant to be. These are deliberately generic — an opener, a
 * main item, a close — rather than the parts of any one kind of event.
 */
function seed(): Segment[] {
  return [
    { ...newSegment('Pre-roll / holding slide'), planned: 300 },
    { ...newSegment('Welcome'),                  planned: 180 },
    { ...newSegment('Main segment'),             planned: 1800 },
    { ...newSegment('Close and outro'),          planned: 240 },
  ]
}

function load(): Segment[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return seed()
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed) || !parsed.length) return seed()
    return parsed.map((s: Partial<Segment>) => ({ ...newSegment(), ...s }))
  } catch { return seed() }
}

function persist(segments: Segment[]) {
  // The plan is saved; where the show had got to is not. Reopening the app
  // mid-service and finding it still claims to be on segment 3 of a show
  // that ended yesterday is worse than starting the clock again.
  try {
    localStorage.setItem(KEY, JSON.stringify(
      segments.map(({ id, title, planned, sourceId, notes }) =>
        ({ id, title, planned, sourceId, notes, actual: null })),
    ))
  } catch { /* a full quota must not stop a show */ }
}

export const useRunStore = create<RunState>((set, get) => ({
  segments: load(),
  current: null,
  startedAt: null,
  showStartedAt: null,

  add: (title) => set(s => {
    const segments = [...s.segments, newSegment(title)]
    persist(segments)
    return { segments }
  }),

  update: (id, patch) => set(s => {
    const segments = s.segments.map(x => x.id === id ? { ...x, ...patch } : x)
    persist(segments)
    return { segments }
  }),

  remove: (id) => set(s => {
    const i = s.segments.findIndex(x => x.id === id)
    const segments = s.segments.filter(x => x.id !== id)
    persist(segments)
    // Removing a segment before the live one would silently shift the show
    // forward a slot, so the pointer follows it.
    let current = s.current
    if (current !== null && i >= 0) {
      if (i === current) current = null
      else if (i < current) current = current - 1
    }
    return { segments, current }
  }),

  move: (id, by) => set(s => {
    const i = s.segments.findIndex(x => x.id === id)
    const j = i + by
    if (i < 0 || j < 0 || j >= s.segments.length) return {}
    const segments = [...s.segments]
    ;[segments[i], segments[j]] = [segments[j], segments[i]]
    persist(segments)
    let current = s.current
    if (current === i) current = j
    else if (current === j) current = i
    return { segments, current }
  }),

  go: (index) => set(s => {
    if (index < 0 || index >= s.segments.length) return {}
    const now = Date.now()
    // Close the outgoing segment with what it really took.
    const segments = s.segments.map((seg, i) =>
      i === s.current && s.startedAt
        ? { ...seg, actual: Math.round((now - s.startedAt) / 1000) }
        : seg)
    return {
      segments,
      current: index,
      startedAt: now,
      showStartedAt: s.showStartedAt ?? now,
    }
  }),

  next: () => {
    const { current, segments, go } = get()
    const i = current === null ? 0 : current + 1
    if (i < segments.length) go(i)
  },

  end: () => set(s => {
    const now = Date.now()
    const segments = s.segments.map((seg, i) =>
      i === s.current && s.startedAt
        ? { ...seg, actual: Math.round((now - s.startedAt) / 1000) }
        : seg)
    return { segments, current: null, startedAt: null }
  }),

  resetRun: () => set(s => ({
    segments: s.segments.map(x => ({ ...x, actual: null })),
    current: null, startedAt: null, showStartedAt: null,
  })),
}))

/** mm:ss, or h:mm:ss past an hour. Negative renders as -mm:ss. */
export function clock(totalSeconds: number): string {
  const neg = totalSeconds < 0
  const t = Math.abs(Math.round(totalSeconds))
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const s = t % 60
  const body = h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`
  return (neg ? '-' : '') + body
}
