/**
 * useMediaEngine — singleton media state via Zustand.
 *
 * Streams (MediaStream objects) live in a module-level Map so they are never
 * serialised into React state and survive re-renders without being cloned.
 * All serialisable metadata (device lists, bus assignments, source labels) is
 * in the Zustand store so components re-render when it changes.
 */
import { create } from 'zustand'
import { openDeck, getDeck } from '../lib/presentation'
import { DEFAULT_CHROMA, type ChromaKey } from '@glorycast/media-engine'
import {
  setVirtualBackground, clearVirtualBackground,
  type VirtualBackground,
} from '../lib/virtualBackground'

/**
 * Chromium exposes the SAME physical microphone/camera as multiple
 * MediaDeviceInfo entries — a synthetic "default" alias, a synthetic
 * "communications" alias (Windows only), and the actual hardware device —
 * all sharing one groupId. Left unfiltered, every input strip in the mixer
 * (and every "Add Source → Camera" picker entry) shows the same physical
 * device two or three times, each truncated to a near-identical label and
 * crammed together — which reads as broken/overlapping text, not as three
 * legitimately different microphones.
 */
const isVirtualCamera = (d: MediaDeviceInfo): boolean =>
  d.kind === 'videoinput' && /virtual|\bNDI\b|vMix|ManyCam|\bOBS\b|LSVCam|XSplit|Snap Camera/i.test(d.label)

function dedupeDevices(devices: MediaDeviceInfo[]): MediaDeviceInfo[] {
  const isSynthetic = (d: MediaDeviceInfo) =>
    d.deviceId === 'default' || d.deviceId === 'communications'

  // Real hardware entries first, so when a group collides we keep the one
  // with the actual product name rather than the generic "Default" alias.
  const ordered = [...devices].sort(
    (a, b) => Number(isSynthetic(a)) - Number(isSynthetic(b)),
  )

  const seen = new Set<string>()
  const out: MediaDeviceInfo[] = []
  for (const d of ordered) {
    const key = d.groupId || d.deviceId
    if (seen.has(key)) continue
    seen.add(key)
    out.push(d)
  }
  // Physical cameras ahead of virtual ones. The first entry is what "default"
  // means to the rest of the app, and NDI Webcam, vMix and ManyCam register
  // cameras that exist but cannot start until something feeds them.
  return out.sort((a, b) => Number(isVirtualCamera(a)) - Number(isVirtualCamera(b)))
}

// ─── Types ────────────────────────────────────────────────────────────────────

export type SourceType =
  | 'camera' | 'screen' | 'media' | 'pattern'
  | 'image' | 'color' | 'timer' | 'clock' | 'presentation'
  | 'ndi' | 'network' | 'browser'
  /** Audio only — a desk feed or lapel mic. Carries no video. */
  | 'microphone'
  /** A remote guest joining over the call link, from a browser. */
  | 'guest'

/** Sources fed over the network (NDI / RTMP-SRT-HLS relays). */
export type NetworkProtocol = 'ndi' | 'rtmp' | 'srt' | 'hls' | 'whep'

export interface MediaSourceMeta {
  id: string
  label: string
  type: SourceType
  deviceId?: string
  active: boolean
  hasVideo: boolean
  hasAudio: boolean
  /** For network sources — connection target + live status. */
  protocol?: NetworkProtocol
  url?: string
  status?: 'connecting' | 'live' | 'offline'
  /** Why a source is offline, when we know — shown in the deck. */
  error?: string
  /** How the source is fitted into the frame. */
  fit?: SourceFit
  /** Position and size within the frame; absent means fills it. */
  transform?: SourceTransform
  /** Chroma key, for a presenter shot against a screen. */
  chroma?: ChromaKey
  /** What shows through once the real background is removed. */
  background?: VirtualBackground
  /** Cut the subject out with the segmentation model, no screen needed. */
  removeBackground?: boolean
  /** How to rebuild this source on the next launch. Absent means it cannot
   *  be rebuilt, which is true of screen shares, guests and file-backed
   *  sources — see SourceSpec. */
  spec?: SourceSpec
  /** Set when a restored source could not be reacquired, e.g. the camera is
   *  no longer plugged in. The source is kept so scenes still resolve. */
  missing?: boolean
  /** Media clips only — transport and per-clip audio. */
  playing?: boolean
  loop?: boolean
  /** 0..1, applied to the clip's own element before it reaches the mixer. */
  volume?: number
  muted?: boolean
}

export interface AppearanceConfig {
  theme:   'dark' | 'dim' | 'light'
  accent:  'purple' | 'blue' | 'teal' | 'orange' | 'rose'
  density: 'compact' | 'normal' | 'comfortable'
  fontSize: 'sm' | 'md' | 'lg'
  showMonitorLabels: boolean
}

// ─── Module-level singletons (not reactive, survive re-renders) ───────────────

const _streams = new Map<string, MediaStream>()

// Hidden video elements for media file playback
const _mediaVideos = new Map<string, HTMLVideoElement>()
/** Frame-listener teardown per browser source, so removing one stops it. */
const _pages = new Set<string>()

/* ── NDI ──────────────────────────────────────────────────────────────────
 * The main process pulls RGBA frames off the wire and ships them here. We
 * paint each one onto an offscreen canvas and capture that canvas as a
 * MediaStream, so an NDI camera becomes an ordinary source: the compositor,
 * the mixer, PiP, recording and both output shapes need no special case.
 */
const _ndiCanvases = new Map<string, { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; gotFrame: boolean }>()
let _ndiUnsubscribe: (() => void) | null = null

/** One listener for every receiver, dispatched by id. */
function ensureNdiListener(): void {
  if (_ndiUnsubscribe) return
  const onFrame = (window as any).glorycast?.ndi?.onFrame
  if (typeof onFrame !== 'function') return

  _ndiUnsubscribe = onFrame((f: { id: string; width: number; height: number; data: Uint8Array }) => {
    const entry = _ndiCanvases.get(f.id)
    if (!entry || !f.width || !f.height) return
    if (entry.canvas.width !== f.width || entry.canvas.height !== f.height) {
      entry.canvas.width = f.width
      entry.canvas.height = f.height
    }
    entry.gotFrame = true
    // The buffer arrives as a copy already, so there is no aliasing risk in
    // wrapping it rather than copying a second time.
    const bytes = f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data)
    entry.ctx.putImageData(new ImageData(new Uint8ClampedArray(bytes.buffer as ArrayBuffer, bytes.byteOffset, f.width * f.height * 4), f.width, f.height), 0, 0)
  })
}

/**
 * Open an NDI sender and expose it as a MediaStream.
 * Resolves false when there is no NDI runtime, so the caller can say so
 * rather than leaving a source that silently never lights up.
 */
async function attachNdi(id: string, name: string, url?: string): Promise<{ ok: boolean; error?: string }> {
  const ndi = (window as any).glorycast?.ndi
  if (!ndi?.open) return { ok: false, error: 'NDI is only available in the desktop app.' }

  const probe = await ndi.receiveAvailable?.()
  if (probe && !probe.available) return { ok: false, error: probe.error ?? 'No NDI runtime installed.' }

  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: false })
  if (!ctx) return { ok: false, error: 'Could not create a canvas for the NDI frames.' }
  _ndiCanvases.set(id, { canvas, ctx, gotFrame: false })
  ensureNdiListener()

  const res = await ndi.open({ id, name, url })
  if (!res?.ok) { _ndiCanvases.delete(id); return { ok: false, error: res?.error ?? 'Could not open the NDI source.' } }

  // Capture only once a frame has sized the canvas. A track takes its
  // dimensions from the canvas at the moment captureStream is called and
  // keeps them: start at a guessed 1920x1080 and a 1280x700 sender arrives
  // as a small image inside a big frame, which the compositor then scales to
  // fill — the picture reads as heavily zoomed and cropped on every monitor,
  // worst of all on the vertical one. NDI also takes a second or two to
  // connect, so there is nothing to size against immediately.
  const sized = await new Promise<boolean>(resolve => {
    const started = Date.now()
    const tick = () => {
      if (_ndiCanvases.get(id)?.gotFrame) return resolve(true)
      if (Date.now() - started > 8000) return resolve(false)
      setTimeout(tick, 100)
    }
    tick()
  })
  if (!sized) {
    _ndiCanvases.delete(id)
    await ndi.close(id)
    return { ok: false, error: `No video from "${name}" — the sender may be audio-only or unreachable.` }
  }

  const stream: MediaStream | null = (canvas as any).captureStream?.(60) ?? null
  if (!stream) { _ndiCanvases.delete(id); await ndi.close(id); return { ok: false, error: 'This browser cannot capture a canvas.' } }
  _streams.set(id, stream)
  return { ok: true }
}

