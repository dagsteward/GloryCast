// ─────────────────────────────────────────────────────────────────────────────
// GraphicsRenderer — animated broadcast graphics on a single composited layer.
//
// TextRenderer draws one static scripture slide. This draws the rest of what a
// service needs on screen — lower thirds, a scrolling ticker, a countdown, a
// full-screen notice, a corner bug — and animates them, so a graphic eases on
// and off air instead of popping.
//
// It owns one transparent canvas that the compositor registers as an ordinary
// source, exactly like TextRenderer's. Everything composites in one layer:
// cheap, and it keeps z-order obvious. A ticker and a lower third can share
// the screen because they occupy different bands.
//
// All geometry is expressed against a 1920x1080 design frame and scaled, so a
// graphic authored once looks identical at 720p preview and 4K programme.
// ─────────────────────────────────────────────────────────────────────────────

/** Where a graphic sits and how it behaves. */
export type GraphicKind =
  /** Name and role, lower left — the interview/preacher caption. */
  | 'lower-third'
  /** Continuous scrolling strip across the bottom. */
  | 'ticker'
  /** Large clock counting down to a moment, e.g. service start. */
  | 'countdown'
  /** Full-frame notice — "Offering", "Please stand". */
  | 'message'
  /** Small persistent corner mark: station ident or service name. */
  | 'bug'
  /** A real image ident — the channel's own mark, not type in a box. */
  | 'logo'

export interface GraphicTheme {
  /** Primary fill behind text. */
  accent: string
  /** Secondary accent for rules and keylines. */
  accentSoft: string
  /** Panel background. */
  /** Fill for the backing plate. A CanvasGradient is allowed here: a
   * per-graphic override may fade the plate out across the frame, and
   * fillStyle takes either. */
  panel: string | CanvasGradient
  text: string
  textMuted: string
}

export const GRAPHIC_THEMES: Record<string, GraphicTheme> = {
  // House looks.
  amethyst: { accent: '#7c3aed', accentSoft: '#a855f7', panel: 'rgba(10,10,18,0.86)',  text: '#ffffff', textMuted: 'rgba(255,255,255,0.72)' },
  dawn:     { accent: '#f97316', accentSoft: '#fb923c', panel: 'rgba(18,10,6,0.86)',   text: '#ffffff', textMuted: 'rgba(255,255,255,0.72)' },
  still:    { accent: '#0d9488', accentSoft: '#2dd4bf', panel: 'rgba(5,16,16,0.86)',   text: '#ffffff', textMuted: 'rgba(255,255,255,0.72)' },
  rose:     { accent: '#db2777', accentSoft: '#f472b6', panel: 'rgba(20,6,14,0.86)',   text: '#ffffff', textMuted: 'rgba(255,255,255,0.72)' },

  // Broadcast palettes — the register news and sport graphics use.
  news:     { accent: '#dc2626', accentSoft: '#f87171', panel: 'rgba(8,12,24,0.90)',   text: '#ffffff', textMuted: 'rgba(255,255,255,0.70)' },
  royal:    { accent: '#1d4ed8', accentSoft: '#60a5fa', panel: 'rgba(6,10,26,0.90)',   text: '#ffffff', textMuted: 'rgba(255,255,255,0.70)' },
  midnight: { accent: '#06b6d4', accentSoft: '#67e8f9', panel: 'rgba(3,10,18,0.90)',   text: '#ffffff', textMuted: 'rgba(255,255,255,0.70)' },
  field:    { accent: '#16a34a', accentSoft: '#4ade80', panel: 'rgba(5,16,10,0.88)',   text: '#ffffff', textMuted: 'rgba(255,255,255,0.70)' },
  gold:     { accent: '#d4a017', accentSoft: '#fbbf24', panel: 'rgba(12,10,4,0.90)',   text: '#ffffff', textMuted: 'rgba(255,255,255,0.72)' },
  slate:    { accent: '#334155', accentSoft: '#64748b', panel: 'rgba(8,10,14,0.88)',   text: '#ffffff', textMuted: 'rgba(255,255,255,0.68)' },
  ember:    { accent: '#b91c1c', accentSoft: '#fb7185', panel: 'rgba(16,6,6,0.88)',    text: '#ffffff', textMuted: 'rgba(255,255,255,0.70)' },
  violet:   { accent: '#4c1d95', accentSoft: '#8b5cf6', panel: 'rgba(12,6,22,0.90)',   text: '#ffffff', textMuted: 'rgba(255,255,255,0.72)' },

  // Light palettes, for a bright stage set or a white backdrop.
  light:    { accent: '#7c3aed', accentSoft: '#a855f7', panel: 'rgba(255,255,255,0.94)', text: '#0b0b12', textMuted: 'rgba(0,0,0,0.60)' },
  parchment:{ accent: '#92400e', accentSoft: '#d97706', panel: 'rgba(250,245,235,0.95)', text: '#1c1206', textMuted: 'rgba(28,18,6,0.62)' },
}

