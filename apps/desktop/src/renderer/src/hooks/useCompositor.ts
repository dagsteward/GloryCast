import { useEffect, useRef } from 'react'
import { getWatermark, onLimitsChange } from '../lib/limits'
import {
  Compositor,
  TextRenderer,
  GraphicsRenderer,
  createLayer,
  createScene,
  type Scene,
  type TransitionKind,
  type FitMode,
  type Layer,
  type ChromaKey,
} from '@glorycast/media-engine'
import { useMediaEngine, getStream, NO_TRANSFORM, type SourceTransform } from './useMediaEngine'
import { useFormatStore } from '../stores/formatStore'
import { useEngineStore } from '../stores/engineStore'
import { usePipStore, rectFor, type PipRect } from '../stores/pipStore'
import { useOverlayStore, rectForLayout } from '../stores/overlayStore'
import { useLayoutStore, layoutDef } from '../stores/layoutStore'
import { useVerticalStore, VERTICAL_FEED, type VerticalFit } from '../stores/verticalStore'
import { backgroundId, type VirtualBackground } from '../lib/virtualBackground'
import { segmentedId, startRemoval, stopRemoval, isRemoving } from '../lib/backgroundRemover'
import { useGraphicsStore } from '../stores/graphicsStore'

// ─────────────────────────────────────────────────────────────────────────────
// useCompositor — binds the GPU compositor to the app's live sources.
//
// The compositor itself knows nothing about React or the media engine. This is
// the seam: it keeps a texture registered for every live MediaStream, mirrors
// the program/preview selection into scenes, and publishes render stats.
//
// Everything lives at module scope, like the MediaStream pool in
// useMediaEngine — a single GPU context must survive re-renders, route changes
// and StrictMode double-mounts. Creating one per component would exhaust
// Electron's WebGL context limit within a few navigations.
// ─────────────────────────────────────────────────────────────────────────────

let _compositor: Compositor | null = null
let _textRenderer: TextRenderer | null = null
let _graphics: GraphicsRenderer | null = null
/**
 * A second graphics canvas, drawn at the vertical feed's own shape.
 *
 * Graphics are a full-frame overlay, so one canvas cannot serve two
 * shapes: sampling a 16:9 graphics canvas into a 9:16 frame cover-crops it
 * and cuts two thirds of the width off, which put "Be right back" on air
 * as "e right bac". Drawing the same graphic twice, once per shape, is
 * also what lets each one be laid out for the frame it lands in.
 */
let _graphicsVert: GraphicsRenderer | null = null

/** Hidden <video> elements that turn MediaStreams into sampleable textures. */
const _videos = new Map<string, HTMLVideoElement>()

/** Source id under which the scripture/lyric overlay is registered. */
const GRAPHIC_SOURCE_ID = '__graphic'

/**
 * Broadcast graphics — lower thirds, ticker, countdown, notices — on their own
 * layer above scripture. Separate from the scripture overlay on purpose: a
 * name strap and a verse are different decisions made by different people,
 * and either must be able to come and go without disturbing the other.
 */
const GRAPHICS_SOURCE_ID = '__graphics'
const GRAPHICS_VERT_ID = '__graphics_v'

/** The animated graphics layer, for pages that drive it directly. */
// Re-apply whenever the entitlement changes: a licence activated while
// the app is open must clear the mark without a restart, and a trial that
// lapses mid-session must gain it.
onLimitsChange(() => { _compositor?.setWatermark(getWatermark()) })

/** The rate the compositor is built at, below. */
const COMPOSITOR_FPS = 60

/** Keep the status bar's resolution honest, now and on every change. */
function publishOutputFormat(): void {
  const f = useFormatStore.getState().format
  useEngineStore.getState().setOutputFormat(`${f.height}p${COMPOSITOR_FPS}`)
}
useFormatStore.subscribe(() => {
  if (useEngineStore.getState().outputFormat) publishOutputFormat()
})

