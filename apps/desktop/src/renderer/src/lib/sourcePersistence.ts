/**
 * Remembering the operator's sources between sessions.
 *
 * Scenes, overlays and the PiP were already persisted, but the sources they
 * point at were not — so every launch began with a full source list of
 * nothing and a production full of "Missing source". A producer had to
 * rebuild their inputs before every service.
 *
 * Only what can honestly be rebuilt is written down. See SourceSpec: screen
 * shares need a fresh OS pick, call guests are not here, and file-backed
 * sources are held as blob URLs that do not survive the window.
 */
import { useMediaEngine, type SavedSource } from '../hooks/useMediaEngine'

const KEY = 'gc-sources'

/** Written on a timer: a drag that nudges a transform fires continuously. */
const DEBOUNCE_MS = 400
let timer: ReturnType<typeof setTimeout> | null = null

function collect(): SavedSource[] {
  return useMediaEngine.getState().sources
    .filter(s => s.spec)
    .map(s => ({
      id: s.id,
      label: s.label,
      type: s.type,
      deviceId: s.deviceId,
      spec: s.spec!,
      fit: s.fit,
      transform: s.transform,
      chroma: s.chroma,
      background: s.background,
      removeBackground: s.removeBackground,
      clip: s.type === 'media'
        ? { volume: s.volume ?? 1, muted: s.muted ?? true, loop: s.loop ?? true } : undefined,
    }))
}

function write(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(collect()))
  } catch {
    // A full quota must never interrupt a show. The cost of failing here is
    // one session's source list, not the broadcast.
  }
}

function read(): SavedSource[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    // Hand-edited or half-written storage should not take the app down on
    // launch, so anything that is not a sane array is treated as absent.
    if (!Array.isArray(parsed)) return []
    return parsed.filter(x => x && typeof x.id === 'string' && x.spec && typeof x.spec.kind === 'string')
  } catch {
    return []
  }
}

/**
 * Rebuild last session's sources, then keep the record current.
 *
 * Safe to call more than once: restoreSaved skips ids that already exist, and
 * a second subscription would only write the same thing twice.
 */
export async function startSourcePersistence(): Promise<void> {
  const saved = read()
  if (saved.length) {
    try {
      await useMediaEngine.getState().restoreSaved(saved)
    } catch (err) {
      // A restore that fails should cost the source list, not the launch.
      console.warn('[sources] could not restore the previous session:', err)
    }
  }

  // The OS tells us when a device appears or disappears. A camera plugged
  // back in should return on its own: the operator has enough to do
  // mid-service without re-adding a source and rebuilding the scenes that
  // referenced it.
  //
  // Debounced because a single USB camera typically fires several
  // devicechange events as its video and audio nodes enumerate, and each
  // one would otherwise start its own round of getUserMedia.
  let settle: ReturnType<typeof setTimeout> | null = null
  navigator.mediaDevices?.addEventListener?.('devicechange', () => {
    if (settle) clearTimeout(settle)
    settle = setTimeout(() => { void useMediaEngine.getState().reacquireMissing() }, 600)
  })

  let last = useMediaEngine.getState().sources
  useMediaEngine.subscribe(state => {
    if (state.sources === last) return
    last = state.sources
    if (timer) clearTimeout(timer)
    timer = setTimeout(write, DEBOUNCE_MS)
  })
}

/** Forget the saved sources — used by "start a new production". */
export function clearSavedSources(): void {
  try { localStorage.removeItem(KEY) } catch { /* nothing to undo */ }
}