/**
 * Shape of the graphic, independent of its colours.
 *
 * Themes multiplied by styles is where the template count actually comes
 * from: fourteen palettes across four shapes and five kinds is a few hundred
 * distinct looks without maintaining a few hundred files.
 */
export type GraphicStyle =
  /** Solid panel with an accent edge. The default broadcast strap. */
  | 'panel'
  /** Full-width band across the frame — news register. */
  | 'bar'
  /** Type on the picture with a soft shadow, no panel. */
  | 'minimal'
  /** Accent block behind the name, panel behind the role beneath it. */
  | 'stack'

export interface GraphicDef {
  kind: GraphicKind
  /** Lower third: name. Message: heading. Bug / ticker: the text. */
  primary: string
  /** Lower third: role. Message: sub-line. */
  secondary?: string
  /** Countdown target, epoch ms. */
  targetAt?: number
  /** What a finished countdown reads. */
  completeText?: string
  /** Image for a logo graphic. Any URL the renderer can load. */
  imageUrl?: string
  /** Logo width as a fraction of frame width. Height follows the aspect. */
  size?: number
  /** Logo opacity, 0..1. A watermark should sit under the programme. */
  opacity?: number

  /**
   * Nudge away from the kind's default position, as a fraction of the frame.
   * 0,0 is where the graphic normally sits. A fixed position is wrong often
   * enough — a strap over the speaker's face, a bug where the platform puts
   * its own badge — that this has to be adjustable per graphic, and it is a
   * fraction rather than pixels so it holds at any output resolution.
   */
  offsetX?: number
  offsetY?: number

  /** Theme key from GRAPHIC_THEMES. Unknown keys fall back to amethyst. */
  theme?: string
  /** Shape. Defaults to 'panel'. */
  style?: GraphicStyle
  /** Ticker speed in design-frame pixels per second. */
  speed?: number

  /**
   * Background override. A theme ships a panel colour that suits its accent,
   * but a producer matching a set, a sponsor or a denomination's palette
   * needs the backing plate itself, not just the accent bar.
   *
   * 'none' draws no plate at all, which is how a clean strap over a bright
   * stage usually wants to look; 'gradient' fades the plate out across the
   * frame so the far edge of a wide lower third stops being a slab.
   */
  background?: string
  /** 0 transparent … 1 opaque. Defaults to the theme's own panel opacity. */
  backgroundOpacity?: number
  backgroundStyle?: GraphicBackground
}

export type GraphicBackground = 'solid' | 'gradient' | 'none'