export function getGraphicsRenderer(): GraphicsRenderer | null {
  getCompositor()
  return _graphics
}

/**
 * Every graphics canvas in play. Showing or hiding a graphic has to reach
 * all of them, or a feed keeps whatever it had last.
 */
export function getGraphicsRenderers(): GraphicsRenderer[] {
  getCompositor()
  return [_graphics, _graphicsVert].filter(Boolean) as GraphicsRenderer[]
}

/** The vertical feed's graphics canvas, for placing it independently. */
export function getVerticalGraphics(): GraphicsRenderer | null {
  return _graphicsVert
}

/** Give the vertical feed a graphics canvas of its own shape. */
export function ensureVerticalGraphics(width: number, height: number): void {
  const c = getCompositor()
  // Nullable before the compositor starts. This was dereferenced unguarded,
  // so calling it early threw instead of simply doing nothing yet.
  if (!c) return
  if (!_graphicsVert) {
    _graphicsVert = new GraphicsRenderer(width, height)
  } else if (_graphicsVert.canvas.width !== width || _graphicsVert.canvas.height !== height) {
    _graphicsVert.canvas.width = width
    _graphicsVert.canvas.height = height
  }
  c.registerSource(GRAPHICS_VERT_ID, _graphicsVert.canvas)
  // Also when the feed is following programme: it draws programme's scene,
  // transitions and all, but must not draw programme's graphics canvas.
  c.setOutputSubstitute(VERTICAL_FEED, GRAPHICS_SOURCE_ID, GRAPHICS_VERT_ID)
  // Resizing clears the canvas, and a feed switched on mid-show starts
  // blank, so replay whatever is already up rather than waiting for the
  // next graphic.
  const live = _graphics?.current
  if (live) _graphicsVert.show(live)
}

export function disposeVerticalGraphics(): void {
  _compositor?.setOutputSubstitute(VERTICAL_FEED, GRAPHICS_SOURCE_ID, null)
  if (!_graphicsVert) return
  _graphicsVert.dispose()
  _graphicsVert = null
  _compositor?.unregisterSource(GRAPHICS_VERT_ID)
}

export interface ProgramGraphic {
  ref: string
  text: string
  translation?: string
}

/** The live compositor, created on first use. Null if WebGL2 is unavailable. */
export function getCompositor(): Compositor | null {
  if (_compositor) return _compositor
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  try {
    // The producer's chosen output shape, not a fixed 16:9 — a vertical
    // programme has to be rendered vertical, not cropped from a wide one.
    const { width, height } = useFormatStore.getState().format
    _compositor = new Compositor(undefined, { width, height, fps: COMPOSITOR_FPS })

    // A handle for driving the compositor from devtools while building and
    // diagnosing the feeds. Development only: never exposed in a shipped app.
    if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__gcCompositor = _compositor

    _textRenderer = new TextRenderer(width, height)
    _compositor.registerSource(GRAPHIC_SOURCE_ID, _textRenderer.canvas)

    _graphics = new GraphicsRenderer(width, height)
    _compositor.registerSource(GRAPHICS_SOURCE_ID, _graphics.canvas)

    _compositor.on('stats', (stats) => {
      useEngineStore.getState().setStats({
        fps: stats.fps,
        frameTimeMs: stats.frameTimeMs,
        droppedFrames: stats.droppedFrames,
      })
    })
    _compositor.on('error', (err) => {
      console.error('[Compositor]', err)
      useEngineStore.getState().reset()
    })

    _compositor.start()
    // Report the format actually in use. This read '1080p60' literally,
    // so the status bar said 1080p whatever the operator had chosen - and
    // on the free edition, which caps output at 720p, it would have been
    // telling them they were streaming something they were not.
    publishOutputFormat()
    // Apply at creation as well as on change: the entitlement usually
    // arrives before the compositor exists, so a free user who never
    // changes anything would otherwise get an unmarked output.
    _compositor.setWatermark(getWatermark())
  } catch (err) {
    // No WebGL2 — the app must still run, just without composited output.
    console.error('[Compositor] unavailable:', err)
    _compositor = null
  }
  return _compositor
}