function detachNdi(id: string): void {
  if (!_ndiCanvases.has(id)) return
  _ndiCanvases.delete(id)
  _streams.delete(id)
  void (window as any).glorycast?.ndi?.close?.(id)
}

let _uid = 0
// The counter alone is not enough. It lives in module scope, so anything
// that re-evaluates this module - a hot reload while developing - restarts
// it at zero and hands out an id that an existing source already holds. Two
// sources with one id means the wrong one goes to air, and the fault looks
// like the compositor rather than the rack. The suffix makes a collision
// impossible however often the module is loaded.
const _run = Math.random().toString(36).slice(2, 7)
function uid(prefix: string) { return `${prefix}-${++_uid}${_uid > 0 ? '' : ''}-${_run}` }

/** Get the actual MediaStream for a source id (null if not started) */
/**
 * The <video> element behind an imported clip, for transport UI that needs
 * the things an element knows and the store does not — position, duration,
 * and when it ends. Read it; drive it through the store's transport methods
 * so state stays in step.
 */
/**
 * Decode one frame of a paused clip so it has a picture before it is played.
 *
 * A paused <video> emits nothing through captureStream, so a cued clip
 * arrived on preview, programme and every thumbnail as pure black — and
 * since clips are cued paused on purpose, every imported clip looked broken
 * until someone pressed play. Seeking a paused element forces exactly one
 * decode, which the capture then carries: a poster frame, with nothing
 * playing and no audio.
 *
 * Nudged slightly off zero because seeking to the position it already holds
 * is not a seek, and some containers decode nothing at exactly 0.
 */
function primePosterFrame(video: HTMLVideoElement): void {
  const seek = () => {
    // Only while paused and untouched: doing this to a clip already playing
    // would jump it backwards on air.
    if (!video.paused || video.currentTime > 0) return
    try {
      const d = video.duration
      video.currentTime = Number.isFinite(d) && d > 0 ? Math.min(0.04, d / 2) : 0.04
    } catch { /* nothing to show is better than throwing on import */ }
  }
  if (video.readyState >= 1) seek()
  else video.addEventListener('loadedmetadata', seek, { once: true })
}

export function getMediaElement(id: string | null | undefined): HTMLVideoElement | null {
  return id ? _mediaVideos.get(id) ?? null : null
}

export function getStream(id: string | null | undefined): MediaStream | null {
  if (!id) return null
  return _streams.get(id) ?? null
}

// ─── Test pattern (SMPTE-ish colour bars with clock) ─────────────────────────

function createTestPatternStream(): MediaStream {
  const canvas = document.createElement('canvas')
  canvas.width = 1280; canvas.height = 720
  const ctx = canvas.getContext('2d')!

  const BARS = ['#c0c0c0','#c0c000','#00c0c0','#00c000','#c000c0','#c00000','#0000c0']
  let raf = 0

  function draw() {
    const bw = canvas.width / BARS.length
    BARS.forEach((c, i) => {
      ctx.fillStyle = c
      ctx.fillRect(i * bw, 0, bw, canvas.height * 0.75)
    })
    // Bottom black strip with clock
    ctx.fillStyle = '#000'
    ctx.fillRect(0, canvas.height * 0.75, canvas.width, canvas.height * 0.25)
    ctx.fillStyle = '#fff'
    ctx.font = 'bold 22px monospace'
    ctx.fillText(`GloryCast AI  ·  ${new Date().toLocaleTimeString()}`, 32, canvas.height - 20)
    // Red "TEST" badge
    ctx.fillStyle = '#ef4444'
    ctx.fillRect(canvas.width - 120, canvas.height - 52, 100, 34)
    ctx.fillStyle = '#fff'
    ctx.font = 'bold 18px monospace'
    ctx.fillText('TEST', canvas.width - 107, canvas.height - 29)
    raf = requestAnimationFrame(draw)
  }
  draw()

  const stream = canvas.captureStream(30)
  // Attach cleanup handle
  ;(stream as any).__stopRaf = () => cancelAnimationFrame(raf)
  return stream
}

// ─── Generated canvas sources (color / image / countdown / clock) ─────────────
// These give GloryCast a native source palette comparable to a hardware/software
// switcher — no external app required. Each renders onto a 1080p canvas and is
// captured into a MediaStream so it switches like any camera.

function makeCanvasStream(
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  fps = 12,
): MediaStream {
  const canvas = document.createElement('canvas')
  canvas.width = 1920; canvas.height = 1080
  const ctx = canvas.getContext('2d')!
  let raf = 0
  const loop = () => { draw(ctx, canvas.width, canvas.height); raf = requestAnimationFrame(loop) }
  loop()
  const stream = canvas.captureStream(fps)
  ;(stream as any).__stopRaf = () => cancelAnimationFrame(raf)
  return stream
}

/**
 * Capture a browser source's page, picture and sound together.
 *
 * The stream is an ordinary one, so the page is scaled, keyed, faded,
 * monitored, recorded and streamed exactly like a camera.
 */
async function capturePage(id: string, width: number, height: number, fps: number): Promise<MediaStream> {
  const mediaId = await window.glorycast?.browserSource?.captureId?.(id)
  if (!mediaId) throw new Error('The page closed before it could be shown.')
  // Electron's page capture takes Chromium's older constraint form, which
  // the DOM types no longer describe.
  const from = { chromeMediaSource: 'tab', chromeMediaSourceId: mediaId }
  return navigator.mediaDevices.getUserMedia({
    audio: { mandatory: from },
    video: { mandatory: {
      ...from, maxFrameRate: fps,
      minWidth: width, maxWidth: width, minHeight: height, maxHeight: height,
    } },
  } as unknown as MediaStreamConstraints)
}

function createColorStream(color: string): MediaStream {
  return makeCanvasStream((ctx, w, h) => {
    ctx.fillStyle = color
    ctx.fillRect(0, 0, w, h)
  }, 4)
}

/**
 * How a still image is fitted into the 16:9 program frame.
 *   cover   — fill the frame, cropping the overflow (broadcast default)
 *   contain — show the whole image, pillar/letterboxing the remainder
 *   fill    — stretch to the frame, ignoring aspect ratio
 * Matches the fit control a vMix operator expects on an image input.
 */
/**
 * How a source meets a frame of a different shape.
 *
 * The case that matters both ways round: a 9:16 phone clip on a 16:9
 * programme loses its top and bottom to 'cover', and a 16:9 camera on a
 * 9:16 feed loses most of its width. 'blur' is the answer to both — the
 * whole frame, centred over a blurred copy of itself, so nothing is
 * cropped and no screen is left half black.
 */
export type SourceFit = 'cover' | 'contain' | 'fill' | 'blur'

/**
 * Where a source sits in the frame and how big it is.
 *
 * scale is a multiple of the frame, x and y are offsets from centre as a
 * fraction of it — so a placement survives a change of output resolution,
 * and the same numbers mean the same thing on the wide and vertical feeds.
 */
