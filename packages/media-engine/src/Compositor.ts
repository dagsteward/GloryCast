// ─────────────────────────────────────────────────────────────────────────────
// Compositor — the heart of GloryCast's program output.
//
// Owns a WebGL2 canvas that IS the program frame. Everything the audience sees
// is rendered here, which means:
//   • one canvas to captureStream() into the encoder,
//   • one place transitions happen,
//   • preview and program are guaranteed to look identical, because they run
//     through the same code path.
//
// Frame flow each tick:
//   1. upload every source texture referenced by the live scenes
//   2. render the program scene into target A
//   3. if a transition is running, render the incoming scene into target B
//      and blend A -> B by progress; otherwise copy A straight out
//   4. present to the canvas
// ─────────────────────────────────────────────────────────────────────────────

import {
  createProgram,
  createQuadVAO,
  Program,
  RenderTarget,
  SourceTexture,
} from './gl/GLContext.js'
import { BLEND_FRAG, COPY_FRAG, LAYER_FRAG, QUAD_VERT } from './gl/shaders.js'
import {
  DEFAULT_CONFIG,
  DEFAULT_TRANSITION,
  FULL_FRAME,
  type CompositorConfig,
  type CompositorStats,
  type FitMode,
  type Layer,
  type Rect,
  type Scene,
  type TextureSource,
  type TransitionSpec,
  type WipeDirection,
} from './types.js'

const MODE_INDEX: Record<TransitionSpec['kind'], number> = {
  cut: 0, fade: 0, dip: 1, wipe: 2, slide: 3,
}

const DIRECTION_INDEX: Record<WipeDirection, number> = {
  left: 0, right: 1, up: 2, down: 3,
}

/**
 * Preview readback budget. Small on purpose — see renderPreviewInto(). Held
 * as an area rather than fixed dimensions so a vertical project gets a
 * preview of the same cost and the right shape: a fixed 480x270 would
 * squash a 9:16 programme into a letterbox.
 */
const PREVIEW_PIXELS = 480 * 270
const PREVIEW_INTERVAL_MS = 1000 / 15

export interface CompositorEvents {
  /** A take/auto-transition finished and program now shows the new scene. */
  transitionEnd: (sceneId: string) => void
  /** Fired once per second with fresh render statistics. */
  stats: (stats: CompositorStats) => void
  /** Unrecoverable GL failure — the app should fall back to a static slate. */
  error: (error: Error) => void
}

export class Compositor {
  readonly canvas: HTMLCanvasElement
  readonly config: CompositorConfig

  private gl: WebGL2RenderingContext
  private vao: WebGLVertexArrayObject
  private layerProgram: Program
  private blendProgram: Program
  private copyProgram: Program

  /** Ping-pong targets: `from` holds the outgoing scene, `to` the incoming. */
  /**
   * Programme feeds, primary first. The GL canvas is scratch: each output is
   * presented into a viewport on it and copied to its own 2D surface, so the
   * shapes are independent of each other and of the GL drawing buffer.
   */
  private outputs = new Map<string, OutputInternal>()
  private previewTarget: RenderTarget

  private readonly sources = new Map<string, TextureSource>()
  private readonly textures = new Map<string, SourceTexture>()

  private programScene: Scene | null = null
  private previewScene: Scene | null = null

  /** Non-null only while a transition is animating. */
  private transition: {
    spec: TransitionSpec
    incoming: Scene
    startedAt: number
    /**
     * Set when the operator is driving the transition by hand on a T-bar.
     * The render loop then reads this instead of the clock, so the mix sits
     * exactly where the bar is — including held part-way, which is a real
     * shot on a switcher, not just a step on the way to one.
     */
     manual?: number
  } | null = null

  private rafHandle = 0
  private timerHandle: ReturnType<typeof setTimeout> | null = null
  private usingTimer = false
  private detachVisibility: (() => void) | null = null
  private running = false
  private lastFrameAt = 0
  private disposed = false

  // Statistics accumulators, flushed once a second.
  private framesThisSecond = 0
  private frameTimeAccum = 0
  private droppedFrames = 0
  private statsWindowStart = 0

  // Preview readback scratch, reused to avoid per-frame allocation.
  private previewWidth = 480
  private previewHeight = 270
  private previewPixels = new Uint8Array(480 * 270 * 4)
  private previewImage: ImageData | null = null
  private lastPreviewAt = 0

  private readonly listeners: {
    [K in keyof CompositorEvents]: Set<CompositorEvents[K]>
  } = { transitionEnd: new Set(), stats: new Set(), error: new Set() }