/**
 * Ensure a hidden video element exists for `id` and is playing its stream.
 * Returns null when the source has no stream yet.
 */
function ensureVideo(id: string): HTMLVideoElement | null {
  const stream = getStream(id)
  if (!stream) return null

  let video = _videos.get(id)
  if (!video) {
    video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.autoplay = true
    _videos.set(id, video)
  }
  if (video.srcObject !== stream) {
    video.srcObject = stream
    // Autoplay can be refused; the compositor simply skips a texture that has
    // never produced a frame, so a rejected play is not fatal.
    void video.play().catch(() => {})
  }
  return video
}

function releaseVideo(id: string): void {
  const video = _videos.get(id)
  if (!video) return
  video.srcObject = null
  _videos.delete(id)
}

/** Build the layer stack for a source, optionally with the graphic on top. */
interface PipSpec { sourceId: string; rect: PipRect; radius: number }

/**
 * One live overlay channel, already resolved to a rectangle.
 *
 * Carried as an ordered list so the compositor never has to know what the
 * numbers mean: position in the array IS the stacking order, 1 first and
 * therefore furthest back.
 */
interface OverlaySpec { sourceId: string; rect: PipRect; radius: number }

/**
 * The layers for one source: the picture, plus a blurred backdrop when it
 * is asked for, placed and sized by the source's own transform.
 *
 * Shared by every feed, because the problem is symmetrical — a 9:16 clip
 * on a wide programme loses its top and bottom exactly as a wide camera
 * loses its sides on a vertical feed, and the same three answers apply.
 */
function baseLayers(
  id: string, sourceId: string, fit: FitMode | 'blur', transform?: SourceTransform,
  chroma?: ChromaKey, background?: VirtualBackground, removed?: boolean,
): Layer[] {
  // The cut-out is a texture of its own, so switching the effect off is a
  // change of which one this layer samples rather than a teardown of the
  // camera behind it.
  const pictureId = removed ? segmentedId(sourceId) : sourceId
  const t = transform ?? NO_TRANSFORM
  const moved = t.scale !== 1 || t.x !== 0 || t.y !== 0
  // Scaling happens about the centre, so a source grows and shrinks where
  // the operator is looking rather than crawling out of the top-left.
  const rect = moved
    ? { x: (1 - t.scale) / 2 + t.x, y: (1 - t.scale) / 2 + t.y, width: t.scale, height: t.scale }
    : undefined

  const out: Layer[] = []

  // A virtual background goes underneath everything, and only where the
  // key is actually removing something. Drawing it behind an unkeyed shot
  // would cost a layer to render a picture the camera completely covers.
  // Either route ends with a subject on transparency, so a virtual
  // background belongs behind both.
  const keyed = Boolean(chroma?.enabled) || Boolean(removed)
  if (keyed && background && background.kind !== 'none' && background.kind !== 'blur') {
    out.push(createLayer(`${id}-vbg`, backgroundId(sourceId), { fit: 'cover' }))
  }

  // 'blur' as a background means a blurred copy of the shot itself, which
  // is the same layer the blur fit already builds — so a keyed presenter
  // asking for it gets one even when the fit is something else.
  if (fit === 'blur' || (keyed && background?.kind === 'blur')) {
    // Deliberately NOT given the transform. The backdrop's whole job is to
    // fill the frame, so shrinking it with the picture would reintroduce
    // the black edges it exists to remove, and moving it would drag the
    // fill away from the side that needs it most.
    out.push(createLayer(`${id}-bg`, sourceId, {
      fit: 'cover',
      // Blurred harder and pushed further down than a backdrop behind a
      // face would need. A wide graphic in a tall frame fills only a third
      // of the height, so most of what a phone shows is backdrop, and at
      // the old settings a slide's own background sat almost as bright as
      // the slide — the eye had nothing to land on and the text read as
      // part of a busy field. Dropped well back, the picture reads as the
      // subject and the rest as surround.
      blur: 0.05,
      color: { brightness: -0.34, contrast: 0.86, saturation: 0.55 },
    }))
  }
  out.push(createLayer(id, pictureId, {
    ...(rect ? { rect } : {}),
    fit: fit === 'blur' ? 'contain' : fit,
  }))
  // Only the picture is keyed. A blur-fill backdrop is a copy of the same
  // shot: keying it too would punch the same hole through both and leave
  // nothing but the blurred edge.
  if (chroma?.enabled && out.length) out[out.length - 1].chroma = chroma
  return out
}