/** Hex (#rgb or #rrggbb) to an rgba() string at the given alpha. */
function withAlpha(hex: string, alpha: number): string {
  let h = hex.trim().replace('#', '')
  if (h.length === 3) h = h.split('').map(c => c + c).join('')
  if (!/^[0-9a-f]{6}$/i.test(h)) return `rgba(10,10,18,${alpha})`
  const n = parseInt(h, 16)
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`
}

type Phase = 'hidden' | 'in' | 'held' | 'out'

/**
 * Design frame. Graphics are authored against a 1920-wide frame and scaled
 * uniformly to the canvas, so type keeps the same proportion of the picture
 * at any output size. Height is derived from the canvas rather than fixed:
 * on a 9:16 programme a fixed 1080 would mean scaling x and y by different
 * amounts, which stretches every graphic.
 */
const W = 1920
const H = 1080
const ENTER_MS = 420
const EXIT_MS = 320
const FONT = 'Inter, "Segoe UI", system-ui, sans-serif'

/** Cubic ease-out — fast to settle, which reads as responsive rather than slow. */
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)
const clamp01 = (n: number) => (n < 0 ? 0 : n > 1 ? 1 : n)

export class GraphicsRenderer {
  readonly canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D

  private def: GraphicDef | null = null

  /**
   * A placement for this canvas alone, on top of whatever the graphic
   * carries.
   *
   * The automatic layout is a default, not a verdict: a strap that sits
   * well over a wide stage shot can land on a face once the same show is
   * framed for a phone, and only the operator can see that. Held per
   * renderer rather than on the graphic, so moving it on the vertical feed
   * leaves the wide one where it was.
   */
  placement: { x: number; y: number; scale: number } = { x: 0, y: 0, scale: 1 }
  private phase: Phase = 'hidden'
  private phaseStart = 0
  /** Ticker scroll offset in design pixels; persists across frames. */
  private scroll = 0
  private lastFrame = 0
  private raf = 0
  private running = false

  /**
   * How design units map to pixels on this canvas.
   *
   * Scaling by width alone is what a 16:9 frame wants, but on 9:16 it made
   * every graphic a sliver: measured, a name strap held the same 27.4% of
   * the width and fell from 12.4% of the frame's height to 3.9%, which on a
   * phone reads as something lost in the picture rather than part of it.
   * Scaling by height alone overcorrects just as badly the other way.
   *
   * The geometric mean of the two is exactly 1 at 16:9, so nothing that
   * already works changes, and it lifts a 9:16 graphic by about 1.8x --
   * close to what the vertical platforms use themselves.
   */
  private get scale(): number {
    return Math.sqrt((this.canvas.width / W) * (this.canvas.height / H))
  }

  /** Design-frame width for this canvas: 1920 at 16:9, 1080 at 9:16. */
  private get frameW(): number {
    return this.canvas.width / this.scale
  }

  /** Design-frame height for this canvas: 1080 at 16:9, 1920 at 9:16. */
  private get frameH(): number {
    return this.canvas.height / this.scale
  }

  constructor(width = W, height = H) {
    this.canvas = document.createElement('canvas')
    this.canvas.width = width
    this.canvas.height = height
    const ctx = this.canvas.getContext('2d', { alpha: true })
    if (!ctx) throw new Error('GraphicsRenderer requires a 2D canvas context')
    this.ctx = ctx
  }

  /** True while anything is on screen or animating off it. */
  get active(): boolean {
    return this.phase !== 'hidden'
  }

  get current(): GraphicDef | null {
    return this.def
  }

  /**
   * Put a graphic on air, or pass null to take it off.
   *
   * Replacing a live graphic with a different KIND animates the old one out
   * first; swapping text within the same kind updates in place, so correcting
   * a misspelt name does not make the strap flap off and back on.
   */
  show(def: GraphicDef): void {
    const sameKind = this.def?.kind === def.kind && this.phase === 'held'
    this.def = def
    if (!sameKind) {
      this.phase = 'in'
      this.phaseStart = performance.now()
      if (def.kind === 'ticker') this.scroll = 0
    }
    this.start()
  }

  hide(): void {
    if (this.phase === 'hidden' || this.phase === 'out') return
    this.phase = 'out'
    this.phaseStart = performance.now()
  }

  /** Drop everything immediately, no animation. For panic/clear. */
  clear(): void {
    this.def = null
    this.phase = 'hidden'
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
    this.stop()
  }

  dispose(): void {
    this.images.clear()
    this.stop()
    // Detach if a caller parented it. A zeroed canvas still occupies layout
    // and, with width:100% styling, covers whatever replaced it.
    this.canvas.remove()
    this.canvas.width = 0
    this.canvas.height = 0
  }

  private start(): void {
    if (this.running) return
    this.running = true
    this.lastFrame = performance.now()
    const tick = (now: number) => {
      if (!this.running) return
      this.frame(now)
      this.raf = requestAnimationFrame(tick)
    }
    this.raf = requestAnimationFrame(tick)
  }

  private stop(): void {
    this.running = false
    cancelAnimationFrame(this.raf)
  }

  // ── Frame ─────────────────────────────────────────────────────────────────

  private frame(now: number): void {
    const dt = Math.min(0.1, (now - this.lastFrame) / 1000)
    this.lastFrame = now

    const { ctx } = this
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)

    if (!this.def) { this.stop(); return }

    // Progress through the current phase, 0..1.
    const elapsed = now - this.phaseStart
    let t = 1
    if (this.phase === 'in')  t = clamp01(elapsed / ENTER_MS)
    if (this.phase === 'out') t = clamp01(elapsed / EXIT_MS)

    if (this.phase === 'in' && t >= 1) this.phase = 'held'
    if (this.phase === 'out' && t >= 1) {
      // Fully off: stop drawing and let the loop idle rather than burning a
      // frame a second on an empty canvas for the rest of the service.
      this.def = null
      this.phase = 'hidden'
      this.stop()
      return
    }

    // 0 = fully off, 1 = fully on.
    const reveal = this.phase === 'out' ? 1 - easeOut(t) : easeOut(t)

    // Author against 1920x1080 regardless of the real backing size.
    ctx.save()
    // Uniform, not per-axis: scaling x and y differently stretches text.
    const k = this.scale
    ctx.scale(k, k)
    // Applied once here rather than inside each draw, so every kind honours
    // it and none can forget to.
    if (this.def.offsetX || this.def.offsetY) {
      ctx.translate((this.def.offsetX ?? 0) * this.frameW, (this.def.offsetY ?? 0) * this.frameH)
    }
    // This canvas's own placement, applied after the graphic's own offset
    // so the two compose rather than fight.
    const pl = this.placement
    if (pl.x || pl.y) ctx.translate(pl.x * this.frameW, pl.y * this.frameH)
    if (pl.scale !== 1) {
      // About the frame's centre, so a graphic grows into the picture
      // instead of walking off the top-left corner.
      ctx.translate(this.frameW / 2, this.frameH / 2)
      ctx.scale(pl.scale, pl.scale)
      ctx.translate(-this.frameW / 2, -this.frameH / 2)
    }

    const base = GRAPHIC_THEMES[this.def.theme ?? 'amethyst'] ?? GRAPHIC_THEMES.amethyst
    // Every kind fills its plate with theme.panel, so overriding it here
    // reaches all of them rather than six separate draw methods.
    const theme = this.panelFor(this.def, base)
    switch (this.def.kind) {
      case 'lower-third': this.drawLowerThird(this.def, theme, reveal); break
      case 'ticker':      this.drawTicker(this.def, theme, reveal, dt); break
      case 'countdown':   this.drawCountdown(this.def, theme, reveal); break
      case 'message':     this.drawMessage(this.def, theme, reveal); break
      case 'bug':         this.drawBug(this.def, theme, reveal); break
      case 'logo':        this.drawLogo(this.def, reveal); break
    }
    ctx.restore()
  }

  /** The theme as drawn, with any per-graphic background override applied. */
  private panelFor(def: GraphicDef, base: GraphicTheme): GraphicTheme {
    const { background, backgroundOpacity, backgroundStyle } = def
    if (!background && backgroundOpacity === undefined && !backgroundStyle) return base

    const style = backgroundStyle ?? 'solid'
    if (style === 'none') return { ...base, panel: 'rgba(0,0,0,0)' }

    const alpha = backgroundOpacity === undefined ? 0.88 : clamp01(backgroundOpacity)
    const colour = background ?? '#0a0a12'

    if (style === 'gradient') {
      // Opaque where the text sits, fading out across the frame, so a wide
      // strap does not end in a hard vertical edge.
      const g = this.ctx.createLinearGradient(0, 0, W, 0)
      g.addColorStop(0, withAlpha(colour, alpha))
      g.addColorStop(0.62, withAlpha(colour, alpha * 0.82))
      g.addColorStop(1, withAlpha(colour, 0))
      return { ...base, panel: g }
    }
    return { ...base, panel: withAlpha(colour, alpha) }
  }

  // ── Kinds ─────────────────────────────────────────────────────────────────

  private drawLowerThird(def: GraphicDef, theme: GraphicTheme, reveal: number): void {
    const { ctx } = this
    const style = def.style ?? 'panel'
    // A proportion of the frame, not 760 flat. It is called a lower third
    // because of where it sits in the picture; on a 9:16 programme a fixed
    // 760 would put it near the top.
    const y = this.frameH * 0.704

    ctx.save()
    ctx.globalAlpha = reveal
    // Motion as well as opacity. A fade alone reads as a dropped frame;
    // a short rise reads as intent.
    ctx.translate(0, (1 - reveal) * 26)

    // A name strap has to carry more on a tall frame than the shared scale
    // gives it: the viewer is on a phone, usually with the sound off and a
    // thumb on the scroll, and a quarter more size is the difference
    // between read and skipped. Only this graphic, and only when the frame
    // is portrait -- a ticker or a bug is already as loud as it needs to be.
    const boost = this.frameH > this.frameW ? 1.25 : 1
    // Anchored on the strap's own line, so it grows where it sits instead
    // of sliding down the frame, and the full-bleed width is divided back
    // out so a bar still reaches both edges exactly.
    ctx.translate(0, y * (1 - boost))
    ctx.scale(boost, boost)
    const fw = this.frameW / boost

    ctx.font = `700 54px ${FONT}`
    const nameW = ctx.measureText(def.primary).width
    ctx.font = `500 28px ${FONT}`
    const roleW = def.secondary ? ctx.measureText(def.secondary).width : 0

    if (style === 'bar') {
      // Full-width band — the news register.
      const h = def.secondary ? 142 : 104
      ctx.fillStyle = theme.panel
      ctx.fillRect(0, y, fw, h)
      ctx.fillStyle = theme.accent
      ctx.fillRect(0, y, fw * clamp01(reveal * 1.15), 6)

      ctx.fillStyle = theme.text
      ctx.font = `700 54px ${FONT}`
      ctx.fillText(def.primary, 120, y + 72)
      if (def.secondary) {
        ctx.fillStyle = theme.textMuted
        ctx.font = `500 28px ${FONT}`
        ctx.fillText(def.secondary, 120, y + 114)
      }
      ctx.restore()
      return
    }

    if (style === 'minimal') {
      // No panel: type sits on the picture, carried by a shadow so it stays
      // legible over a moving background.
      ctx.shadowColor = 'rgba(0,0,0,0.85)'
      ctx.shadowBlur = 18
      ctx.shadowOffsetY = 2

      ctx.fillStyle = theme.accentSoft
      ctx.fillRect(120, y + 6, 5 * 12 * clamp01(reveal * 1.2), 5)

      ctx.fillStyle = theme.text
      ctx.font = `700 58px ${FONT}`
      ctx.fillText(def.primary, 120, y + 76)
      if (def.secondary) {
        ctx.fillStyle = theme.textMuted
        ctx.font = `500 30px ${FONT}`
        ctx.fillText(def.secondary, 120, y + 120)
      }
      ctx.restore()
      return
    }

    if (style === 'stack') {
      // Name on a solid accent block, role on a panel tucked beneath it.
      const padX = 30
      const nameH = 78
      const roleH = 54
      const nameBoxW = nameW + padX * 2

      ctx.fillStyle = theme.accent
      ctx.fillRect(120, y, nameBoxW, nameH)
      ctx.fillStyle = '#ffffff'
      ctx.font = `700 50px ${FONT}`
      ctx.fillText(def.primary, 120 + padX, y + 55)

      if (def.secondary) {
        ctx.fillStyle = theme.panel
        ctx.fillRect(120, y + nameH, roleW + padX * 2, roleH)
        ctx.fillStyle = theme.textMuted
        ctx.font = `500 28px ${FONT}`
        ctx.fillText(def.secondary, 120 + padX, y + nameH + 35)
      }
      ctx.restore()
      return
    }

    // panel — the default strap.
    const x = 120
    const padX = 34
    const padY = 22
    const boxW = Math.max(nameW, roleW) + padX * 2 + 10
    const boxH = def.secondary ? 134 : 92

    roundRect(ctx, x, y, boxW, boxH, 10)
    ctx.fillStyle = theme.panel
    ctx.fill()

    // The accent edge wipes slightly ahead of the text settling.
    ctx.fillStyle = theme.accent
    ctx.fillRect(x, y, 7, boxH * clamp01(reveal * 1.25))

    ctx.fillStyle = theme.text
    ctx.font = `700 54px ${FONT}`
    ctx.textBaseline = 'alphabetic'
    ctx.fillText(def.primary, x + padX, y + padY + 46)

    if (def.secondary) {
      ctx.fillStyle = theme.textMuted
      ctx.font = `500 28px ${FONT}`
      ctx.fillText(def.secondary, x + padX, y + padY + 90)
    }
    ctx.restore()
  }

  private drawTicker(def: GraphicDef, theme: GraphicTheme, reveal: number, dt: number): void {
    const { ctx } = this
    const barH = 72
    const y = this.frameH - barH

    ctx.save()
    ctx.globalAlpha = reveal
    ctx.translate(0, (1 - reveal) * barH)

    ctx.fillStyle = theme.panel
    ctx.fillRect(0, y, this.frameW, barH)
    ctx.fillStyle = theme.accent
    ctx.fillRect(0, y, this.frameW, 4)

    // Label block on the left, text scrolling behind it.
    const label = 'NOTICES'
    ctx.font = `700 24px ${FONT}`
    const labelW = ctx.measureText(label).width + 56

    ctx.save()
    ctx.beginPath()
    ctx.rect(labelW, y, this.frameW - labelW, barH)
    ctx.clip()

    ctx.font = `500 32px ${FONT}`
    ctx.fillStyle = theme.text
    ctx.textBaseline = 'middle'
    const text = def.primary
    const textW = ctx.measureText(text).width
    const gap = 180
    const span = textW + gap

    this.scroll = (this.scroll + (def.speed ?? 120) * dt) % span

    // Two copies so the loop has no visible seam.
    let tx = this.frameW - this.scroll
    ctx.fillText(text, tx, y + barH / 2)
    ctx.fillText(text, tx + span, y + barH / 2)
    ctx.restore()

    ctx.fillStyle = theme.accent
    ctx.fillRect(0, y, labelW, barH)
    ctx.fillStyle = '#fff'
    ctx.font = `700 24px ${FONT}`
    ctx.textBaseline = 'middle'
    ctx.fillText(label, 28, y + barH / 2 + 1)

    ctx.restore()
  }

  private drawCountdown(def: GraphicDef, theme: GraphicTheme, reveal: number): void {
    const { ctx } = this
    const remain = Math.max(0, (def.targetAt ?? Date.now()) - Date.now())
    const done = remain === 0
    const total = Math.floor(remain / 1000)
    const hh = Math.floor(total / 3600)
    const mm = Math.floor((total % 3600) / 60)
    const ss = total % 60
    const label = done
      ? (def.completeText ?? 'Starting now')
      : hh > 0
        ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
        : `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`

    ctx.save()
    ctx.globalAlpha = reveal
    ctx.textAlign = 'center'

    if (def.primary) {
      ctx.fillStyle = theme.textMuted
      ctx.font = `600 44px ${FONT}`
      ctx.fillText(def.primary.toUpperCase(), this.frameW / 2, this.frameH / 2 - 120)
    }

    ctx.fillStyle = done ? theme.accentSoft : theme.text
    ctx.font = `800 ${done ? 140 : 210}px ${FONT}`
    ctx.fillText(label, this.frameW / 2, this.frameH / 2 + (done ? 50 : 80))

    ctx.fillStyle = theme.accent
    const barW = 260 * reveal
    ctx.fillRect(this.frameW / 2 - barW / 2, this.frameH / 2 + 150, barW, 6)
    ctx.restore()
  }

  private drawMessage(def: GraphicDef, theme: GraphicTheme, reveal: number): void {
    const { ctx } = this
    ctx.save()
    // A full-frame notice dims what is behind it rather than replacing it, so
    // the camera stays legible underneath.
    ctx.globalAlpha = reveal * 0.82
    ctx.fillStyle = theme.panel
    ctx.fillRect(0, 0, this.frameW, this.frameH)

    ctx.globalAlpha = reveal
    ctx.textAlign = 'center'
    ctx.fillStyle = theme.text
    const size = fitOneLine(ctx, def.primary, this.frameW * 0.8, 136, FONT, 800)
    ctx.font = `800 ${size}px ${FONT}`
    ctx.fillText(def.primary, this.frameW / 2, this.frameH / 2 + (def.secondary ? 0 : size * 0.34))

    if (def.secondary) {
      ctx.fillStyle = theme.textMuted
      ctx.font = `500 46px ${FONT}`
      ctx.fillText(def.secondary, this.frameW / 2, this.frameH / 2 + 86)
    }

    ctx.fillStyle = theme.accent
    const barW = 200 * reveal
    ctx.fillRect(this.frameW / 2 - barW / 2, this.frameH / 2 - size * 0.9, barW, 6)
    ctx.restore()
  }

  /**
   * Images are cached by URL and kept for the life of the renderer. A logo
   * is re-drawn every frame; reloading it each time would hammer the disk
   * and flicker, and there are only ever a handful.
   */
  private images = new Map<string, HTMLImageElement>()

  /** URLs that failed to load, so a dead logo is reported once, not silently. */
  private imageFailures = new Set<string>()

  private imageFor(url: string): HTMLImageElement | null {
    const cached = this.images.get(url)
    if (cached) return cached.complete && cached.naturalWidth > 0 ? cached : null

    const img = new Image()

    // Only for a genuinely remote image.
    //
    // This used to be set for every URL, which broke the two kinds a logo
    // actually arrives as. A blob: URL from the file picker and a gcmedia://
    // URL from the Media Library are both local, and neither sends the CORS
    // header that `anonymous` then demands — so the load failed and the logo
    // never appeared, with nothing on screen saying why. A cross-origin logo
    // still needs it, or reading the composite back taints the canvas and the
    // whole preview and encoder path stops working.
    if (/^https?:/i.test(url)) img.crossOrigin = 'anonymous'

    // A failure is otherwise invisible: the element reports complete with a
    // zero width forever, so drawLogo skips it on every frame and the
    // operator is left with a graphic that simply does nothing.
    img.onerror = () => {
      if (this.imageFailures.has(url)) return
      this.imageFailures.add(url)
      console.error(`[graphics] logo image failed to load: ${url}`)
    }

    img.src = url
    this.images.set(url, img)
    return null
  }

  private drawLogo(def: GraphicDef, reveal: number): void {
    if (!def.imageUrl) return
    const img = this.imageFor(def.imageUrl)
    // Nothing is drawn until it has loaded. Showing a placeholder box would
    // put a grey rectangle on air.
    if (!img) return

    const { ctx } = this
    const width = this.frameW * (def.size ?? 0.12)
    const height = width * (img.naturalHeight / img.naturalWidth)

    // Default to the top right, out of the way of lower thirds and of the
    // captions most platforms burn along the bottom. offsetX/offsetY move it.
    const margin = 56
    const x = this.frameW - width - margin
    const y = margin

    ctx.save()
    ctx.globalAlpha = reveal * (def.opacity ?? 0.9)
    // A logo is almost always larger than the size it is drawn at, and the
    // default downscaler leaves fine detail and lettering ragged. On a 4500
    // kbps stream that reads as a soft, cheap-looking mark; high-quality
    // resampling is the single thing that makes a logo look broadcast.
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, x, y, width, height)
    ctx.restore()
  }

  private drawBug(def: GraphicDef, theme: GraphicTheme, reveal: number): void {
    const { ctx } = this
    const padX = 22
    const h = 56
    const y = 56

    ctx.save()
    ctx.globalAlpha = reveal * 0.94
    ctx.font = `700 26px ${FONT}`
    const w = ctx.measureText(def.primary).width + padX * 2 + 16

    const x = this.frameW - w - 56
    roundRect(ctx, x, y, w, h, 8)
    ctx.fillStyle = theme.panel
    ctx.fill()
    ctx.fillStyle = theme.accent
    ctx.fillRect(x, y, 5, h)

    ctx.fillStyle = theme.text
    ctx.textBaseline = 'middle'
    ctx.fillText(def.primary, x + padX, y + h / 2 + 1)
    ctx.restore()
  }
}

// ── helpers ─────────────────────────────────────────────────────────────────

function roundRect(
  ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

/** Largest size at which `text` fits `maxWidth` on one line, down to 32px. */
function fitOneLine(
  ctx: CanvasRenderingContext2D, text: string, maxWidth: number,
  start: number, font: string, weight: number,
): number {
  let size = start
  while (size > 32) {
    ctx.font = `${weight} ${size}px ${font}`
    if (ctx.measureText(text).width <= maxWidth) break
    size -= 4
  }
  return size
}