  constructor(canvas?: HTMLCanvasElement, config: Partial<CompositorConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config }
    this.canvas = canvas ?? document.createElement('canvas')
    this.canvas.width = this.config.width
    this.canvas.height = this.config.height

    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      // The encoder reads this canvas via captureStream, which samples after
      // compositing — without this the browser may clear before we're read.
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
      desynchronized: true,
    })
    if (!gl) {
      throw new Error(
        'WebGL2 is unavailable. GloryCast requires a GPU with WebGL2 support for program output.',
      )
    }
    this.gl = gl

    this.vao = createQuadVAO(gl)
    this.layerProgram = createProgram(gl, QUAD_VERT, LAYER_FRAG)
    this.blendProgram = createProgram(gl, QUAD_VERT, BLEND_FRAG)
    this.copyProgram = createProgram(gl, QUAD_VERT, COPY_FRAG)

    this.previewTarget = new RenderTarget(gl, this.previewWidth, this.previewHeight)
    this.sizePreview(this.config.width, this.config.height)

    // The primary feed is an output like any other; nothing downstream should
    // need to know which one came first.
    this.addOutput(PRIMARY_OUTPUT, this.config.width, this.config.height)

    // Layers are drawn premultiplied, so this is the correct blend function.
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  }

  // ─── Events ────────────────────────────────────────────────────────────────

  on<K extends keyof CompositorEvents>(event: K, handler: CompositorEvents[K]): () => void {
    this.listeners[event].add(handler as never)
    return () => { this.listeners[event].delete(handler as never) }
  }

  private emit<K extends keyof CompositorEvents>(
    event: K,
    ...args: Parameters<CompositorEvents[K]>
  ): void {
    for (const handler of this.listeners[event]) {
      try {
        ;(handler as (...a: unknown[]) => void)(...args)
      } catch (err) {
        // A throwing listener must never take down the render loop.
        console.error(`[Compositor] listener for "${event}" threw:`, err)
      }
    }
  }

  // ─── Sources ───────────────────────────────────────────────────────────────

  /**
   * Register a live source under `id`. Layers reference sources by this id, so
   * a source can be swapped underneath a scene (e.g. a camera reconnecting)
   * without touching the scene graph.
   */
  registerSource(id: string, source: TextureSource): void {
    this.sources.set(id, source)
    if (!this.textures.has(id)) {
      this.textures.set(id, new SourceTexture(this.gl))
    }
  }

  unregisterSource(id: string): void {
    this.sources.delete(id)
    this.textures.get(id)?.dispose()
    this.textures.delete(id)
  }

  hasSource(id: string): boolean {
    return this.sources.has(id)
  }

  // ─── Scenes ────────────────────────────────────────────────────────────────

  /** Replace the program scene immediately, with no transition. */
  setProgramScene(scene: Scene | null): void {
    this.programScene = scene
  }

  setPreviewScene(scene: Scene | null): void {
    this.previewScene = scene
  }

  getProgramScene(): Scene | null {
    return this.programScene
  }

  getPreviewScene(): Scene | null {
    return this.previewScene
  }

  /** True while a transition is animating — the UI disables TAKE during this. */
  get isTransitioning(): boolean {
    return this.transition !== null
  }

  /**
   * Promote the preview scene to program using `spec`. This is the TAKE button.
   * A take requested mid-transition is ignored rather than queued: in a live
   * service, a double-punched take should do nothing, not fire twice.
   */
  take(spec: Partial<TransitionSpec> = {}): void {
    if (!this.previewScene || this.transition) return

    const full: TransitionSpec = { ...DEFAULT_TRANSITION, ...spec }
    const incoming = this.previewScene

    if (full.kind === 'cut' || full.durationMs <= 0) {
      this.cut()
      return
    }

    this.transition = { spec: full, incoming, startedAt: performance.now() }
  }

  /**
   * Begin a transition the operator drives by hand, held at the bar's current
   * position. Unlike take(), nothing moves until setTransitionProgress is
   * called, so the mix can be parked mid-dissolve for as long as wanted.
   */
  beginManualTransition(spec: Partial<TransitionSpec> = {}): boolean {
    if (!this.previewScene || this.transition) return false
    const full: TransitionSpec = { ...DEFAULT_TRANSITION, ...spec }
    // A cut has no midpoint to sit in, so a T-bar on one is meaningless.
    if (full.kind === 'cut') { this.cut(); return false }
    this.transition = {
      spec: full, incoming: this.previewScene,
      startedAt: performance.now(), manual: 0,
    }
    return true
  }

  /**
   * Move a hand-driven transition. At 1 the scenes swap and the transition
   * ends, exactly as a timed one does; below that it simply holds.
   */
  setTransitionProgress(progress: number): void {
    if (!this.transition || this.transition.manual === undefined) return
    this.transition.manual = Math.min(1, Math.max(0, progress))
  }

  /**
   * Abandon a hand-driven transition and stay on the current program. For an
   * operator who starts a mix and changes their mind — the bar returns and
   * nothing reaches air.
   */
  cancelTransition(): void {
    if (this.transition?.manual !== undefined) this.transition = null
  }

  /** True while the operator, not the clock, owns the transition. */
  get isManualTransition(): boolean {
    return this.transition?.manual !== undefined
  }

  /** Hard cut: preview becomes program instantly, and they swap places. */
  cut(): void {
    if (!this.previewScene) return
    const outgoing = this.programScene
    this.programScene = this.previewScene
    this.previewScene = outgoing
    this.transition = null
    this.emit('transitionEnd', this.programScene.id)
  }

  // ─── Render loop ───────────────────────────────────────────────────────────

  start(): void {
    if (this.running || this.disposed) return
    this.running = true
    this.statsWindowStart = performance.now()
    this.lastFrameAt = 0

    // A live switcher must keep compositing when its window is minimised, sent
    // to another desktop, or covered — the congregation and the stream are
    // still watching. requestAnimationFrame is suspended entirely while the
    // document is hidden, so we swap to a timer-driven loop in that case and
    // swap back when the window returns. (Electron must ALSO be configured
    // with webPreferences.backgroundThrottling = false, or its timers get
    // clamped to 1Hz for the same reason.)
    const onVisibilityChange = () => {
      if (!this.running) return
      this.selectDriver()
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
      this.detachVisibility = () =>
        document.removeEventListener('visibilitychange', onVisibilityChange)
    }

    this.selectDriver()
  }

  /** Start (or restart) the loop on whichever clock suits the current state. */
  private selectDriver(): void {
    const shouldUseTimer = typeof document !== 'undefined' && document.hidden

    if (shouldUseTimer === this.usingTimer && (this.rafHandle || this.timerHandle)) return

    this.clearDriver()
    this.usingTimer = shouldUseTimer

    if (shouldUseTimer) {
      const interval = 1000 / this.config.fps
      const tick = () => {
        if (!this.running) return
        this.timerHandle = setTimeout(tick, interval)
        this.frame()
      }
      this.timerHandle = setTimeout(tick, interval)
    } else {
      const tick = () => {
        if (!this.running) return
        this.rafHandle = requestAnimationFrame(tick)
        this.frame()
      }
      this.rafHandle = requestAnimationFrame(tick)
    }
  }

  private clearDriver(): void {
    if (this.rafHandle) cancelAnimationFrame(this.rafHandle)
    if (this.timerHandle) clearTimeout(this.timerHandle)
    this.rafHandle = 0
    this.timerHandle = null
  }

  stop(): void {
    this.running = false
    this.clearDriver()
    this.detachVisibility?.()
    this.detachVisibility = null
  }

  private frame(): void {
    const now = performance.now()

    // Frame pacing: rAF runs at display rate, which may exceed the configured
    // output rate (120Hz+ monitors are common). Rendering faster than the
    // encoder consumes is wasted GPU, so we gate on the frame interval.
    const interval = 1000 / this.config.fps
    if (this.lastFrameAt && now - this.lastFrameAt < interval - 0.5) return
    if (this.lastFrameAt && now - this.lastFrameAt > interval * 2) {
      this.droppedFrames += Math.floor((now - this.lastFrameAt) / interval) - 1
    }
    this.lastFrameAt = now

    try {
      this.uploadSources()
      this.renderProgram(now)
      this.renderPreview(now)
      this.renderTaps(now)
    } catch (err) {
      this.stop()
      this.emit('error', err instanceof Error ? err : new Error(String(err)))
      return
    }

    this.framesThisSecond++
    this.frameTimeAccum += performance.now() - now

    if (now - this.statsWindowStart >= 1000) {
      const elapsed = (now - this.statsWindowStart) / 1000
      this.emit('stats', {
        fps: Math.round(this.framesThisSecond / elapsed),
        frameTimeMs: this.framesThisSecond
          ? +(this.frameTimeAccum / this.framesThisSecond).toFixed(2)
          : 0,
        droppedFrames: this.droppedFrames,
        activeSources: this.sources.size,
      })
      this.framesThisSecond = 0
      this.frameTimeAccum = 0
      this.droppedFrames = 0
      this.statsWindowStart = now
    }
  }

  /**
   * Upload one frame per source per tick. Sources are uploaded once even if
   * several layers (program + preview + a PiP) reference them.
   */
  private uploadSources(): void {
    // Only what something is actually going to draw.
    //
    // Every registered source used to be pulled onto the GPU on every frame,
    // whether or not any feed referenced it. An operator with six sources set
    // up and one on air was paying for all six, sixty times a second, for the
    // whole service.
    //
    // A source that appears in no scene contributes to no output, so skipping
    // it cannot change a single pixel. Where there is any doubt the source is
    // uploaded: a wasted upload costs a little GPU time, while a missing one
    // would put black on air.
    const wanted = this.sourcesInUse()

    for (const [id, source] of this.sources) {
      if (!wanted.has(id)) continue
      this.textures.get(id)?.update(source)
    }
  }

  /**
   * Every source id that some feed may draw this frame.
   *
   * Gathered from both programme and preview, every extra feed's own scene,
   * and both sides of a transition in flight — a mix reads the outgoing scene
   * as well as the incoming one, so dropping either would tear the shot it is
   * mixing away from.
   */
  private sourcesInUse(): Set<string> {
    const ids = new Set<string>()

    const addScene = (scene: Scene | null, out?: OutputInternal): void => {
      if (!scene) return
      for (const layer of scene.layers) {
        ids.add(layer.sourceId)
        // A feed may swap one source for another on its way out (the vertical
        // feed does this for graphics). Both ends have to survive: the scene
        // names the one, the output draws the other.
        const swapped = out?.substitute.get(layer.sourceId)
        if (swapped) ids.add(swapped)
      }
    }

    addScene(this.programScene)
    addScene(this.previewScene)
    addScene(this.transition?.incoming ?? null)
    for (const out of this.outputs.values()) addScene(out.scene, out)

    return ids
  }

  /**
   * Render every programme feed, then settle the transition once.
   *
   * Order matters: the transition must advance exactly once per frame, not
   * once per output, or a second feed would make every mix run at double
   * speed and the scene swap would fire before the slower feed had drawn its
   * last frame.
   */
  /** Text burned into every output, or null. Set by the licence. */
  private watermark: string | null = null

  /**
   * Burn a mark into every feed, or stop.
   *
   * Takes the text rather than a boolean so the wording lives with the
   * licence that decides it, and so this stays a drawing concern.
   */
  setWatermark(text: string | null): void {
    this.watermark = text && text.trim() ? text.trim() : null
  }

  private renderProgram(now: number): void {
    this.gl.bindVertexArray(this.vao)

    let progress = 1
    if (this.transition) {
      const { spec, startedAt, manual } = this.transition
      const raw = manual ?? (now - startedAt) / spec.durationMs
      progress = Math.min(1, Math.max(0, raw))
    }

    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.clearColor(0, 0, 0, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)

    for (const out of this.outputs.values()) this.renderOutput(out, progress)

    if (this.transition && progress >= 1) {
      // Swap: the scene that just arrived is program, and what was program
      // drops back to preview so the operator can cut back to it.
      const incoming = this.transition.incoming
      const outgoing = this.programScene
      this.programScene = incoming
      if (this.previewScene === incoming) this.previewScene = outgoing
      this.transition = null
      this.emit('transitionEnd', incoming.id)
    }
  }

  /** Compose one feed at its own shape and copy it to its own surface. */
  private renderOutput(out: OutputInternal, progress: number): void {
    // A feed on its own source stands apart from programme entirely: its
    // own scene, and none of programme's transition.
    if (out.scene) {
      this.drawScene(out.scene, out.from, out)
      this.present(out.from, out)
      this.finishOutput(out)
      return
    }

    this.drawScene(this.programScene, out.from, out)

    if (!this.transition) {
      this.present(out.from, out)
    } else {
      this.drawScene(this.transition.incoming, out.to, out)
      this.presentBlend(this.transition.spec, progress, out)
    }

    this.finishOutput(out)
  }

  /** Copy a composited feed off the shared scratch surface onto its canvas. */
  private finishOutput(out: OutputInternal): void {
    // Force this feed's draw to complete before it is copied off. Without
    // it every feed showed whichever one was composited last: the copy reads
    // the drawing buffer, and with a desynchronised context the GL commands
    // are still queued when drawImage samples it. Harmless with one feed,
    // which is why it only appeared when a second was added.
    this.gl.flush()

    // The GL viewport starts at the bottom-left of the drawing buffer, while
    // a 2D canvas is read top-down, so the live region sits at the bottom of
    // the scratch surface.
    out.ctx.drawImage(
      this.canvas,
      out.originX, this.canvas.height - out.height, out.width, out.height,
      0, 0, out.width, out.height,
    )

    // Last thing drawn, on the 2D context every feed is copied onto, so it
    // is on programme, on the vertical feed, on the recording and on the
    // stream alike - there is no output that bypasses this point.
    if (this.watermark) this.drawWatermark(out)
  }

  /**
   * The free edition's mark.
   *
   * Deliberately small and in a corner: it has to be unmistakably there on
   * anything published, without making the free edition useless for the
   * small show it is meant to serve. Someone streaming to an audience will
   * want it gone, and that is the whole of its job.
   */
  private drawWatermark(out: OutputInternal): void {
    const ctx = out.ctx
    const text = this.watermark
    if (!text) return

    // Sized from the frame, so it looks the same on 720p and on a 9:16 feed
    // rather than vanishing on one and dominating the other.
    const unit = Math.min(out.width, out.height)
    const size = Math.max(11, Math.round(unit * 0.028))
    const pad  = Math.round(unit * 0.025)

    ctx.save()
    ctx.font = `600 ${size}px ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif`
    ctx.textAlign = 'right'
    ctx.textBaseline = 'alphabetic'
    // A shadow rather than a plate: the mark stays legible over white and
    // over black without putting a box on the picture.
    ctx.shadowColor = 'rgba(0,0,0,0.75)'
    ctx.shadowBlur = Math.round(size * 0.5)
    ctx.shadowOffsetY = 1
    ctx.fillStyle = 'rgba(255,255,255,0.72)'
    ctx.fillText(text, out.width - pad, out.height - pad)
    ctx.restore()
  }

  /** Render one scene's layer stack into `target`. */
  private drawScene(scene: Scene | null, target: RenderTarget, out?: OutputInternal): void {
    const gl = this.gl
    target.bind()
    gl.clearColor(0, 0, 0, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)

    if (!scene) return

    this.layerProgram.use()

    for (const layer of scene.layers) {
      if (!layer.visible || layer.opacity <= 0) continue

      // A feed may draw its own canvas in place of one the scene names.
      const sourceId = out?.substitute.get(layer.sourceId) ?? layer.sourceId
      const texture = this.textures.get(sourceId)
      if (!texture?.ready) continue

      this.drawLayer(sourceId === layer.sourceId ? layer : { ...layer, sourceId },
        texture, target, out)
    }
  }

  private drawLayer(layer: Layer, texture: SourceTexture, target: RenderTarget, out?: OutputInternal): void {
    const p = this.layerProgram
    const rect = layer.rect

    p.setVec4('u_rect', rect.x, rect.y, rect.width, rect.height)

    // Graphics and scripture are authored at frame size and are already
    // marked 'stretch'; only real camera and clip layers get refitted.
    // The feed-wide fit override exists for the programme-crop case, where
    // there is no scene of this feed's own to express fill-versus-fit. A
    // feed that HAS its own scene carries that intent per layer, and letting
    // the override win there forced a blur-fill backdrop and the sharp
    // picture in front of it to the same fit, collapsing the effect into a
    // plain crop — all three fit modes rendered identically.
    const fit = out?.fit && !out.scene && layer.fit !== 'stretch' ? out.fit : layer.fit
    const texRect = fitTextureRect(
      fit,
      texture.width,
      texture.height,
      rect.width * target.width,
      rect.height * target.height,
      out?.reframe.get(layer.sourceId) ?? NO_REFRAME,
    )
    p.setVec4('u_texRect', texRect.x, texRect.y, texRect.width, texRect.height)

    p.setBool('u_flipH', layer.flipH)
    p.setFloat('u_opacity', layer.opacity)
    p.setFloat('u_brightness', layer.color.brightness)
    p.setFloat('u_contrast', layer.color.contrast)
    p.setFloat('u_saturation', layer.color.saturation)
    // Clamped to half the rect: the shader reads this as a fraction of the
    // rect's height, and anything above 0.5 puts every pixel outside the
    // rounded box, so the layer disappears completely rather than looking
    // wrong. Silently erasing a shot is the worst way for this to fail on
    // air, and a caller passing pixels by mistake hits it immediately.
    p.setFloat('u_cornerRadius', Math.max(0, Math.min(0.5, layer.cornerRadius)))
    p.setFloat('u_blur', Math.max(0, Math.min(0.1, layer.blur ?? 0)))

    // Chroma key. Off is the common case and costs one uniform.
    const ck = layer.chroma
    p.setBool('u_keyOn', Boolean(ck?.enabled))
    if (ck?.enabled) {
      p.setVec3('u_keyColor', ck.color.r, ck.color.g, ck.color.b)
      p.setFloat('u_keySimilarity', Math.max(0.01, Math.min(1, ck.similarity)))
      p.setFloat('u_keySmooth', Math.max(0.001, Math.min(0.5, ck.smoothness)))
      p.setFloat('u_keySpill', Math.max(0, Math.min(1, ck.spill)))
    }
    p.setVec2('u_rectAspect', rect.width * target.width, rect.height * target.height)
    p.setTexture('u_tex', texture.texture, 0)

    this.gl.drawArrays(this.gl.TRIANGLE_STRIP, 0, 4)
  }

  /** Copy a finished scene target to the visible canvas. */
  private present(target: RenderTarget, out: OutputInternal): void {
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    // Into this feed's own column. No clear here: gl.clear ignores the
    // viewport and would wipe the columns the other feeds just drew.
    gl.viewport(out.originX, 0, out.width, out.height)

    this.copyProgram.use()
    this.copyProgram.setVec4('u_rect', FULL_FRAME.x, FULL_FRAME.y, FULL_FRAME.width, FULL_FRAME.height)
    // The scene target is an FBO-rendered texture, which OpenGL stores bottom-up —
    // the opposite of the top-down convention used for directly-uploaded
    // camera/image sources (see SourceTexture.update's disabled FLIP_Y).
    // Sampling it with the same unflipped rect as a normal source renders the
    // program output upside down, which is exactly what this V-flip corrects.
    this.copyProgram.setVec4('u_texRect', 0, 1, 1, -1)
    this.copyProgram.setBool('u_flipH', false)
    this.copyProgram.setTexture('u_tex', target.texture, 0)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  /** Composite the two scene targets through the transition shader. */
  private presentBlend(spec: TransitionSpec, progress: number, out: OutputInternal): void {
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(out.originX, 0, out.width, out.height)

    const p = this.blendProgram
    p.use()
    p.setVec4('u_rect', FULL_FRAME.x, FULL_FRAME.y, FULL_FRAME.width, FULL_FRAME.height)
    // Same FBO bottom-up vs. source top-down mismatch as present() — both
    // u_from and u_to are FBO-rendered scene textures, so both need the flip.
    p.setVec4('u_texRect', 0, 1, 1, -1)
    p.setBool('u_flipH', false)
    p.setFloat('u_progress', progress)
    p.setInt('u_mode', MODE_INDEX[spec.kind])
    p.setInt('u_direction', DIRECTION_INDEX[spec.direction])
    p.setFloat('u_softness', Math.max(0.0001, spec.softness))
    p.setVec3('u_dipColor', spec.dipColor[0], spec.dipColor[1], spec.dipColor[2])
    p.setTexture('u_from', out.from.texture, 0)
    p.setTexture('u_to', out.to.texture, 1)

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  // ─── Preview output ────────────────────────────────────────────────────────

  /**
   * Attach a 2D canvas that receives the composed *preview* scene.
   *
   * Preview is deliberately cheap: 480x270 at 15fps, read back with readPixels.
   * A GPU readback stalls the pipeline, so this trades preview smoothness for
   * program smoothness — the right call, since program is what the congregation
   * and the stream actually see. Pass null to detach.
   */
  private previewCanvas: HTMLCanvasElement | null = null

  attachPreviewCanvas(canvas: HTMLCanvasElement | null): void {
    this.previewCanvas = canvas
    if (canvas) {
      canvas.width = this.previewWidth
      canvas.height = this.previewHeight
    }
  }

  /**
   * Match the preview buffers to the programme's shape, keeping roughly the
   * same pixel count. Called on construction and on every resize.
   */
  private sizePreview(width: number, height: number): void {
    const scale = Math.sqrt(PREVIEW_PIXELS / (width * height))
    // Even dimensions, and never zero on an extreme ratio.
    const w = Math.max(2, Math.round(width * scale / 2) * 2)
    const h = Math.max(2, Math.round(height * scale / 2) * 2)
    if (w === this.previewWidth && h === this.previewHeight) return

    this.previewWidth = w
    this.previewHeight = h
    this.previewPixels = new Uint8Array(w * h * 4)
    // Dropped rather than resized: it is sized at creation, and a stale one
    // would be written with rows of the wrong length.
    this.previewImage = null
    this.previewTarget.resize(w, h)
    if (this.previewCanvas) {
      this.previewCanvas.width = w
      this.previewCanvas.height = h
    }
  }

  private renderPreview(now: number): void {
    if (!this.previewCanvas) return
    if (now - this.lastPreviewAt < PREVIEW_INTERVAL_MS) return
    this.lastPreviewAt = now

    const gl = this.gl
    this.drawScene(this.previewScene, this.previewTarget)

    this.previewTarget.bind()
    gl.readPixels(
      0, 0, this.previewWidth, this.previewHeight,
      gl.RGBA, gl.UNSIGNED_BYTE, this.previewPixels,
    )

    const ctx = this.previewCanvas.getContext('2d')
    if (!ctx) return

    if (!this.previewImage) {
      this.previewImage = ctx.createImageData(this.previewWidth, this.previewHeight)
    }

    // readPixels returns rows bottom-up; flip into the ImageData buffer.
    const dst = this.previewImage.data
    const rowBytes = this.previewWidth * 4
    for (let y = 0; y < this.previewHeight; y++) {
      const srcOffset = (this.previewHeight - 1 - y) * rowBytes
      dst.set(this.previewPixels.subarray(srcOffset, srcOffset + rowBytes), y * rowBytes)
    }
    ctx.putImageData(this.previewImage, 0, 0)
  }

  // ─── Programme tap, for NDI output ─────────────────────────────────────────

  /**
   * Hand every programme frame to a callback as raw RGBA, at a chosen size
   * and rate.
   *
   * This is the preview readback's bigger sibling and carries the same
   * warning: readPixels stalls the GPU pipeline, so the size asked for here
   * is paid for out of programme's own frame budget. Measured on integrated
   * graphics, readback plus the hop to the main process costs 6.96 ms a
   * frame at 720p, 11.97 at 900p and 26.57 at 1080p — against a 33.3 ms
   * budget at 30fps. Hence the caller choosing, and hence 720p being the
   * default the UI offers.
   *
   * Rows arrive from the callback already top-down. readPixels returns them
   * bottom-up, so they are reversed on the way out; the reversal rides along
   * with a copy that has to happen regardless, and costs close to nothing.
   */
  /**
   * One tap per feed, keyed by output id. A single tap would mean the
   * vertical NDI sender and the programme one could not run at once, which
   * is precisely the pairing the dual-format pipeline exists for.
   */
  private taps = new Map<string, {
    width: number
    height: number
    intervalMs: number
    onFrame: (data: Uint8Array, width: number, height: number) => void
    target: RenderTarget
    /** What readPixels writes into. Reused: a fresh array a frame is garbage. */
    raw: Uint8Array
    /** The row-reversed copy handed to the callback. Also reused — the IPC
        hop copies it, so it is free again the moment the call returns. */
    out: Uint8Array
    lastAt: number
  }>()

  /**
   * Tap a feed's composited picture, for anything that wants the pixels
   * rather than a canvas — NDI output, today.
   *
   * `outputId` selects which feed. Omitted, it is the primary programme;
   * pass the vertical feed's id to tap that instead, and the two run
   * independently, each at its own shape and rate.
   */
  attachProgramTap(opts: {
    width: number
    height: number
    fps: number
    onFrame: (data: Uint8Array, width: number, height: number) => void
  } | null, outputId: string = PRIMARY_OUTPUT): void {
    const existing = this.taps.get(outputId)
    if (existing) {
      existing.target.dispose()
      this.taps.delete(outputId)
    }
    if (!opts) return

    // Even dimensions, because every consumer of this expects them and an
    // odd one breaks chroma subsampling downstream.
    const w = Math.max(2, Math.round(opts.width / 2) * 2)
    const h = Math.max(2, Math.round(opts.height / 2) * 2)
    this.taps.set(outputId, {
      width: w,
      height: h,
      intervalMs: 1000 / Math.max(1, Math.min(60, opts.fps)),
      onFrame: opts.onFrame,
      target: new RenderTarget(this.gl, w, h),
      raw: new Uint8Array(w * h * 4),
      out: new Uint8Array(w * h * 4),
      lastAt: 0,
    })
  }

  /** True while something is taking frames from this feed. */
  isTappingOutput(outputId: string = PRIMARY_OUTPUT): boolean {
    return this.taps.has(outputId)
  }

  /** True while anything at all is being tapped. */
  get isTapping(): boolean {
    return this.taps.size > 0
  }

  private renderTaps(now: number): void {
    for (const [outputId, tap] of this.taps) {
      if (now - tap.lastAt < tap.intervalMs - 0.5) continue
      tap.lastAt = now

      const out = this.outputs.get(outputId)
      // A tap on a feed that has gone away draws nothing rather than
      // falling back to programme: silently sending the wrong picture is
      // worse than sending none, because nobody looks for it.
      if (outputId !== PRIMARY_OUTPUT && !out) continue

      const gl = this.gl

      // Composed into the tap's own target rather than read from the feed's.
      //
      // Reading out.from looked like an obvious saving — renderOutput has
      // already composed this feed on this very frame — and it produced a
      // uniformly black picture. Feeds share one scratch surface and each
      // has a column on it (originX), so reading at 0,0 is not reading that
      // feed. The duplicate composition is the price of correctness here.
      const scene = out?.scene ?? this.programScene
      this.drawScene(scene, tap.target, out)
      tap.target.bind()
      gl.readPixels(0, 0, tap.width, tap.height, gl.RGBA, gl.UNSIGNED_BYTE, tap.raw)

      const rowBytes = tap.width * 4
      for (let y = 0; y < tap.height; y++) {
        const src = (tap.height - 1 - y) * rowBytes
        tap.out.set(tap.raw.subarray(src, src + rowBytes), y * rowBytes)
      }
      tap.onFrame(tap.out, tap.width, tap.height)
    }
  }

  // ─── Output capture ────────────────────────────────────────────────────────

  /**
   * Capture the program canvas as a MediaStream for the encoder. Requested at
   * 0fps so frames are pushed by our render loop rather than pulled on an
   * independent clock — this keeps encoder timestamps aligned with composition.
   */
  captureProgramStream(fps = this.config.fps): MediaStream {
    // The GL canvas is scratch now — every feed is presented into a viewport
    // on it and copied off — so capturing it would hand the encoder whatever
    // output happened to be drawn last.
    return this.outputs.get(PRIMARY_OUTPUT)!.canvas.captureStream(fps)
  }

  /** The primary feed's surface: what the programme monitor shows. */
  get programCanvas(): HTMLCanvasElement {
    return this.outputs.get(PRIMARY_OUTPUT)!.canvas
  }


  // ─── Programme feeds ───────────────────────────────────────────────────────

  /**
   * Add a programme feed at its own shape, composed from the same scene.
   *
   * This is what lets one production serve a wide stream and a phone-shaped
   * one at the same time, each properly framed, instead of posting a letter-
   * boxed crop to one of them.
   */
  addOutput(id: string, width: number, height: number): ProgramOutput {
    const existing = this.outputs.get(id)
    if (existing) {
      if (existing.width !== width || existing.height !== height) {
        this.resizeOutput(id, width, height)
        return this.outputs.get(id)!
      }
      return existing
    }

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    // Reading back the composed frame every tick is the one thing that would
    // make a second feed cost real CPU, so this context never does.
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: false })
    if (!ctx) throw new Error(`Could not create a 2D surface for output "${id}"`)

    const out: OutputInternal = {
      id, width, height, canvas, ctx, originX: 0,
      // The primary keeps whatever each layer asks for; a feed added later
      // exists because its shape differs, so it fills unless told otherwise.
      fit: id === PRIMARY_OUTPUT ? null : 'cover',
      reframe: new Map(),
      scene: null,
    substitute: new Map(),
      from: new RenderTarget(this.gl, width, height),
      to: new RenderTarget(this.gl, width, height),
    }
    this.outputs.set(id, out)
    this.growScratch()
    return out
  }

  removeOutput(id: string): void {
    if (id === PRIMARY_OUTPUT) {
      throw new Error('The primary programme feed cannot be removed.')
    }
    const out = this.outputs.get(id)
    if (!out) return
    out.from.dispose()
    out.to.dispose()
    this.outputs.delete(id)
    // The scratch surface is deliberately not shrunk: a feed is usually
    // removed and re-added while the operator experiments, and reallocating
    // the drawing buffer mid-show drops frames on the feeds that stayed up.
  }

  resizeOutput(id: string, width: number, height: number): void {
    const out = this.outputs.get(id)
    if (!out || (out.width === width && out.height === height)) return
    const next: OutputInternal = { ...out, width, height }
    next.canvas.width = width
    next.canvas.height = height
    next.from.resize(width, height)
    next.to.resize(width, height)
    this.outputs.set(id, next)
    this.growScratch()
  }

  /**
   * How this feed treats a shot that is not its shape. 'cover' fills and
   * crops, 'contain' shows all of it inside bars. Null defers to each layer.
   */
  setOutputFit(id: string, fit: FitMode | null): void {
    const out = this.outputs.get(id)
    if (out) out.fit = fit
  }

  getOutputFit(id: string): FitMode | null {
    return this.outputs.get(id)?.fit ?? null
  }

  /** Frame one shot within one feed, leaving the other feeds untouched. */
  /**
   * Give a feed its own source instead of a crop of programme.
   *
   * Pass null to put it back on programme. A dedicated source is the only
   * way a vertical feed loses nothing: cropping 9:16 out of a 16:9 camera
   * keeps under a third of its width, and no setting recovers that.
   */
  /** Draw `toId` wherever this feed's scene asks for `fromId`. */
  setOutputSubstitute(id: string, fromId: string, toId: string | null): void {
    const out = this.outputs.get(id)
    if (!out) return
    if (toId) out.substitute.set(fromId, toId)
    else out.substitute.delete(fromId)
  }

  setOutputScene(id: string, scene: Scene | null): void {
    const out = this.outputs.get(id)
    if (out) out.scene = scene
  }

  setReframe(outputId: string, sourceId: string, reframe: Partial<Reframe>): void {
    const out = this.outputs.get(outputId)
    if (!out) return
    const current = out.reframe.get(sourceId) ?? NO_REFRAME
    out.reframe.set(sourceId, {
      x: clamp11(reframe.x ?? current.x),
      y: clamp11(reframe.y ?? current.y),
      // Capped: past about 3x a cropped HD shot has so few real pixels left
      // that it reads as a blur, and the operator cannot see that on a
      // monitor the size of a postcard.
      zoom: Math.max(1, Math.min(3, reframe.zoom ?? current.zoom)),
    })
  }

  getReframe(outputId: string, sourceId: string): Reframe {
    return this.outputs.get(outputId)?.reframe.get(sourceId) ?? NO_REFRAME
  }

  clearReframe(outputId: string, sourceId?: string): void {
    const out = this.outputs.get(outputId)
    if (!out) return
    if (sourceId) out.reframe.delete(sourceId)
    else out.reframe.clear()
  }

  /**
   * How much of the source a feed actually keeps, 0..1 of its pixels.
   *
   * Cropping 16:9 to fill 9:16 keeps about a third of the width, so a 1080p
   * camera gives roughly 608x1080 of real detail stretched over a
   * 1080x1920 frame. That is a real loss and the operator should be told,
   * rather than wondering why the phone feed looks soft.
   */
  sampledFraction(outputId: string, texWidth: number, texHeight: number): number {
    const out = this.outputs.get(outputId)
    if (!out || !texWidth || !texHeight) return 1
    const r = fitTextureRect(
      out.fit ?? 'cover', texWidth, texHeight, out.width, out.height,
      out.reframe.get('') ?? NO_REFRAME,
    )
    return Math.min(1, Math.abs(r.width * r.height))
  }

  /**
   * A source's real pixel dimensions, once a frame has been uploaded.
   *
   * The UI needs this to say how much detail survives a crop: filling 9:16
   * from a 16:9 camera keeps about a third of its width, and an operator
   * should be told that rather than wondering why the phone feed is soft.
   */
  sourceSize(id: string): { width: number; height: number } | null {
    const t = this.textures.get(id)
    return t?.ready ? { width: t.width, height: t.height } : null
  }

  /** Every feed, primary first. */
  get programOutputs(): ProgramOutput[] {
    return [...this.outputs.values()]
  }

  getOutput(id: string): ProgramOutput | null {
    return this.outputs.get(id) ?? null
  }

  /** Capture one feed for its own encoder. */
  captureOutputStream(id: string, fps = this.config.fps): MediaStream | null {
    return this.outputs.get(id)?.canvas.captureStream(fps) ?? null
  }

  /**
   * Keep the scratch drawing buffer big enough for the largest feed in each
   * axis. A vertical feed is taller than a wide one and narrower, so this is
   * a per-axis maximum, not the largest feed.
   */
  private growScratch(): void {
    // Feeds sit side by side in their own columns rather than sharing one
    // region. They were overlapping, so each frame every feed copied off
    // whichever had been composited last — the wide programme showed the
    // vertical crop. Separate columns make the copies order-independent,
    // which matters because they all read the one drawing buffer.
    let w = 0
    let h = 0
    for (const o of this.outputs.values()) {
      o.originX = w
      w += o.width
      h = Math.max(h, o.height)
    }
    if (this.canvas.width !== Math.max(1, w)) this.canvas.width = Math.max(1, w)
    if (this.canvas.height !== Math.max(1, h)) this.canvas.height = Math.max(1, h)
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────────────

  /** Change output resolution. Scenes are normalised, so nothing else moves. */
  resize(width: number, height: number): void {
    this.config.width = width
    this.config.height = height
    this.resizeOutput(PRIMARY_OUTPUT, width, height)
    this.growScratch()
    this.sizePreview(width, height)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.stop()

    for (const texture of this.textures.values()) texture.dispose()
    this.textures.clear()
    this.sources.clear()

    for (const out of this.outputs.values()) {
      out.from.dispose()
      out.to.dispose()
    }
    this.outputs.clear()
    this.previewTarget.dispose()
    this.layerProgram.dispose()
    this.blendProgram.dispose()
    this.copyProgram.dispose()
    this.gl.deleteVertexArray(this.vao)

    for (const set of Object.values(this.listeners)) set.clear()

    // Free the GPU context eagerly rather than waiting for GC — Electron holds
    // onto WebGL contexts aggressively and the limit is low.
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}

/**
 * Compute the sub-rectangle of the source texture to sample so the image fills
 * the destination according to `fit`.
 *
 * For 'cover' we shrink the sampled region (crop). For 'contain' we expand it
 * past 0..1, and the fragment shader discards those out-of-range samples,
 * producing letterbox bars that show the layers beneath.
 */
/**
 * One finished programme feed, at one shape.
 *
 * The point of the whole dual-format design: a 9:16 feed is NOT a crop of a
 * finished 16:9 frame. Each output renders the same scene at its own shape,
 * so every layer's fit is recomputed against that frame — a vertical feed
 * fills the phone rather than sitting in bars, and a shot framed for wide
 * can be re-framed for tall without disturbing the wide one.
 *
 * Each output owns its own from/to targets so a transition renders natively
 * at every shape. Sharing them would make the vertical feed cut while the
 * horizontal faded.
 */
/**
 * Where a shot sits inside a feed that is not its native shape.
 *
 * Reframing a 16:9 camera to fill 9:16 keeps only about a third of its
 * width, so what that third contains is the whole decision: centred is
 * right for a wide shot of a stage and wrong for anyone standing off to
 * one side. The producer moves it rather than the crop guessing.
 */
export interface Reframe {
  /** -1 is hard left/top of what is available, 0 centred, 1 hard right/bottom. */
  x: number
  y: number
  /** 1 fills the frame. Above 1 punches in; below 1 is not allowed, as it would expose the edges. */
  zoom: number
}

export const NO_REFRAME: Reframe = { x: 0, y: 0, zoom: 1 }

/** Id of the feed every installation has: the main, usually-wide programme. */
export const PRIMARY_OUTPUT = 'primary'

export interface ProgramOutput {
  readonly id: string
  readonly width: number
  readonly height: number
  /** 2D surface the encoder captures and the UI can show. */
  readonly canvas: HTMLCanvasElement
}

interface OutputInternal extends ProgramOutput {
  ctx: CanvasRenderingContext2D
  from: RenderTarget
  to: RenderTarget
  /** Left edge of this feed's own column on the shared scratch surface. */
  originX: number
  /**
   * Overrides the layer's own fit for this feed. A vertical feed fills by
   * default: bars down a phone screen waste most of it, which is the whole
   * reason for composing the shape separately rather than posting a crop.
   */
  fit: FitMode | null
  /** Per-source framing within this feed. */
  reframe: Map<string, Reframe>
  /**
   * A scene of this feed's own, instead of programme.
   *
   * Set when the vertical feed is given its own camera rather than a crop
   * of the wide shot. A feed on its own source is deliberately NOT carried
   * through programme's transitions: cutting the wide shot must not flash
   * a vertical feed that is not changing.
   */
  scene: Scene | null
  /**
   * Sources this feed draws in place of another's.
   *
   * A full-frame overlay cannot be shared between shapes: sampling a 16:9
   * graphics canvas into a 9:16 frame cover-crops it and cuts two thirds
   * of the width away. The feed follows programme's scene, transitions and
   * all, but swaps in a graphics canvas drawn at its own shape.
   */
  substitute: Map<string, string>
}

export function fitTextureRect(
  fit: FitMode,
  texWidth: number,
  texHeight: number,
  destWidth: number,
  destHeight: number,
  reframe: Reframe = NO_REFRAME,
): Rect {
  if (fit === 'stretch' || texWidth === 0 || texHeight === 0 || destWidth === 0 || destHeight === 0) {
    return { x: 0, y: 0, width: 1, height: 1 }
  }

  const texAspect = texWidth / texHeight
  const destAspect = destWidth / destHeight
  // >1 means the source is wider than the destination.
  const ratio = texAspect / destAspect

  if (fit === 'cover') {
    const zoom = Math.max(1, reframe.zoom)
    const base = ratio > 1
      // Source too wide — sample a narrower horizontal slice.
      ? { w: 1 / ratio, h: 1 }
      : { w: 1, h: ratio }
    const w = base.w / zoom
    const h = base.h / zoom
    // Slide within what is left over, so the sampled rect can never leave
    // the texture and show an edge. At zoom 1 on the axis that already
    // fills, the slack is zero and the offset correctly does nothing.
    return {
      x: (1 - w) / 2 * (1 + clamp11(reframe.x)),
      y: (1 - h) / 2 * (1 + clamp11(reframe.y)),
      width: w,
      height: h,
    }
  }

  // contain
  if (ratio > 1) {
    // Source too wide — it must shrink vertically, so sample beyond the edges.
    const h = ratio
    return { x: 0, y: (1 - h) / 2, width: 1, height: h }
  }
  const w = 1 / ratio
  return { x: (1 - w) / 2, y: 0, width: w, height: 1 }
}

function clamp11(v: number): number {
  return Math.max(-1, Math.min(1, v))
}