/** A source's keying, looked up wherever that source is drawn. */
export interface SourceKey {
  chroma?: ChromaKey
  background?: VirtualBackground
  removed?: boolean
}

/**
 * Layers for a source drawn inside a box: the PiP, and every overlay channel.
 *
 * These used to be a single flat layer that ignored the source's keying, so a
 * camera on a green screen keyed correctly on programme and then showed the
 * green the moment the same camera was put in the inset or on an overlay
 * channel. The key belongs to the source, not to the place it is drawn.
 */
function insetLayers(
  id: string, sourceId: string, rect: PipRect, radius: number, key?: SourceKey,
): Layer[] {
  const keyed = Boolean(key?.chroma?.enabled) || Boolean(key?.removed)
  const out: Layer[] = []

  // A backdrop goes behind the subject and inside the same box, so it fills
  // the inset rather than the whole frame. Blur is excluded: a blurred copy of
  // the shot behind a cut-out of itself, at inset size, reads as mush.
  if (keyed && key?.background && key.background.kind !== 'none' && key.background.kind !== 'blur') {
    out.push(createLayer(`${id}-vbg`, backgroundId(sourceId), {
      rect, fit: 'cover', cornerRadius: radius,
    }))
  }

  out.push(createLayer(id, key?.removed ? segmentedId(sourceId) : sourceId, {
    rect, fit: 'cover', cornerRadius: radius,
  }))
  if (key?.chroma?.enabled) out[out.length - 1].chroma = key.chroma
  return out
}

function buildScene(
  id: string, name: string, sourceId: string | null, withGraphic: boolean,
  fit: FitMode | 'blur' = 'cover', withGraphics = false, pip?: PipSpec | null,
  transform?: SourceTransform, overlays: OverlaySpec[] = [], chroma?: ChromaKey,
  background?: VirtualBackground, removed?: boolean,
  keyOf?: (sourceId: string) => SourceKey | undefined,
  multi?: { slots: (string | null)[]; rects: { x: number; y: number; width: number; height: number }[]; radius: number } | null,
): Scene {
  const layers = []
  // Fit is carried per source rather than fixed at 'cover'. Cover crops
  // anything that is not 16:9, which silently cut the top and bottom off a
  // portrait clip with no way to see the whole frame. The compositor has
  // always supported contain/stretch; nothing passed the value through.
  // A layout replaces the single shot with a set of boxes. Each box goes
  // through insetLayers, so a source that is keyed stays keyed inside its
  // box: a presenter cut out of a green screen sits in their slot over the
  // backdrop rather than bringing the green with them.
  if (multi && multi.slots.some(Boolean)) {
    multi.slots.forEach((sid, n) => {
      if (!sid) return
      const r = multi.rects[n]
      if (r) layers.push(...insetLayers(`${id}-slot${n}`, sid, r, multi.radius, keyOf?.(sid)))
    })
  } else if (sourceId) layers.push(...baseLayers(`${id}-base`, sourceId, fit, transform, chroma, background, removed))
  // The scripture overlay is authored at frame size, so it must never be
  // refitted — stretching or cropping it would distort the type.
  // PiP sits above the base shot and below every graphic: a name strap or a
  // verse should read over the inset, not be hidden behind it. Cover, so the
  // inset is filled rather than letterboxed inside its own little box.
  if (pip && pip.sourceId !== sourceId) {
    layers.push(...insetLayers(`${id}-pip`, pip.sourceId, pip.rect, pip.radius, keyOf?.(pip.sourceId)))
  }
  // The overlay bus sits above the inset and below every graphic, in channel
  // order: 1 is laid down first and so ends up furthest back, 4 on top. A
  // name strap still has to read over all of them, which is why graphics
  // come after.
  overlays.forEach((o, i) => {
    layers.push(...insetLayers(`${id}-ov${i + 1}`, o.sourceId, o.rect, o.radius, keyOf?.(o.sourceId)))
  })
  if (withGraphic) layers.push(createLayer(`${id}-gfx`, GRAPHIC_SOURCE_ID))
  // Broadcast graphics sit above scripture: a name strap or ticker should
  // read over a verse, not under it. Also never refitted — authored at frame
  // size, so any fit would distort it.
  if (withGraphics) layers.push(createLayer(`${id}-gfx2`, GRAPHICS_SOURCE_ID))
  return createScene(id, name, layers)
}

