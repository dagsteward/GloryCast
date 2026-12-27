import { create } from 'zustand'
import { getLimits, onLimitsChange } from '../lib/limits'
import { useAppStore } from './appStore'

// ─────────────────────────────────────────────────────────────────────────────
// Output format — the shape and size of the programme.
//
// A property of the production, not of a page: the switcher, playback, the
// webinar stage and every graphic have to agree, or a lower third composed
// against one frame goes out against another.
// ─────────────────────────────────────────────────────────────────────────────

export interface OutputFormat {
  id: string
  label: string
  /** Shown in the picker. Where people actually send this shape. */
  hint: string
  width: number
  height: number
  ratio: string
}

export const OUTPUT_FORMATS: OutputFormat[] = [
  { id: '1080p',   label: '1080p',        hint: 'YouTube, Facebook, a projector', width: 1920, height: 1080, ratio: '16 / 9' },
  { id: '720p',    label: '720p',         hint: 'Same shape, lighter on the machine', width: 1280, height:  720, ratio: '16 / 9' },
  { id: '2160p',   label: '4K',           hint: 'Demanding; only with a capable GPU', width: 3840, height: 2160, ratio: '16 / 9' },
  { id: 'vertical',label: 'Vertical',     hint: 'Reels, Shorts, TikTok, Stories',  width: 1080, height: 1920, ratio: '9 / 16' },
  { id: 'vertical-hd', label: 'Vertical HD', hint: 'Taller frame, lighter encode', width:  720, height: 1280, ratio: '9 / 16' },
  { id: 'square',  label: 'Square',       hint: 'Feed posts that must not crop',   width: 1080, height: 1080, ratio: '1 / 1' },
  { id: 'portrait',label: 'Portrait 4:5', hint: 'Instagram feed, maximum height',  width: 1080, height: 1350, ratio: '4 / 5' },
]

const DEFAULT_ID = '1080p'
const KEY = 'gc-output-format'

interface FormatState {
  format: OutputFormat
  /** Custom sizes the producer has made. Kept alongside the presets. */
  custom: OutputFormat[]
  setFormat: (id: string) => void
  /** Why the last format change was declined, for the UI to show. */
  refusal: string | null
  dismissRefusal: () => void
  /**
   * Define an arbitrary size. Presets cover the common cases; this covers
   * the LED wall, the lobby screen and the platform that wants something
   * nobody anticipated.
   */
  addCustom: (width: number, height: number, label?: string) => OutputFormat | null
  removeCustom: (id: string) => void
  /** Presets plus custom sizes, in picker order. */
  all: () => OutputFormat[]
}

const CUSTOM_KEY = 'gc-output-formats-custom'

/** Reduce to lowest terms, so 1080x1350 reads as 4 / 5. */
function ratioOf(w: number, h: number): string {
  const gcd = (a: number, b: number): number => b === 0 ? a : gcd(b, a % b)
  const g = gcd(w, h) || 1
  return `${w / g} / ${h / g}`
}

