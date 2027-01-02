import { getCompositor } from '../hooks/useCompositor'
import { getStream } from '../hooks/useMediaEngine'

/** Twice the card's size, so it stays sharp on a scaled laptop display. */
const W = 320, H = 180
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

/** The whole picture on a 16:9 card, or null when there is nothing to see. */
function draw(from: CanvasImageSource, w: number, h: number): string | null {
  if (!w || !h) return null
  const canvas = document.createElement('canvas')
  canvas.width = W; canvas.height = H
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H)
  const k = Math.min(W / w, H / h)
  ctx.drawImage(from, (W - w * k) / 2, (H - h * k) / 2, w * k, h * k)
  // A source that has not delivered a frame yet is pure black. Keeping the
  // last good picture is more use than replacing it with that.
  const px = ctx.getImageData(0, 0, W, H).data
  let lit = false
  for (let i = 0; i < px.length && !lit; i += 4) lit = px[i]! + px[i + 1]! + px[i + 2]! > 40
  return lit ? canvas.toDataURL('image/jpeg', 0.72) : null
}

/**
 * What Program shows, once it has settled. Mid-fade it is two scenes at once,
 * which is a picture of neither.
 */
export async function programThumb(): Promise<string | null> {
  const comp = getCompositor()
  if (!comp) return null
  await sleep(500)
  for (let i = 0; i < 40 && comp.isTransitioning; i++) await sleep(100)
  await sleep(100)
  return comp.isTransitioning ? null : draw(comp.programCanvas, comp.programCanvas.width, comp.programCanvas.height)
}

/** One frame of a source that is not on Program. */
export async function sourceThumb(id: string): Promise<string | null> {
  const stream = getStream(id)
  if (!stream?.getVideoTracks().length) return null
  const video = document.createElement('video')
  video.muted = true
  video.srcObject = stream
  try {
    await Promise.race([video.play(), sleep(2000)])
    await sleep(300)
    return draw(video, video.videoWidth, video.videoHeight)
  } catch {
    return null
  } finally {
    video.srcObject = null
  }
}