/**
 * The vertical feed's own scene.
 *
 * 'fit' and 'blur' both keep the whole frame — nothing cropped — and differ
 * only in what fills the space either side. 'blur' puts a zoomed, blurred,
 * dimmed copy of the same picture behind it, so the screen is filled
 * without inventing or discarding anything; it is what the vertical
 * platforms do themselves. 'fill' crops, and is right only when the source
 * is already close to 9:16.
 */
export function buildVerticalScene(
  sourceId: string, label: string, fit: VerticalFit, withGraphics: boolean,
  transform?: SourceTransform, chroma?: ChromaKey,
  background?: VirtualBackground, removed?: boolean,
  overlays: OverlaySpec[] = [],
  keyOf?: (sourceId: string) => SourceKey | undefined,
): Scene {
  const layers: Layer[] = []

  // The same keying and the same background as programme. Without these the
  // vertical feed showed the raw source: a presenter who is standing in
  // front of a virtual background on the wide output is still standing in
  // front of a green screen on the phone one, and a graphic whose
  // background was keyed out comes back. Two outputs of one shot have to be
  // the same shot.
  layers.push(...baseLayers(
    'vert-base', sourceId, fit === 'fill' ? 'cover' : fit === 'fit' ? 'contain' : 'blur', transform,
    chroma, background, removed,
  ))

  // The overlay bus reaches the vertical feed too. It did not, so a lower
  // third, a logo or a sponsor card appeared on the wide stream and simply
  // was not there on the phone one - the two outputs disagreed about what
  // was on air. Rects are fractions of the frame, so a bottom-right card
  // stays bottom-right and a lower band stays a lower band when the frame
  // turns on its side; the inset is narrower, which is what a 9:16 frame
  // means, not a mistake.
  overlays.forEach((o, i) => {
    layers.push(...insetLayers(`vert-ov${i + 1}`, o.sourceId, o.rect, o.radius, keyOf?.(o.sourceId)))
  })

  // Graphics are authored at frame size, so they are never refitted.
  if (withGraphics) layers.push(createLayer('vert-gfx', GRAPHICS_VERT_ID))
  return createScene('vertical', label, layers)
}

/** Source fit → compositor fit. 'fill' is the engine's 'stretch'. */
function toFitMode(fit?: string): FitMode | 'blur' {
  if (fit === 'blur') return 'blur'
  return fit === 'contain' ? 'contain' : fit === 'fill' ? 'stretch' : 'cover'
}

export interface CompositorController {
  /** Perform a transition from program to preview. */
  take: (kind: TransitionKind, durationMs: number) => void
  /** Instant switch. */
  cut: () => void
  /** True while a transition is animating — TAKE should be disabled. */
  isTransitioning: () => boolean

  /** Start a transition the operator drives by hand. False if none can start. */
  beginManual: (kind: TransitionKind, durationMs: number) => boolean
  /** Move a hand-driven transition, 0..1. */
  setProgress: (p: number) => void
  /** The bar reached the far end: bring app state in step with the swap. */
  completeManual: () => void
  /** Released short of the end: abandon and stay on air. */
  cancelManual: () => void
}