export interface SourceTransform { x: number; y: number; scale: number }

/**
 * What a source needs to exist again after a restart.
 *
 * Only kinds that can honestly be rebuilt carry one. A screen share cannot:
 * the operating system requires a fresh pick each session. A call guest
 * cannot: the guest is not here. A media or image file cannot either, because
 * both are held as blob URLs that die with the window — restoring those needs
 * a real path, which is separate work.
 */
/** One source as written to disk. */
export interface SavedSource {
  id: string
  label: string
  type: SourceType
  deviceId?: string
  spec: SourceSpec
  fit?: SourceFit
  transform?: SourceTransform
  chroma?: ChromaKey
  background?: VirtualBackground
  removeBackground?: boolean
  /** How a clip was set up: a walk-in track left unmuted comes back unmuted. */
  clip?: { volume: number; muted: boolean; loop: boolean }
}

/** Where a picked file lives, or undefined for one that is not on disk. */
const pathOf = (file: File): string | undefined => (file as File & { path?: string }).path || undefined

/**
 * A clip behind a <video> element, captured as a stream.
 *
 * Always starts paused, and muted unless the operator had already unmuted it,
 * so adding or restoring one never puts sound on air by surprise.
 */
function openClip(id: string, url: string, clip = { volume: 1, muted: true, loop: true }): MediaStream | null {
  const video = document.createElement('video')
  video.crossOrigin = 'anonymous'
  video.src = url
  video.loop = clip.loop
  video.muted = clip.muted
  video.volume = clip.volume
  _mediaVideos.set(id, video)
  primePosterFrame(video)
  return video.captureStream?.(30) ?? null
}

export type SourceSpec =
  | { kind: 'camera';     deviceId: string; label: string }
  | { kind: 'microphone'; deviceId: string; label: string }
  | { kind: 'color';      color: string; label: string }
  | { kind: 'pattern' }
  | { kind: 'clock' }
  | { kind: 'countdown';  minutes: number; label: string }
  | { kind: 'text';       text: string; label: string }
  | { kind: 'network';    protocol: NetworkProtocol; url?: string; label: string }
  | { kind: 'browser';    url: string; width: number; height: number; fps: number; label: string
      /** An online video with its own transport, rather than a page. */
      player?: boolean }
  // The path is the CONVERTED pdf, not what the operator picked: restoring a
  // deck must not depend on a converter still being installed, or on the
  // original .pptx still sitting where it was when the service was built.
  /** A clip, sound file or picture, by where it is on disk. */
  | { kind: 'file'; path: string; media: 'video' | 'audio' | 'image'; label: string }
  | { kind: 'presentation'; path: string; label: string; pages: number; page?: number }

export const NO_TRANSFORM: SourceTransform = { x: 0, y: 0, scale: 1 }

/**
 * Live fit mode per source id. Held outside React (like the stream pool) so the
 * canvas draw loop can read the current value every frame without the stream
 * being torn down and rebuilt when the operator changes the fit.
 */
const _fits = new Map<string, SourceFit>()

/**
 * The fit a source gets when nothing else is said.
 *
 * It used to be hard-coded to 'contain' at each of the four places a visual
 * source is created, so a producer who wanted everything cropped to fill had
 * to change every source by hand, every session. The default is theirs to
 * set and it survives a restart; a source they have adjusted themselves is
 * untouched by a later change to it.
 */
const DEFAULT_FIT: SourceFit = 'contain'

function loadDefaultFit(): SourceFit {
  try {
    const raw = localStorage.getItem('gc-default-fit')
    if (raw === 'cover' || raw === 'contain' || raw === 'fill' || raw === 'blur') return raw
  } catch { /* a locked or full store must not stop a show */ }
  return DEFAULT_FIT
}

function createImageStream(url: string, id: string): MediaStream {
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.src = url
  let ready = false
  img.onload = () => { ready = true }
  return makeCanvasStream((ctx, w, h) => {
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h)
    if (!ready) return

    // Previously this was hard-coded to cover, so any image whose aspect ratio
    // differed from 16:9 was silently cropped with no way to see the whole
    // thing — a portrait photo lost its top and bottom entirely.
    const fit = _fits.get(id) ?? 'cover'
    const ir = img.width / img.height, cr = w / h

    if (fit === 'fill') {
      ctx.drawImage(img, 0, 0, w, h)
      return
    }

    // cover crops the overflowing axis; contain shrinks to show everything.
    const wide = fit === 'cover' ? ir > cr : ir < cr
    let dw: number, dh: number
    if (wide) { dh = h; dw = h * ir } else { dw = w; dh = w / ir }
    ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh)
  }, 4)
}

function createCountdownStream(targetTs: number, label: string): MediaStream {
  return makeCanvasStream((ctx, w, h) => {
    const grad = ctx.createLinearGradient(0, 0, 0, h)
    grad.addColorStop(0, '#0b0b16'); grad.addColorStop(1, '#05050a')
    ctx.fillStyle = grad; ctx.fillRect(0, 0, w, h)

    const remain = Math.max(0, targetTs - Date.now())
    const m = Math.floor(remain / 60000)
    const s = Math.floor((remain % 60000) / 1000)
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'

    if (label) {
      ctx.font = '600 64px system-ui, sans-serif'
      ctx.fillStyle = 'rgba(255,255,255,0.72)'
      ctx.fillText(label, w / 2, h / 2 - 180)
    }
    ctx.font = 'bold 280px ui-monospace, monospace'
    ctx.fillStyle = remain === 0 ? '#ef4444' : '#ffffff'
    ctx.fillText(`${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`, w / 2, h / 2 + 20)
  })
}

function createClockStream(): MediaStream {
  return makeCanvasStream((ctx, w, h) => {
    ctx.fillStyle = '#05050a'; ctx.fillRect(0, 0, w, h)
    const now = new Date()
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.font = 'bold 260px ui-monospace, monospace'
    ctx.fillStyle = '#ffffff'
    ctx.fillText(now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }), w / 2, h / 2)
    ctx.font = '600 64px system-ui, sans-serif'
    ctx.fillStyle = 'rgba(255,255,255,0.6)'
    ctx.fillText(now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }), w / 2, h / 2 + 200)
  })
}

// Text / title source — word-wrapped centred text on a solid background.
function createTextStream(text: string, bg = '#0b0b16', fg = '#ffffff'): MediaStream {
  return makeCanvasStream((ctx, w, h) => {
    ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h)
    ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.font = '700 96px system-ui, sans-serif'
    const words = (text || 'Text').split(/\s+/)
    const lines: string[] = []
    let line = ''
    for (const word of words) {
      const test = line ? `${line} ${word}` : word
      if (ctx.measureText(test).width > w * 0.86 && line) { lines.push(line); line = word }
      else line = test
    }
    if (line) lines.push(line)
    const lh = 120
    const start = h / 2 - ((lines.length - 1) * lh) / 2
    lines.forEach((l, i) => ctx.fillText(l, w / 2, start + i * lh))
  }, 4)
}

// ─── Default appearance ───────────────────────────────────────────────────────

const DEFAULT_APPEARANCE: AppearanceConfig = {
  theme:   'dark',
  accent:  'purple',
  density: 'normal',
  fontSize: 'md',
  showMonitorLabels: true,
}

const ACCENT_VARS: Record<AppearanceConfig['accent'], string> = {
  purple: '124 58 237',
  blue:   '37 99 235',
  teal:   '13 148 136',
  orange: '234 88 12',
  rose:   '225 29 72',
}