function loadCustom(): OutputFormat[] {
  try {
    const raw = localStorage.getItem(CUSTOM_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter(f =>
      typeof f?.width === 'number' && typeof f?.height === 'number') : []
  } catch { return [] }
}

function load(): OutputFormat {
  try {
    const id = localStorage.getItem(KEY)
    const pool = [...OUTPUT_FORMATS, ...loadCustom()]
    return pool.find(f => f.id === id) ?? OUTPUT_FORMATS[0]
  } catch {
    // A format that cannot be read is not worth failing a service over.
    return OUTPUT_FORMATS[0]
  }
}

/** Live-ness, read from the store that owns it. appStore does not import
 *  this module, so there is no cycle and no need to parse persisted JSON. */
function isStreamingNow(): boolean {
  return useAppStore.getState().isStreaming === true
}

export const useFormatStore = create<FormatState>((set, get) => ({
  format: load(),
  custom: loadCustom(),
  refusal: null,

  all: () => [...OUTPUT_FORMATS, ...get().custom],

  setFormat: (id) => {
    const format = get().all().find(f => f.id === id)
    if (!format) return

    // Refused while live, and this is not timidity. Changing the format
    // resizes the very canvas captureStream() is feeding MediaRecorder, so
    // the encoder's input changes shape underneath it. VP8 cannot follow
    // that mid-recording, FFmpeg reads the result as corrupt, and RTMP has
    // no way to renegotiate resolution — the platform simply drops the
    // stream. The operator sees "live" while the broadcast is already gone.
    // There is no safe way to honour this request, so it is declined with
    // a reason rather than half-performed.
    if (get().format.id !== format.id && isStreamingNow()) {
      set({ refusal: `Stop the stream before switching to ${format.label}. Changing output size mid-broadcast drops the feed, and the platform will not take it back without a restart.` })
      return
    }

    // The free edition's ceiling. Refused with the reason rather than
    // silently serving a smaller frame: an operator who picked 1080p and
    // got 720p without being told would rightly call that a bug.
    const limits = getLimits()
    if (format.height > limits.maxOutputHeight) {
      set({ refusal: `${format.label} needs a licence — the free edition goes up to ${limits.maxOutputHeight}p. Activate a licence in Settings to use it.` })
      return
    }
    if (format.height > format.width && !limits.vertical) {
      set({ refusal: `Vertical output is part of the full edition. Activate a licence in Settings to use ${format.label}.` })
      return
    }

    try { localStorage.setItem(KEY, format.id) } catch { /* not worth failing over */ }
    set({ format, refusal: null })
  },

  dismissRefusal: () => set({ refusal: null }),

  addCustom: (width, height, label) => {
    // Encoders want even dimensions; an odd one fails or is silently
    // rounded, and finding that out mid-stream is the wrong time.
    const w = Math.round(width / 2) * 2
    const h = Math.round(height / 2) * 2
    if (!Number.isFinite(w) || !Number.isFinite(h)) return null
    if (w < 128 || h < 128 || w > 7680 || h > 7680) return null

    const existing = get().all().find(f => f.width === w && f.height === h)
    if (existing) { get().setFormat(existing.id); return existing }

    const format: OutputFormat = {
      id: `custom-${w}x${h}`,
      label: label?.trim() || `${w} × ${h}`,
      hint: 'Custom size',
      width: w, height: h, ratio: ratioOf(w, h),
    }
    const custom = [...get().custom, format]
    try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(custom)) } catch { /* ignore */ }
    set({ custom })
    get().setFormat(format.id)
    return format
  },

  removeCustom: (id) => {
    const custom = get().custom.filter(f => f.id !== id)
    try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(custom)) } catch { /* ignore */ }
    // Removing what is selected falls back rather than leaving the
    // programme pointing at a size that no longer exists.
    const format = get().format.id === id ? OUTPUT_FORMATS[0] : get().format
    if (format !== get().format) { try { localStorage.setItem(KEY, format.id) } catch { /* ignore */ } }
    set({ custom, format })
  },
}))

/**
 * Bring the chosen format inside the current ceiling.
 *
 * Called at startup and whenever the entitlement changes, because a licence
 * can lapse while the app is open and a saved 4K choice outlives the trial
 * that allowed it. Picking the tallest allowed 16:9 rather than refusing
 * keeps the operator streaming; the banner already says why it changed.
 */
function clampToLimits(): void {
  const { format, setFormat } = useFormatStore.getState()
  const limits = getLimits()
  const tooTall = format.height > limits.maxOutputHeight
  const notAllowedVertical = format.height > format.width && !limits.vertical
  if (!tooTall && !notAllowedVertical) return

  const allowed = OUTPUT_FORMATS
    .filter(f => f.height <= limits.maxOutputHeight)
    .filter(f => limits.vertical || f.height <= f.width)
    .sort((a, b) => b.height - a.height)[0]
  if (!allowed || allowed.id === format.id) return

  // Straight to state: setFormat would refuse while streaming, and this is
  // the one case where the change is the safe outcome rather than the risk.
  try { localStorage.setItem(KEY, allowed.id) } catch { /* not worth failing over */ }
  useFormatStore.setState({ format: allowed })
  void setFormat
}

clampToLimits()
onLimitsChange(clampToLimits)

export { DEFAULT_ID }