/**
 * Mount the compositor for the Production page.
 *
 * Call once per page. Keeps textures, scenes and the scripture overlay in sync
 * with the media engine and the currently projected graphic.
 */
/**
 * Re-shape the whole render chain. The compositor's scenes are normalised so
 * nothing moves, but the two overlay canvases are pixel buffers and have to
 * be rebuilt, or a vertical programme would composite a wide graphic layer
 * stretched across it.
 */
export function applyOutputFormat(width: number, height: number): void {
  const c = getCompositor()
  if (!c) return
  c.resize(width, height)

  if (_textRenderer) {
    _textRenderer.canvas.width = width
    _textRenderer.canvas.height = height
    // Re-register: the texture is bound to the old canvas backing store.
    c.registerSource(GRAPHIC_SOURCE_ID, _textRenderer.canvas)
  }
  if (_graphics) {
    _graphics.canvas.width = width
    _graphics.canvas.height = height
    c.registerSource(GRAPHICS_SOURCE_ID, _graphics.canvas)
    // Resizing a canvas clears it, so anything on air has to be redrawn —
    // otherwise a graphic would vanish the moment the format changed.
    const live = _graphics.current
    if (live) _graphics.show(live)
  }
}

export function useCompositor(liveGraphic: ProgramGraphic | null): CompositorController {
  // Follow the producer's format for as long as the switcher is mounted.
  const format = useFormatStore(s => s.format)
  useEffect(() => {
    applyOutputFormat(format.width, format.height)
  }, [format.width, format.height])

  const sources   = useMediaEngine(s => s.sources)
  const programId = useMediaEngine(s => s.programId)
  const previewId = useMediaEngine(s => s.previewId)
  const liveGraphics = useGraphicsStore(s => s.live)
  const vertSource = useVerticalStore(s => s.sourceId)
  const vertFit    = useVerticalStore(s => s.fit)
  const pipSource = usePipStore(s => s.sourceId)
  const pipCorner = usePipStore(s => s.corner)
  const pipSize   = usePipStore(s => s.size)
  const pipRadius = usePipStore(s => s.radius)
  const overlayChannels = useOverlayStore(s => s.channels)
  const layoutId = useLayoutStore(s => s.layout)
  const layoutSlots = useLayoutStore(s => s.slots)
  const layoutRadius = useLayoutStore(s => s.radius)

  const graphicRef = useRef(liveGraphic)
  graphicRef.current = liveGraphic

  // ── Keep a texture registered for every source that has a live stream ─────
  useEffect(() => {
    const compositor = getCompositor()
    if (!compositor) return

    const liveIds = new Set<string>()

    for (const source of sources) {
      // Audio-only sources have no frame to texture. Registering one would
      // create a video element that never yields a frame, and switching to it
      // would put black on air.
      if (source.hasVideo === false) continue

      const video = ensureVideo(source.id)
      if (video) {
        liveIds.add(source.id)
        compositor.registerSource(source.id, video)
      }
    }

    // Segmentation follows the flag, and only for sources that have one. It
    // is started here rather than from the control that sets the flag
    // because this is where a source's video element lives, and because a
    // reload has to bring a cut-out back without anyone pressing anything.
    for (const source of sources) {
      const want = Boolean(source.removeBackground) && source.hasVideo !== false
      const have = isRemoving(source.id)
      if (want && !have) {
        const video = _videos.get(source.id)
        if (video) void startRemoval(source.id, video)
      } else if (!want && have) {
        stopRemoval(source.id)
      }
    }

    // Drop textures for sources that have gone away, so the GPU isn't holding
    // frames from a camera that was unplugged mid-service.
    for (const id of [..._videos.keys()]) {
      if (!liveIds.has(id)) {
        compositor.unregisterSource(id)
        releaseVideo(id)
      }
    }
  }, [sources])

  // ── Render the scripture overlay into its texture ────────────────────────
  useEffect(() => {
    if (!_textRenderer) return

    if (!liveGraphic) {
      _textRenderer.clear()
      return
    }

    _textRenderer.render(
      {
        body: liveGraphic.text,
        attribution: liveGraphic.ref,
        badge: liveGraphic.translation,
      },
      { position: 'lower-third' },
    )
  }, [liveGraphic])

  // ── Mirror program/preview selection into scenes ─────────────────────────
  useEffect(() => {
    const compositor = getCompositor()
    if (!compositor) return

    // Including the layer only while something is on it keeps an empty
    // transparent canvas out of every composite.
    const graphicsOn = liveGraphics !== null

    const programLabel = sources.find(s => s.id === programId)?.label ?? 'Program'
    const previewLabel = sources.find(s => s.id === previewId)?.label ?? 'Preview'

    // A transition in flight owns the program scene; replacing it mid-flight
    // would tear the animation.
    const programSrc = sources.find(s => s.id === programId)
    const previewSrc = sources.find(s => s.id === previewId)
    const programFit = toFitMode(programSrc?.fit)
    const previewFit = toFitMode(previewSrc?.fit)

    // The inset follows the output's shape, so a square box is not stamped
    // onto a vertical frame.
    const pip: PipSpec | null = pipSource
      ? { sourceId: pipSource, rect: rectFor(pipCorner, pipSize), radius: pipRadius }
      : null

    // Channel order is stacking order, so the array is walked as-is. A
    // channel showing the same source as the programme is dropped: it would
    // paint a copy of the shot over itself and look like a stuck frame.
    // Which shot an overlay is being drawn over decides what to drop, so the
    // list is built per scene rather than once against programme. The old
    // single list excluded whatever was on programme and was then handed to
    // preview as well, which got it wrong twice: an overlay of the programme
    // source vanished from preview, where the operator needs to see it before
    // taking it, and an overlay of the PREVIEW source was drawn over preview,
    // painting a copy of that shot over itself.
    const overlaysOver = (hostId: string | null): OverlaySpec[] => overlayChannels
      .filter(c => c.visible && c.sourceId && c.sourceId !== hostId)
      .map(c => ({
        sourceId: c.sourceId as string,
        rect: rectForLayout(c.layout, c.size),
        // A full-frame overlay has no corners to round, and rounding one
        // would show the shot beneath through the notches.
        radius: c.layout === 'full' ? 0 : c.radius,
      }))

    // A layout is programme's own arrangement, so preview keeps showing the
    // single shot the operator is lining up. Taking is still a cut from one
    // to the other; the layout is what programme looks like once it lands.
    const multi = layoutId === 'solo' ? null : {
      slots: layoutSlots,
      rects: layoutDef(layoutId).slots,
      // Clamped here as well as in the store: a value persisted before the
      // units were right is still in people's settings, and 10 reads as 0.5
      // once clamped, which is a stadium rather than a rounded box.
      radius: Math.max(0, Math.min(0.5, layoutRadius)) > 0.2 ? 0.02 : layoutRadius,
    }

    // Where an inset finds the key belonging to the source it is drawing.
    const keyFor = (sid: string) => {
      const src = sources.find(x => x.id === sid)
      if (!src) return undefined
      return { chroma: src.chroma, background: src.background, removed: src.removeBackground }
    }

    if (!compositor.isTransitioning) {
      compositor.setProgramScene(
        buildScene('program', programLabel, programId, Boolean(liveGraphic), programFit, graphicsOn, pip,
          programSrc?.transform, overlaysOver(programId), programSrc?.chroma, programSrc?.background, programSrc?.removeBackground, keyFor, multi),
      )
    }
    // On preview too: the operator has to see the inset before taking it.
    compositor.setPreviewScene(
      buildScene('preview', previewLabel, previewId, false, previewFit, graphicsOn, pip,
                 previewSrc?.transform, overlaysOver(previewId), previewSrc?.chroma, previewSrc?.background, previewSrc?.removeBackground, keyFor),
    )

    // A vertical feed on its own camera stops being a crop of programme and
    // becomes a second shot. With none chosen it follows programme — but it
    // still has to be composed for a 9:16 frame, which is what this used to
    // skip: handing the output a null scene let it render the programme's
    // own scene instead, and that scene's layers are laid out for a wide
    // frame. Every vertical fit then did nothing, because none of them was
    // ever consulted; the picture was simply cropped to the middle sliver.
    //
    // A centred face survives that and the bug stayed hidden. A full-width
    // graphic does not: a 1280x700 NDI slide lost both ends of every line,
    // which is what finally made it visible.
    const vertFrom = vertSource ?? programId
    const vertSrc = sources.find(s => s.id === vertFrom)
    const vertLabel = vertSrc?.label ?? 'Vertical'
    compositor.setOutputScene(
      VERTICAL_FEED,
      vertFrom
        ? buildVerticalScene(
            vertFrom, vertLabel, vertFit, graphicsOn, undefined,
            vertSrc?.chroma, vertSrc?.background, vertSrc?.removeBackground,
            overlaysOver(vertFrom), keyFor,
          )
        : null,
    )
  }, [programId, previewId, sources, liveGraphic, liveGraphics,
      pipSource, pipCorner, pipSize, pipRadius, vertSource, vertFit,
      overlayChannels, layoutId, layoutSlots, layoutRadius])

  return {
    take: (kind, durationMs) => {
      const compositor = getCompositor()
      if (!compositor) return

      compositor.take({ kind, durationMs })
      // Keep the media engine's notion of program in step with the GPU, so the
      // rest of the UI (labels, source badges) follows the transition.
      const engine = useMediaEngine.getState()
      if (engine.previewId) engine.cutToProgram()
    },

    cut: () => {
      const compositor = getCompositor()
      compositor?.cut()
      const engine = useMediaEngine.getState()
      if (engine.previewId) engine.cutToProgram()
    },

    isTransitioning: () => getCompositor()?.isTransitioning ?? false,

    // ── Hand-driven transition, for the T-bar ────────────────────────────
    beginManual: (kind: TransitionKind, durationMs: number) =>
      getCompositor()?.beginManualTransition({ kind, durationMs }) ?? false,

    setProgress: (p: number) => getCompositor()?.setTransitionProgress(p),

    completeManual: () => {
      // The compositor swaps its own scenes at progress 1; this brings the
      // media engine's idea of program along, so labels and source badges
      // do not keep pointing at the shot that just left air.
      const engine = useMediaEngine.getState()
      if (engine.previewId) engine.cutToProgram()
    },

    cancelManual: () => getCompositor()?.cancelTransition(),
  }
}

/** Mount the compositor's program canvas into `container`. */
export function useProgramCanvas(container: React.RefObject<HTMLDivElement>): void {
  useEffect(() => {
    const compositor = getCompositor()
    const host = container.current
    if (!compositor || !host) return

    // The primary feed's own surface, not the GL canvas — that is scratch
    // shared by every feed, so it holds whichever was drawn last.
    const canvas = compositor.programCanvas
    canvas.style.width = '100%'
    canvas.style.height = '100%'
    canvas.style.display = 'block'
    canvas.style.objectFit = 'contain'
    host.appendChild(canvas)

    return () => {
      // The canvas is a singleton; hand it back rather than destroying it.
      if (canvas.parentElement === host) host.removeChild(canvas)
    }
  }, [container])
}

/** Attach a 2D canvas that receives the composed preview scene. */
export function usePreviewCanvas(canvasRef: React.RefObject<HTMLCanvasElement>): void {
  useEffect(() => {
    const compositor = getCompositor()
    if (!compositor || !canvasRef.current) return

    compositor.attachPreviewCanvas(canvasRef.current)
    return () => { compositor.attachPreviewCanvas(null) }
  }, [canvasRef])
}