function applyAppearance(cfg: AppearanceConfig) {
  const root = document.documentElement
  root.style.setProperty('--accent', ACCENT_VARS[cfg.accent])

  const themes = ['theme-dark','theme-dim','theme-light']
  root.classList.remove(...themes)
  if (cfg.theme !== 'dark') root.classList.add(`theme-${cfg.theme}`)

  root.dataset.density = cfg.density
  root.dataset.fontSize = cfg.fontSize
  try { localStorage.setItem('gc-appearance', JSON.stringify(cfg)) } catch {}
}

function loadAppearance(): AppearanceConfig {
  try {
    const raw = localStorage.getItem('gc-appearance')
    if (raw) return { ...DEFAULT_APPEARANCE, ...JSON.parse(raw) }
  } catch {}
  return DEFAULT_APPEARANCE
}

// ─── Zustand store ────────────────────────────────────────────────────────────

interface MediaEngineState {
  // Device enumeration
  cameras:      MediaDeviceInfo[]
  microphones:  MediaDeviceInfo[]
  permissionState: 'unknown' | 'prompt' | 'granted' | 'denied'

  // Source pool (metadata only — streams in _streams map)
  sources:   MediaSourceMeta[]
  previewId: string | null
  programId: string | null

  // Appearance
  appearance: AppearanceConfig

  // ── Actions ──────────────────────────────────────────────────────────────
  enumerateDevices:  () => Promise<void>
  requestPermission: () => Promise<boolean>
  addCamera:         (deviceId: string, label: string) => Promise<string | null>
  addMicrophone:     (deviceId: string, label: string) => Promise<string | null>
  addRemoteStream:   (id: string, label: string, stream: MediaStream) => string
  addScreenSource:   () => Promise<string | null>
  addMediaFile:      (file: File) => string
  /** Put a Media Library asset on the rail, by its gcmedia:// URL. */
  addLibraryAsset:   (url: string, name: string, kind: 'video' | 'image' | 'audio') => string
  addTestPattern:    () => string
  // ── Generated sources (native palette — no external switcher needed) ──
  addColorSource:    (color: string, label?: string) => string
  addImageSource:    (file: File) => string
  /** A deck as a source. Returns the id, or an error to show the operator. */
  addPresentation:   (path: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>
  /** Move a deck source to a slide. Out of range is clamped, not an error. */
  showSlide:         (id: string, page: number) => void
  /** A web page as a source: alert boxes, chat overlays, HTML graphics. */
  addBrowserSource:  (url: string, label?: string, width?: number, height?: number, fps?: number, player?: boolean)
    => Promise<{ ok: true; id: string } | { ok: false; error: string }>
  /** Reload a browser source whose page has gone stale or failed. */
  reloadBrowser:     (id: string) => void
  /** The fit new sources inherit. Persisted. */
  defaultFit:        SourceFit
  setDefaultFit:     (fit: SourceFit) => void
  /** Force every existing source to one fit — the global override. */
  applyFitToAll:     (fit: SourceFit) => void
  /** Drop every hand-placed position and zoom, back to the fit alone. */
  resetAllFraming:   () => void
  setSourceFit:      (id: string, fit: SourceFit) => void
  /** Move and resize a source within the frame. */
  setSourceChroma:   (id: string, patch: Partial<ChromaKey>) => void
  setSourceBackground: (id: string, bg: VirtualBackground) => void
  setSourceRemoval:  (id: string, on: boolean) => void
  setSourceTransform: (id: string, t: Partial<SourceTransform>) => void
  resetSourceTransform: (id: string) => void
  toggleMediaPlayback: (id: string) => void
  seekMedia:         (id: string, seconds: number) => void
  setMediaVolume:    (id: string, volume: number) => void
  setMediaMuted:     (id: string, muted: boolean) => void
  setMediaLoop:      (id: string, loop: boolean) => void
  /**
   * Record that a clip started or stopped on its own — reaching its end,
   * say. Transport methods already do this; this is for the element
   * changing state without being asked.
   */
  setMediaPlaying:   (id: string, playing: boolean) => void
  addCountdownSource:(minutes: number, label?: string) => string
  addClockSource:    () => string
  addTextSource:     (text: string, label?: string) => string
  /** Add an NDI / network ingest source. Tries to attach a live stream from
   *  `url` when one is given (HTTP/MJPEG/MP4/WebM/HLS playable by <video>). */
  addNetworkSource:  (opts: { protocol: NetworkProtocol; url?: string; label?: string }) => string
  removeSource:      (id: string) => void
  reorderSource:     (id: string, toIndex: number) => void
  /** Rebuild last session's sources, keeping their ids so scenes resolve. */
  restoreSaved:      (saved: SavedSource[]) => Promise<void>
  /** Reconnect sources whose device has been plugged back in. */
  reacquireMissing:  () => Promise<void>
  /** Reorder the source pool — drag one source onto another's slot. */
  reorderSources:    (fromId: string, toId: string) => void
  assignToPreview:   (id: string) => void
  assignToProgram:   (id: string) => void
  cutToProgram:      () => void
  setAppearance:     (patch: Partial<AppearanceConfig>) => void
}

export const useMediaEngine = create<MediaEngineState>((set, get) => {
  const savedAppearance = loadAppearance()
  applyAppearance(savedAppearance)

  /**
   * Notice when a device goes away.
   *
   * A camera unplugged mid-service used to leave the source sitting there
   * showing its last frame — no message, nothing in the deck to say the
   * shot was dead. The operator found out when they cut to it.
   *
   * The source is marked, never removed: scenes and overlays refer to it by
   * id, and deleting it would break every arrangement built around that
   * camera for what may be a cable knocked loose for ten seconds.
   */
  const watchDevice = (id: string, stream: MediaStream): void => {
    for (const track of stream.getTracks()) {
      track.addEventListener('ended', () => {
        set(st => ({
          sources: st.sources.map(x => x.id === id
            ? { ...x, active: false, missing: true,
                error: 'Device disconnected — it will come back on its own when you plug it in again.' }
            : x),
        }))
      })
    }
  }

  return {
    cameras:         [],
    microphones:     [],
    permissionState: 'unknown',
    sources:         [],
    previewId:       null,
    programId:       null,
    appearance:      savedAppearance,

    // ── enumerateDevices ────────────────────────────────────────────────────
    enumerateDevices: async () => {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices()
        set({
          cameras:     dedupeDevices(devices.filter(d => d.kind === 'videoinput')),
          microphones: dedupeDevices(devices.filter(d => d.kind === 'audioinput')),
        })
        // Chromium withholds device names until access is allowed, so a name
        // is proof of it. Nothing read that before, and Settings went on
        // asking for a permission the app already had.
        if (devices.some(d => d.label)) set({ permissionState: 'granted' })
      } catch (e) {
        console.warn('[MediaEngine] enumerateDevices:', e)
      }
    },

    // ── requestPermission ───────────────────────────────────────────────────
    requestPermission: async () => {
      // One at a time, and only a refusal counts as one. Asked for together,
      // a default camera that was busy - or a virtual one with no source
      // picked - failed the whole request and was reported as "denied", on a
      // machine where access had been allowed all along.
      let refused = 0
      for (const ask of [{ audio: true }, { video: true }]) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia(ask)
          stream.getTracks().forEach(t => t.stop())
        } catch (e) {
          if (e instanceof DOMException && e.name === 'NotAllowedError') refused++
        }
      }
      const ok = refused < 2
      set({ permissionState: ok ? 'granted' : 'denied' })
      await get().enumerateDevices()
      return ok
    },

