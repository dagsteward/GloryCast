import { getCompositor } from '../hooks/useCompositor'
import { drawBackdrop, type BackdropId } from './studioBackdrops'

/**
 * What sits behind a presenter once their real background is gone.
 *
 * Registered with the compositor as a source of its own rather than drawn
 * into the layer that needs it, because the compositor only knows how to
 * sample registered textures — and because a background is then fitted,
 * scaled and transitioned by exactly the same code as a camera, instead of
 * a second path that would drift out of step with the first.
 */

export type BackgroundKind = 'none' | 'colour' | 'image' | 'blur' | 'studio'

export interface VirtualBackground {
  kind: BackgroundKind
  /** For 'colour'. */
  colour?: string
  /** For 'image' — a data URL, so it survives a reload with the source. */
  dataUrl?: string
  /** For 'studio' - which of the drawn backdrops. */
  preset?: BackdropId
}

export const NO_BACKGROUND: VirtualBackground = { kind: 'none' }

/** The compositor id a source's background is registered under. */
export function backgroundId(sourceId: string): string {
  return `vbg:${sourceId}`
}

const _canvases = new Map<string, HTMLCanvasElement>()

/**
 * Draw the background and make sure the compositor can see it.
 *
 * Resolves once the picture is actually on the canvas: registering an
 * image that has not decoded yet gives the first few frames of a keyed
 * shot a black void behind the presenter, which is exactly the moment
 * someone is looking at it.
 */
export async function setVirtualBackground(
  sourceId: string, bg: VirtualBackground,
): Promise<boolean> {
  const compositor = getCompositor()
  const id = backgroundId(sourceId)

  if (!compositor || bg.kind === 'none' || bg.kind === 'blur') {
    // 'blur' is drawn from the source itself by the layer builder, so it
    // needs no texture of its own.
    clearVirtualBackground(sourceId)
    return true
  }

  let canvas = _canvases.get(id)
  if (!canvas) {
    canvas = document.createElement('canvas')
    _canvases.set(id, canvas)
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return false

  if (bg.kind === 'colour') {
    canvas.width = 16
    canvas.height = 16
    ctx.fillStyle = bg.colour ?? '#101014'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    compositor.registerSource(id, canvas)
    return true
  }

  if (bg.kind === 'studio') {
    // Drawn at a generous square rather than the output's shape, because one
    // backdrop may be sampled by a 16:9 programme and a 9:16 feed at the same
    // moment; the compositor crops each from the one texture.
    canvas.width = 2048
    canvas.height = 2048
    drawBackdrop(ctx, bg.preset ?? 'cyclorama', canvas.width, canvas.height)
    compositor.registerSource(id, canvas)
    return true
  }

  if (!bg.dataUrl) return false
  const img = new Image()
  const loaded = await new Promise<boolean>(resolve => {
    img.onload = () => resolve(true)
    img.onerror = () => resolve(false)
    img.src = bg.dataUrl!
  })
  if (!loaded) return false

  // Kept at the picture's own size. Fitting happens on the GPU where the
  // output shape is known, and a vertical feed wants a different crop of
  // the same still than a wide one does.
  canvas.width = img.naturalWidth || 1920
  canvas.height = img.naturalHeight || 1080
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  compositor.registerSource(id, canvas)
  return true
}

export function clearVirtualBackground(sourceId: string): void {
  const id = backgroundId(sourceId)
  getCompositor()?.unregisterSource(id)
  _canvases.delete(id)
}

/** Re-register every background after the compositor is rebuilt. */
export function reattachVirtualBackgrounds(): void {
  const compositor = getCompositor()
  if (!compositor) return
  for (const [id, canvas] of _canvases) compositor.registerSource(id, canvas)
}
