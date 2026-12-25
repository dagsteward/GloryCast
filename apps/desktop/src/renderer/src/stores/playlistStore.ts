import { create } from 'zustand'

// ─────────────────────────────────────────────────────────────────────────────
// Playlist — an ordered run of clips, cued ahead and played out in turn.
//
// Deliberately holds no MediaStream and no element. An item is a reference to
// a library asset; the clip itself is built on the media engine only when the
// item is loaded, and torn down when it is done. A fifty-item playlist must
// not mean fifty decoders running at once.
// ─────────────────────────────────────────────────────────────────────────────

export interface PlaylistItem {
  id: string
  /** Where the bytes are. gcmedia:// in the desktop app, blob: in a browser. */
  url: string
  name: string
  kind: 'video' | 'audio'
  /** Known once the clip has been loaded at least once. Seconds. */
  duration?: number
  /** Skipped on playout, kept in the list. A cut item should not be deleted. */
  disabled?: boolean
}

export type PlaylistMode =
  /** Stop at the end of each item and wait. The default: a producer takes. */
  | 'manual'
  /** Roll straight into the next enabled item. */
  | 'auto'
  /** Auto-advance, and start again at the top. For a loop of pre-roll. */
  | 'loop'

interface PlaylistState {
  items: PlaylistItem[]
  /** The item loaded on the player, playing or paused. */
  currentId: string | null
  mode: PlaylistMode

  add: (items: Omit<PlaylistItem, 'id'>[]) => void
  remove: (id: string) => void
  move: (id: string, delta: number) => void
  toggleDisabled: (id: string) => void
  clear: () => void

  setCurrent: (id: string | null) => void
  setMode: (mode: PlaylistMode) => void
  setDuration: (id: string, duration: number) => void

  /**
   * The item after `id` that is actually playable. Returns null at the end
   * unless looping. Skips disabled items rather than stopping on one.
   */
  nextOf: (id: string | null) => PlaylistItem | null
  prevOf: (id: string | null) => PlaylistItem | null
}

let seq = 0
const uid = () => `pl-${Date.now().toString(36)}-${(seq++).toString(36)}`

export const usePlaylistStore = create<PlaylistState>((set, get) => ({
  items: [],
  currentId: null,
  mode: 'manual',

  add: (incoming) => set(s => ({
    items: [...s.items, ...incoming.map(i => ({ ...i, id: uid() }))],
  })),

  remove: (id) => set(s => ({
    items: s.items.filter(i => i.id !== id),
    // Removing what is loaded clears the player rather than leaving it
    // pointing at an item that is no longer in the list.
    currentId: s.currentId === id ? null : s.currentId,
  })),

  move: (id, delta) => set(s => {
    const from = s.items.findIndex(i => i.id === id)
    if (from < 0) return {}
    const to = Math.max(0, Math.min(s.items.length - 1, from + delta))
    if (to === from) return {}
    const items = [...s.items]
    const [it] = items.splice(from, 1)
    items.splice(to, 0, it)
    return { items }
  }),

  toggleDisabled: (id) => set(s => ({
    items: s.items.map(i => i.id === id ? { ...i, disabled: !i.disabled } : i),
  })),

  clear: () => set({ items: [], currentId: null }),

  setCurrent: (currentId) => set({ currentId }),
  setMode: (mode) => set({ mode }),

  setDuration: (id, duration) => set(s => ({
    items: s.items.map(i => i.id === id ? { ...i, duration } : i),
  })),

  nextOf: (id) => {
    const { items, mode } = get()
    const playable = items.filter(i => !i.disabled)
    if (playable.length === 0) return null
    const at = playable.findIndex(i => i.id === id)
    if (at < 0) return playable[0]
    if (at + 1 < playable.length) return playable[at + 1]
    return mode === 'loop' ? playable[0] : null
  },

  prevOf: (id) => {
    const { items } = get()
    const playable = items.filter(i => !i.disabled)
    if (playable.length === 0) return null
    const at = playable.findIndex(i => i.id === id)
    if (at <= 0) return null
    return playable[at - 1]
  },
}))