    // ── addCamera ───────────────────────────────────────────────────────────
    addCamera: async (deviceId, label) => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: deviceId === 'default'
            ? { width: 1280, height: 720 }
            : { deviceId: { exact: deviceId }, width: 1280, height: 720 },
          audio: false,
        })
        const id = uid('cam')
        _streams.set(id, stream)
        watchDevice(id, stream)
        set(s => ({
          sources: [...s.sources, {
            id, label, type: 'camera', deviceId,
            spec: { kind: 'camera', deviceId, label },
            active: true, hasVideo: true, hasAudio: false,
          }],
        }))
        return id
      } catch (e) {
        console.warn('[MediaEngine] addCamera:', e)
        return null
      }
    },

    /**
     * Add a microphone or desk feed as an audio-only source.
     *
     * Nothing else could produce a mixer channel: cameras are captured with
     * audio: false, and the mixer refuses a stream with no audio track. Add
     * Source offered no microphone at all, so the Audio Mixer had nothing to
     * mix and looked broken. This is the input the whole desk depends on.
     *
     * Processing is left off deliberately. Browser echo cancellation, noise
     * suppression and AGC are tuned for a laptop mic on a call; on a board
     * feed they pump and gate exactly where a preacher pauses for effect.
     */
    /**
     * Register a stream we did not capture ourselves -- a remote guest's.
     *
     * Everything else here opens a device and owns the result. A guest's
     * tracks arrive from the call instead, so this takes the stream as given
     * and only does the registration half. The id is the caller's, not a
     * fresh one, so the same guest reconnecting lands on the same strip
     * rather than piling up a new channel each time their Wi-Fi drops.
     */
    addRemoteStream: (id, label, stream) => {
      _streams.set(id, stream)
      const hasVideo = stream.getVideoTracks().length > 0
      const hasAudio = stream.getAudioTracks().length > 0
      // A guest was the one source type given no fit at all, so it fell
      // through to cover — and a phone held upright publishes a 9:16
      // picture, which cover crops to a narrow strip of the middle of
      // somebody's face. Blur instead: the whole picture is kept, with a
      // blurred copy filling the sides, which is what every broadcaster
      // does with a phone call. A guest on a laptop is 16:9 and sees no
      // difference, since blur only fills where the shapes disagree.
      //
      // Keep an existing choice. This runs again on every track that
      // arrives, and resetting the fit when their camera joins would undo
      // whatever the operator had already set.
      if (!_fits.has(id)) _fits.set(id, 'blur')
      const fit = _fits.get(id) ?? 'blur'
      set(s => ({
        sources: [
          ...s.sources.filter(x => x.id !== id),
          {
            id, label, type: 'guest' as const, active: true, hasVideo, hasAudio, fit,
            // Carry across what the operator set before their video
            // arrived, or keying a caller would be undone a moment later.
            chroma: s.sources.find(x => x.id === id)?.chroma,
            background: s.sources.find(x => x.id === id)?.background,
            removeBackground: s.sources.find(x => x.id === id)?.removeBackground,
            transform: s.sources.find(x => x.id === id)?.transform,
          },
        ],
      }))
      return id
    },

    addMicrophone: async (deviceId, label) => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: false,
          audio: {
            deviceId: deviceId && deviceId !== 'default' ? { exact: deviceId } : undefined,
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        })
        if (stream.getAudioTracks().length === 0) {
          stream.getTracks().forEach(t => t.stop())
          return null
        }

        const id = uid('mic')
        _streams.set(id, stream)
        watchDevice(id, stream)
        set(s => ({
          sources: [...s.sources, {
            id, label, type: 'microphone', deviceId,
            active: true, hasVideo: false, hasAudio: true,
            spec: { kind: 'microphone', deviceId, label },
          }],
        }))
        return id
      } catch (e) {
        console.warn('[MediaEngine] addMicrophone:', e)
        return null
      }
    },

    // ── addScreenSource ─────────────────────────────────────────────────────
    addScreenSource: async () => {
      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: { width: 1920, height: 1080, frameRate: 30 } as MediaTrackConstraints,
          audio: true,
        })
        const id = uid('screen')
        const label = 'Screen Capture'
        _streams.set(id, stream)

        // Auto-remove when user clicks browser "Stop sharing"
        stream.getVideoTracks()[0]?.addEventListener('ended', () => get().removeSource(id))

        set(s => ({
          sources: [...s.sources, {
            id, label, type: 'screen',
            active: true, hasVideo: true, hasAudio: true,
          }],
        }))
        return id
      } catch (e) {
        if ((e as DOMException).name !== 'NotAllowedError')
          console.warn('[MediaEngine] addScreenSource:', e)
        return null
      }
    },

    // ── addMediaFile ────────────────────────────────────────────────────────
    addMediaFile: (file) => {
      const id = uid('media')
      const url = URL.createObjectURL(file)
      const path = pathOf(file)
      const audio = file.type.startsWith('audio/')
      _fits.set(id, get().defaultFit)
      const stream = openClip(id, url)
      if (stream) _streams.set(id, stream)

      set(s => ({
        sources: [...s.sources, {
          id, label: file.name.replace(/\.[^.]+$/, ''), type: 'media',
          active: !!stream, hasVideo: !audio, hasAudio: true,
          fit: get().defaultFit, playing: false, loop: true, volume: 1, muted: true,
          ...(path ? { spec: { kind: 'file', path, media: audio ? 'audio' : 'video', label: file.name } } : {}),
        }],
      }))
      return id
    },

    // ── addLibraryAsset ─────────────────────────────────────────────────────
    // Same construction as addMediaFile, but fed by a URL the main process
    // serves rather than a blob from a file picker, so the clip survives a
    // restart and is never pulled into memory whole.
    addLibraryAsset: (url, name, kind) => {
      const id = uid(kind === 'image' ? 'img' : 'media')
      const at = /^gcmedia:\/\/file\/(.+)$/.exec(url)?.[1]
      const from = at ? { spec: { kind: 'file' as const, path: decodeURIComponent(at), media: kind, label: name } } : {}

      if (kind === 'image') {
        // Same path as a dropped image: a canvas stream the compositor can
        // sample, which is also what makes the fit control work on it.
        _fits.set(id, get().defaultFit)
        _streams.set(id, createImageStream(url, id))
        set(s => ({
          sources: [...s.sources, {
            id, label: name.replace(/\.[^.]+$/, ''), type: 'image',
            active: true, hasVideo: true, hasAudio: false, fit: get().defaultFit, ...from,
          }],
        }))
        return id
      }

      // An audio-only file still rides a <video> element — it is the same
      // transport, and captureStream gives the mixer a channel either way.
      _fits.set(id, get().defaultFit)
      const stream = openClip(id, url)
      if (stream) _streams.set(id, stream)

      set(s => ({
        sources: [...s.sources, {
          id, label: name.replace(/\.[^.]+$/, ''),
          type: 'media',
          active: !!stream,
          hasVideo: kind !== 'audio',
          hasAudio: true,
          fit: get().defaultFit, playing: false, loop: true, volume: 1, muted: true, ...from,
        }],
      }))
      return id
    },

    // ── Media transport ─────────────────────────────────────────────────────
    // Imported clips are ordinary <video> elements driving a captured stream,
    // so transport is just element control. Kept on the engine rather than in
    // a component so any page (Production, Playback) drives the same clip.

    toggleMediaPlayback: (id) => {
      const video = _mediaVideos.get(id)
      if (!video) return
      const willPlay = video.paused
      if (willPlay) void video.play().catch(() => {})
      else video.pause()
      set(s => ({ sources: s.sources.map(x => x.id === id ? { ...x, playing: willPlay } : x) }))
    },

    seekMedia: (id, seconds) => {
      const video = _mediaVideos.get(id)
      if (video && Number.isFinite(video.duration)) {
        video.currentTime = Math.max(0, Math.min(video.duration, seconds))
      }
    },

    setMediaVolume: (id, volume) => {
      const video = _mediaVideos.get(id)
      const v = Math.max(0, Math.min(1, volume))
      if (video) { video.volume = v; video.muted = v === 0 }
      set(s => ({ sources: s.sources.map(x => x.id === id ? { ...x, volume: v, muted: v === 0 } : x) }))
    },

    setMediaMuted: (id, muted) => {
      const video = _mediaVideos.get(id)
      if (video) video.muted = muted
      set(s => ({ sources: s.sources.map(x => x.id === id ? { ...x, muted } : x) }))
    },

    setMediaLoop: (id, loop) => {
      const video = _mediaVideos.get(id)
      if (video) video.loop = loop
      set(s => ({ sources: s.sources.map(x => x.id === id ? { ...x, loop } : x) }))
    },

    setMediaPlaying: (id, playing) => {
      set(s => ({ sources: s.sources.map(x => x.id === id ? { ...x, playing } : x) }))
    },

    // ── addTestPattern ──────────────────────────────────────────────────────
    addTestPattern: () => {
      const id = uid('pattern')
      const stream = createTestPatternStream()
      _streams.set(id, stream)
      set(s => ({
        sources: [...s.sources, {
          id, label: 'Test Pattern', type: 'pattern',
          active: true, hasVideo: true, hasAudio: false,
          spec: { kind: 'pattern' },
        }],
      }))
      return id
    },

    // ── Generated source factories ──────────────────────────────────────────
    addColorSource: (color, label) => {
      const id = uid('color')
      _streams.set(id, createColorStream(color))
      set(s => ({ sources: [...s.sources, {
        id, label: label || 'Color Source', type: 'color',
        active: true, hasVideo: true, hasAudio: false,
        spec: { kind: 'color', color, label: label || 'Color Source' },
      }] }))
      return id
    },

    addBrowserSource: async (url, label, width = 1280, height = 720, fps = 30, player = false) => {
      const id = uid('web')
      const res = await window.glorycast?.browserSource?.create?.(id, url, width, height, player)
      if (!res?.ok) {
        // Nothing is added on a bad address: a dead tile in the deck that can
        // never produce a frame is worse than a refused click. The reason
        // goes back to the form, next to the field that caused it.
        return { ok: false as const, error: res?.error ?? 'Browser sources are not available in this build.' }
      }

      _pages.add(id)
      try {
        _streams.set(id, await capturePage(id, width, height, fps))
      } catch (err) {
        console.warn('[MediaEngine] page capture:', err)
        _pages.delete(id)
        void window.glorycast?.browserSource?.destroy?.(id)
        return { ok: false as const, error: 'That page opened but could not be captured. Try adding it again.' }
      }
      _fits.set(id, get().defaultFit)

      let name = label?.trim()
      if (!name) {
        // The host is what an operator recognises in a deck of eight tiles,
        // far more use than a truncated path.
        try { name = new URL(url).hostname.replace(/^www\./, '') } catch { name = 'Browser Source' }
      }

      set(s => ({ sources: [...s.sources, {
        id, label: name!, type: 'browser',
        active: true, hasVideo: true, hasAudio: true, fit: get().defaultFit,
        spec: { kind: 'browser', url, width, height, fps, label: name!, ...(player ? { player } : {}) },
      }] }))
      // A rack of videos all called "youtube.com" is no use, so an unnamed
      // one takes its title as soon as the player knows it.
      if (player && !label?.trim()) {
        const off = window.glorycast?.browserSource?.onMedia?.(f => {
          const title = f.id === id ? f.title.replace(/ - YouTube$/, '').trim() : ''
          if (!title || title === 'YouTube') return
          off?.()
          set(s => ({ sources: s.sources.map(x => x.id === id && x.spec?.kind === 'browser'
            ? { ...x, label: title, spec: { ...x.spec, label: title } } : x) }))
        })
        setTimeout(() => off?.(), 15_000)
      }
      return { ok: true as const, id }
    },

    reloadBrowser: (id) => {
      void window.glorycast?.browserSource?.reload?.(id)
      set(s => ({ sources: s.sources.map(x => x.id === id ? { ...x, error: undefined } : x) }))
    },

    addImageSource: (file) => {
      const id = uid('image')
      const url = URL.createObjectURL(file)
      _fits.set(id, get().defaultFit)
      _streams.set(id, createImageStream(url, id))
      set(s => ({ sources: [...s.sources, {
        id, label: file.name.replace(/\.[^.]+$/, ''), type: 'image',
        active: true, hasVideo: true, hasAudio: false, fit: get().defaultFit,
        ...(pathOf(file) ? { spec: { kind: 'file', path: pathOf(file)!, media: 'image', label: file.name } } : {}),
      }] }))
      return id
    },

    /**
     * A deck as a source.
     *
     * The file is converted to PDF in the main process where it is not one
     * already, read as bytes, rendered to a canvas, and that canvas captured
     * as a stream - so a deck is an input like any other. It can go on
     * programme, into a layout box, onto the vertical feed, or be keyed.
     *
     * Screen sharing PowerPoint puts the presenter's notes, taskbar and
     * mouse one slip away from going to air. This does not.
     */
    addPresentation: async (path) => {
      const conv = await window.glorycast?.presentation?.convert?.(path)
      if (!conv?.ok || !conv.pdf) {
        return { ok: false as const, error: conv?.error ?? 'That file could not be opened.' }
      }
      let bytes: ArrayBuffer
      try {
        bytes = await window.glorycast!.presentation!.read(conv.pdf)
      } catch {
        return { ok: false as const, error: 'The converted file could not be read back.' }
      }

      const id = uid('deck')
      const name = path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') ?? 'Presentation'
      try {
        const deck = await openDeck(id, bytes, name)
        _fits.set(id, 'contain')   // a slide is never cropped; losing a line of text is not a fit
        _streams.set(id, deck.canvas.captureStream(30))
        set(st => ({ sources: [...st.sources, {
          id, label: name, type: 'presentation' as const,
          active: true, hasVideo: true, hasAudio: false, fit: 'contain' as const,
          spec: { kind: 'presentation', path: conv.pdf!, label: name, pages: deck.pages, page: 1 },
        }] }))
        return { ok: true as const, id }
      } catch (err) {
        // The renderer's own words, where it has any. A generic sentence
        // reads the same whether the file is encrypted, damaged, or the
        // renderer itself failed to start - and those need different
        // actions from the operator.
        const why = err instanceof Error && err.message ? ` ${err.message}` : ''
        return { ok: false as const, error: `That presentation could not be rendered.${why}` }
      }
    },

    showSlide: (id, page) => {
      const deck = getDeck(id)
      if (!deck) return
      // The canvas is already captured, so repainting it moves the stream -
      // no teardown, and the deck stays on air through the slide change.
      void deck.show(page).then(() => set(st => ({
        sources: st.sources.map(x => x.id === id
          ? { ...x, spec: { ...(x.spec as object), page: deck.page } as typeof x.spec }
          : x),
      })))
    },

    // Changing fit only mutates the map the draw loop reads, so the image
    // re-fits on the very next frame with no stream teardown — the source stays
    // on air through the change, which matters if it is already in program.
    defaultFit: loadDefaultFit(),

    setDefaultFit: (fit) => {
      try { localStorage.setItem('gc-default-fit', fit) } catch { /* ignore */ }
      set({ defaultFit: fit })
    },

    applyFitToAll: (fit) => {
      set(s => {
        for (const x of s.sources) _fits.set(x.id, fit)
        return { sources: s.sources.map(x => ({ ...x, fit })) }
      })
    },

    resetAllFraming: () => {
      set(s => ({ sources: s.sources.map(x => ({ ...x, transform: undefined })) }))
    },

    setSourceFit: (id, fit) => {
      _fits.set(id, fit)
      set(s => ({ sources: s.sources.map(x => x.id === id ? { ...x, fit } : x) }))
    },

    setSourceRemoval: (id, on) => {
      set(s => ({
        sources: s.sources.map(x => x.id === id ? { ...x, removeBackground: on } : x),
      }))
    },

    setSourceBackground: (id, bg) => {
      // Drawn and registered before the state lands, so the first frame
      // the compositor renders with a background already has one.
      void (bg.kind === 'none'
        ? Promise.resolve(clearVirtualBackground(id))
        : setVirtualBackground(id, bg)
      ).then(() => {
        set(s => ({
          sources: s.sources.map(x => x.id === id ? { ...x, background: bg } : x),
        }))
      })
    },

    setSourceChroma: (id, patch) => {
      set(s => ({
        sources: s.sources.map(x => x.id === id
          ? { ...x, chroma: { ...DEFAULT_CHROMA, ...x.chroma, ...patch } }
          : x),
      }))
    },

    setSourceTransform: (id, t) => {
      set(s => ({
        sources: s.sources.map(x => {
          if (x.id !== id) return x
          const cur = x.transform ?? NO_TRANSFORM
          return {
            ...x,
            transform: {
              // Scale is bounded: below a tenth the source is a speck that
              // cannot be grabbed again, and above four it is unusable mush.
              scale: Math.max(0.1, Math.min(4, t.scale ?? cur.scale)),
              // Offsets are allowed past the edge on purpose — pushing a
              // source part-way out of frame is a real framing choice.
              x: Math.max(-2, Math.min(2, t.x ?? cur.x)),
              y: Math.max(-2, Math.min(2, t.y ?? cur.y)),
            },
          }
        }),
      }))
    },

    resetSourceTransform: (id) => {
      set(s => ({ sources: s.sources.map(x => x.id === id ? { ...x, transform: undefined } : x) }))
    },

    addCountdownSource: (minutes, label) => {
      const id = uid('timer')
      const target = Date.now() + Math.max(0, minutes) * 60000
      _streams.set(id, createCountdownStream(target, label ?? ''))
      set(s => ({ sources: [...s.sources, {
        id, label: label || `Countdown ${minutes}m`, type: 'timer',
        active: true, hasVideo: true, hasAudio: false,
        spec: { kind: 'countdown', minutes, label: label || `Countdown ${minutes}m` },
      }] }))
      return id
    },

    addClockSource: () => {
      const id = uid('clock')
      _streams.set(id, createClockStream())
      set(s => ({ sources: [...s.sources, {
        id, label: 'Clock', type: 'clock',
        active: true, hasVideo: true, hasAudio: false,
        spec: { kind: 'clock' },
      }] }))
      return id
    },

    addTextSource: (text, label) => {
      const id = uid('text')
      _streams.set(id, createTextStream(text))
      set(s => ({ sources: [...s.sources, {
        id, label: label || (text ? text.slice(0, 18) : 'Text'), type: 'image',
        active: true, hasVideo: true, hasAudio: false,
      }] }))
      return id
    },

    // ── addNetworkSource (NDI / RTMP-SRT-HLS ingest) ─────────────────────────
    addNetworkSource: ({ protocol, url, label }) => {
      const id = uid(protocol)
      const type: SourceType = protocol === 'ndi' ? 'ndi' : 'network'

      const defaultLabel: Record<NetworkProtocol, string> = {
        ndi: 'NDI Source',
        rtmp: 'RTMP Source', srt: 'SRT Source', hls: 'HLS Source', whep: 'WebRTC Source',
      }

      // Add the metadata immediately so the source shows in the deck while it
      // negotiates a connection.
      set(s => ({
        sources: [...s.sources, {
          id, label: label?.trim() || defaultLabel[protocol], type, protocol, url,
          active: false, hasVideo: true, hasAudio: true,
          status: url ? 'connecting' : 'offline',
          spec: { kind: 'network', protocol, url, label: label?.trim() || defaultLabel[protocol] },
        }],
      }))

      // NDI is received natively: the main process pulls frames off the wire
      // and we paint them into a canvas-backed stream. Until this existed the
      // NDI tab could discover a sender and then do nothing with it, which is
      // the worst of both worlds — it looked supported and was not.
      if (protocol === 'ndi') {
        const senderName = (label?.trim() || url || '').trim()
        if (senderName) {
          void attachNdi(id, senderName, url).then(res => {
            set(s => ({
              sources: s.sources.map(src => src.id === id
                ? { ...src, active: res.ok, status: res.ok ? 'live' : 'offline', error: res.error }
                : src),
            }))
          })
        } else {
          set(s => ({
            sources: s.sources.map(src => src.id === id
              ? { ...src, status: 'offline', error: 'Pick an NDI sender from the discovered list.' }
              : src),
          }))
        }
        return id
      }

      // When a directly-playable URL is supplied (vMix HTTP/MJPEG output, an
      // MP4/WebM relay, or a gateway HLS endpoint), attach a live <video> and
      // capture its frames into a MediaStream. Protocols that need a native
      // bridge (raw SRT) stay as a metadata-only slot until the bridge
      // feeds them a playable URL.
      if (url) {
        const video = document.createElement('video')
        video.src = url
        video.crossOrigin = 'anonymous'
        video.loop = true
        video.muted = false
        video.playsInline = true

        const markLive = () => {
          const stream: MediaStream | null = video.captureStream?.(30) ?? null
          if (stream) _streams.set(id, stream)
          set(s => ({
            sources: s.sources.map(src =>
              src.id === id ? { ...src, active: !!stream, status: stream ? 'live' : 'offline' } : src),
          }))
        }
        const markOffline = () => set(s => ({
          sources: s.sources.map(src => src.id === id ? { ...src, active: false, status: 'offline' } : src),
        }))

        video.addEventListener('canplay', markLive, { once: true })
        video.addEventListener('error', markOffline, { once: true })
        video.play().catch(() => {})
        _mediaVideos.set(id, video)
      }

      return id
    },

    // ── removeSource ────────────────────────────────────────────────────────
    removeSource: (id) => {
      const stream = _streams.get(id)
      if (stream) {
        ;(stream as any).__stopRaf?.()
        stream.getTracks().forEach(t => t.stop())
        _streams.delete(id)
      }
      const video = _mediaVideos.get(id)
      if (video) { video.pause(); video.src = ''; _mediaVideos.delete(id) }
      detachNdi(id)
      // A page's window keeps rendering, and keeps costing, until it is
      // destroyed. Removing the tile has to take the window with it.
      if (_pages.delete(id)) {
        void window.glorycast?.browserSource?.destroy?.(id)
      }
      set(s => ({
        sources:   s.sources.filter(src => src.id !== id),
        previewId: s.previewId === id ? null : s.previewId,
        programId: s.programId === id ? null : s.programId,
      }))
    },

    // ── reorderSources ──────────────────────────────────────────────────────
    reorderSources: (fromId, toId) => set(s => {
      if (fromId === toId) return {}
      const list = [...s.sources]
      const from = list.findIndex(src => src.id === fromId)
      const to   = list.findIndex(src => src.id === toId)
      if (from === -1 || to === -1) return {}
      const [moved] = list.splice(from, 1)
      list.splice(to, 0, moved)
      return { sources: list }
    }),

    // ── Bus assignments ─────────────────────────────────────────────────────
    // Dragging a card to a new place in the rack. The order is the running
    // order of the service for a lot of operators, so it is theirs to set.
    reorderSource: (id, toIndex) => set(st => {
      const from = st.sources.findIndex(x => x.id === id)
      if (from === -1) return st
      const sources = [...st.sources]
      const [moved] = sources.splice(from, 1)
      if (!moved) return st
      sources.splice(Math.max(0, Math.min(sources.length, toIndex)), 0, moved)
      return { sources }
    }),

    assignToPreview:  (id) => set({ previewId: id }),
    assignToProgram:  (id) => set({ programId: id }),
    cutToProgram:     ()   => set(s => ({ programId: s.previewId, previewId: null })),

    // ── Persistence ─────────────────────────────────────────────────────────

    /**
     * Rebuild the sources saved from the last session.
     *
     * The saved id is reused deliberately. Scenes, overlays and the PiP all
     * refer to sources by id, and they are persisted; handing a restored
     * camera a fresh id would leave every one of those pointing at nothing,
     * which is the "Missing source" the operator sees today.
     *
     * A camera that is no longer plugged in is kept and flagged `missing`
     * rather than dropped, for the same reason: dropping it would silently
     * break the scenes built around it, and the operator would have no idea
     * which source had gone.
     */
    restoreSaved: async (saved) => {
      for (const item of saved) {
        if (get().sources.some(x => x.id === item.id)) continue
        const { id, spec } = item
        let stream: MediaStream | null = null
        let missing = false

        try {
          switch (spec.kind) {
            case 'camera':
              stream = await navigator.mediaDevices.getUserMedia({
                video: spec.deviceId === 'default'
                  ? { width: 1280, height: 720 }
                  : { deviceId: { exact: spec.deviceId }, width: 1280, height: 720 },
                audio: false,
              })
              break
            case 'microphone':
              stream = await navigator.mediaDevices.getUserMedia({
                video: false,
                audio: spec.deviceId && spec.deviceId !== 'default'
                  ? { deviceId: { exact: spec.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false }
                  : { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
              })
              break
            case 'color':     stream = createColorStream(spec.color); break
            case 'pattern':   stream = createTestPatternStream(); break
            case 'clock':     stream = createClockStream(); break
            case 'countdown': stream = createCountdownStream(Date.now() + Math.max(0, spec.minutes) * 60000, spec.label); break
            case 'text':      stream = createTextStream(spec.text); break
            case 'network':   break // reconnected below, via addNetworkSource
            case 'browser':   break // reopened below, via addBrowserSource
            case 'file':      break // reopened below, from the file on disk
            case 'presentation': break // reopened below, from the file on disk
          }
        } catch {
          // The device is gone: unplugged, claimed by another application, or
          // renamed by the OS. Keep the source so scenes still resolve.
          missing = true
        }

        if (spec.kind === 'network') {
          get().addNetworkSource({ protocol: spec.protocol, url: spec.url, label: spec.label })
          continue
        }

        if (spec.kind === 'browser') {
          // A page needs a fresh offscreen window, but it must come back under
          // its original id — scenes pin sources by id, and handing this one a
          // new one would quietly break every scene that framed it.
          const res = await window.glorycast?.browserSource?.create?.(
            id, spec.url, spec.width, spec.height, spec.player)
          if (res?.ok) {
            _pages.add(id)
            try {
              _streams.set(id, await capturePage(id, spec.width, spec.height, spec.fps))
            } catch (err) {
              console.warn('[MediaEngine] page capture:', err)
              missing = true
            }
          } else {
            // The address no longer loads, or this build cannot render pages.
            // Kept in the deck, marked, so the scenes that use it survive.
            missing = true
          }
        }

        if (spec.kind === 'file') {
          const url = await window.glorycast?.media?.open?.(spec.path)
          if (item.fit) _fits.set(id, item.fit)
          if (url) stream = spec.media === 'image' ? createImageStream(url, id) : openClip(id, url, item.clip)
          missing = !stream
        }

        if (spec.kind === 'presentation') {
          // A deck is a canvas, and a canvas does not survive a restart - so
          // without this the card came back and the slide did not, leaving a
          // source that looks fine in the rack and goes to air black. The
          // file is opened again under the original id, because scenes pin
          // sources by id, and the slide the operator left it on is restored
          // rather than dropping them back to the first.
          try {
            const conv = await window.glorycast!.presentation!.convert(spec.path)
            if (!conv.ok || !conv.pdf) throw new Error(conv.error ?? 'not convertible')
            const bytes = await window.glorycast!.presentation!.read(conv.pdf)
            const deck = await openDeck(id, bytes, spec.label)
            await deck.show(spec.page ?? 1)
            _fits.set(id, 'contain')
            _streams.set(id, deck.canvas.captureStream(30))
          } catch {
            // Moved, renamed, deleted, or on a drive that is not mounted yet.
            // Kept and marked, so the scenes built around it still resolve.
            missing = true
          }
        }

        if (stream) {
          _streams.set(id, stream)
          // A restored camera can be unplugged just as easily as a fresh one.
          if (spec.kind === 'camera' || spec.kind === 'microphone') watchDevice(id, stream)
        }
        if (item.fit) _fits.set(id, item.fit)

        set(st => ({ sources: [...st.sources, {
          id,
          label: item.label,
          type: item.type,
          deviceId: item.deviceId,
          active: !missing,
          hasVideo: spec.kind !== 'microphone' && !(spec.kind === 'file' && spec.media === 'audio'),
          ...(item.type === 'media' ? { playing: false, loop: true, volume: 1, muted: true, ...item.clip } : {}),
          hasAudio: spec.kind === 'microphone' || item.type === 'media' || (spec.kind === 'browser' && !missing),
          fit: item.fit,
          transform: item.transform,
          chroma: item.chroma,
          background: item.background,
          removeBackground: item.removeBackground,
          spec,
          missing,
          ...(missing ? { error: spec.kind === 'file' || spec.kind === 'presentation'
            ? 'The file has been moved or deleted. Put it back and restart, or remove this source.'
            : 'Not found on this machine — reconnect the device, or remove this source.' } : {}),
        }] }))
      }
    },

    /**
     * Try to bring back sources whose device has returned.
     *
     * Called when the OS reports the device list changed. Only sources
     * already marked missing are touched, and only ones whose device id is
     * in the new list — asking getUserMedia for a device that is still
     * absent throws, and doing that on every devicechange would spam the
     * log and, on some drivers, make the camera light flicker.
     */
    reacquireMissing: async () => {
      const missing = get().sources.filter(x => x.missing && x.spec &&
        (x.spec.kind === 'camera' || x.spec.kind === 'microphone'))
      if (missing.length === 0) return

      let present: Set<string>
      try {
        present = new Set((await navigator.mediaDevices.enumerateDevices()).map(d => d.deviceId))
      } catch {
        return
      }

      for (const src of missing) {
        const spec = src.spec!
        if (spec.kind !== 'camera' && spec.kind !== 'microphone') continue
        if (spec.deviceId !== 'default' && !present.has(spec.deviceId)) continue

        try {
          const stream = spec.kind === 'camera'
            ? await navigator.mediaDevices.getUserMedia({
                video: spec.deviceId === 'default'
                  ? { width: 1280, height: 720 }
                  : { deviceId: { exact: spec.deviceId }, width: 1280, height: 720 },
                audio: false,
              })
            : await navigator.mediaDevices.getUserMedia({
                video: false,
                audio: spec.deviceId && spec.deviceId !== 'default'
                  ? { deviceId: { exact: spec.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false }
                  : { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
              })

          _streams.set(src.id, stream)
          watchDevice(src.id, stream)
          // The id is unchanged, so every scene, overlay and PiP that named
          // this source is live again without the operator touching anything.
          set(st => ({
            sources: st.sources.map(x => x.id === src.id
              ? { ...x, active: true, missing: false, error: undefined }
              : x),
          }))
        } catch {
          // Listed but not yet usable — another application may still hold
          // it. Left marked; the next devicechange will try again.
        }
      }
    },

    // ── Appearance ──────────────────────────────────────────────────────────
    setAppearance: (patch) => {
      const next = { ...get().appearance, ...patch }
      applyAppearance(next)
      set({ appearance: next })
    },
  }
})

// Reachable from the console in a development build only, matching what
// the compositor and the audio mixer already do. Driving the engine without
// going through an OS file dialog is the only way to test a source end to
// end from a script.
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__gcEngine = useMediaEngine
}
