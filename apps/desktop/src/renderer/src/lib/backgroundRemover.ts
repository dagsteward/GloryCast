import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision'
import { getCompositor } from '../hooks/useCompositor'

/**
 * Removing a background with no green screen behind it.
 *
 * A segmentation model decides, per pixel, whether it is looking at a
 * person. That is the whole difference from the chroma key: the key needs
 * a controlled colour behind the subject, and most people streaming from a
 * spare room do not have one.
 *
 * The model and its runtime are served from the app itself, not Google's
 * CDN. A church hall's internet goes down on exactly the morning it
 * matters, and a feature that silently stops working offline is worse than
 * one that was never offered.
 */

export const SEGMENT_PREFIX = 'seg:'

/** The compositor id a source's cut-out is registered under. */
export function segmentedId(sourceId: string): string {
  return SEGMENT_PREFIX + sourceId
}

interface Runner {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  mask: HTMLCanvasElement
  maskCtx: CanvasRenderingContext2D
  video: HTMLVideoElement
  raf: number
  stopped: boolean
}

function blobUrl(bytes: Uint8Array, type: string): string {
  // The cast is the narrowing TypeScript cannot do for us: since 5.7 a plain
  // Uint8Array may be backed by a SharedArrayBuffer, which is not a BlobPart.
  // These bytes are read from the packaged wasm files, never shared memory.
  return URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }))
}

/**
 * The app's own bundled bytes, read through the main process where there
 * is one. Returns null in a plain browser, where the caller falls back on
 * fetching the same file by path.
 */
async function readAsset(rel: string): Promise<Uint8Array | null> {
  const bridge = (window as unknown as {
    glorycast?: { assets?: { read?: (p: string) => Promise<Uint8Array | null> } }
  }).glorycast
  if (!bridge?.assets?.read) return null
  try {
    const bytes = await bridge.assets.read(rel)
    return bytes ? new Uint8Array(bytes) : null
  } catch {
    return null
  }
}

let _segmenter: ImageSegmenter | null = null
let _loading: Promise<ImageSegmenter | null> | null = null
const _runners = new Map<string, Runner>()

async function segmenter(): Promise<ImageSegmenter | null> {
  if (_segmenter) return _segmenter
  if (_loading) return _loading
  _loading = (async () => {
    try {
      // Bytes over IPC, then blob URLs — not a path for the loader to
      // fetch. A packaged renderer runs from file://, where fetch() is
      // refused, so a path works perfectly against the dev server and
      // fails the moment the app is installed. Blobs behave the same in
      // both, and a browser build falls back to fetching the same files.
      const [wasmJs, wasmBin, model] = await Promise.all([
        readAsset('mediapipe/vision_wasm_internal.js'),
        readAsset('mediapipe/vision_wasm_internal.wasm'),
        readAsset('models/selfie_segmenter.tflite'),
      ])

      const missing = [
        wasmJs ? null : 'mediapipe/vision_wasm_internal.js',
        wasmBin ? null : 'mediapipe/vision_wasm_internal.wasm',
        model ? null : 'models/selfie_segmenter.tflite',
      ].filter(Boolean)
      if (missing.length) {
        // Not fatal on its own: a browser build has no asset bridge and falls
        // back to fetching the same files. In Electron it means they were
        // never packaged, and naming them is the difference between a
        // five-minute fix and another release that ships the same hole.
        console.warn('[background] bundled assets not found, falling back to fetch:', missing.join(', '))
      }

      const fileset = wasmJs && wasmBin
        ? {
            wasmLoaderPath: blobUrl(wasmJs, 'text/javascript'),
            wasmBinaryPath: blobUrl(wasmBin, 'application/wasm'),
          }
        : await FilesetResolver.forVisionTasks('./mediapipe')

      _segmenter = await ImageSegmenter.createFromOptions(fileset, {
        baseOptions: {
          ...(model
            ? { modelAssetBuffer: model }
            : { modelAssetPath: './models/selfie_segmenter.tflite' }),
          // The GPU path keeps the mask off the main thread. It falls back
          // on its own where WebGL is unavailable, which is the only case
          // that would otherwise drop frames on the programme.
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      })
      return _segmenter
    } catch (err) {
      // Said out loud. This used to swallow the error, and the caller reads a
      // null as "this machine cannot segment" and quietly falls back to a
      // chroma key on green — which does nothing at all in a room with no
      // green screen, so picking a backdrop appeared to be ignored with
      // nothing anywhere to say why. A missing model is a packaging fault and
      // has to look like one.
      console.error('[background] segmentation unavailable:', err)
      return null
    } finally {
      _loading = null
    }
  })()
  return _loading
}

/** True when the model is present and usable. */
export async function removalAvailable(): Promise<boolean> {
  return (await segmenter()) !== null
}

/**
 * Begin cutting a source out of its background.
 *
 * The cut-out is registered as a source of its own rather than replacing
 * the camera, so the original is still there for a multiview tile, and
 * turning the effect off is a change of which texture a layer samples
 * rather than a teardown of the camera itself.
 */
export async function startRemoval(sourceId: string, video: HTMLVideoElement): Promise<boolean> {
  if (_runners.has(sourceId)) return true
  const seg = await segmenter()
  const compositor = getCompositor()
  if (!seg || !compositor) return false

  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  const mask = document.createElement('canvas')
  const maskCtx = mask.getContext('2d')
  if (!ctx || !maskCtx) return false

  const runner: Runner = { canvas, ctx, mask, maskCtx, video, raf: 0, stopped: false }
  _runners.set(sourceId, runner)
  compositor.registerSource(segmentedId(sourceId), canvas)

  const draw = () => {
    if (runner.stopped) return
    runner.raf = requestAnimationFrame(draw)
    const w = video.videoWidth, h = video.videoHeight
    if (!w || !h || video.readyState < 2) return
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }

    try {
      const result = seg.segmentForVideo(video, performance.now())
      const conf = result.confidenceMasks?.[0]
      if (!conf) { result.close(); return }
      const mw = conf.width, mh = conf.height
      const values = conf.getAsFloat32Array()

      if (mask.width !== mw || mask.height !== mh) { mask.width = mw; mask.height = mh }
      const img = maskCtx.createImageData(mw, mh)
      for (let i = 0; i < values.length; i++) {
        const a = values[i] * 255
        const o = i * 4
        img.data[o] = 255; img.data[o + 1] = 255; img.data[o + 2] = 255
        img.data[o + 3] = a
      }
      maskCtx.putImageData(img, 0, 0)
      result.close()

      // Keep only what the mask says is the subject. Scaling a small mask
      // up through drawImage is done by the GPU and softens the edge as it
      // goes, which is what stops hair looking cut out with scissors —
      // doing the same per pixel in JS at 1080p would not hold 30fps.
      ctx.globalCompositeOperation = 'source-over'
      ctx.clearRect(0, 0, w, h)
      ctx.drawImage(video, 0, 0, w, h)
      ctx.globalCompositeOperation = 'destination-in'
      ctx.drawImage(mask, 0, 0, w, h)
      ctx.globalCompositeOperation = 'source-over'
    } catch {
      // A dropped frame is not worth taking the programme down for.
    }
  }
  runner.raf = requestAnimationFrame(draw)
  return true
}

export function stopRemoval(sourceId: string): void {
  const runner = _runners.get(sourceId)
  if (!runner) return
  runner.stopped = true
  cancelAnimationFrame(runner.raf)
  getCompositor()?.unregisterSource(segmentedId(sourceId))
  _runners.delete(sourceId)
}

export function isRemoving(sourceId: string): boolean {
  return _runners.has(sourceId)
}
