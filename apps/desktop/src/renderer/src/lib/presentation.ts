/**
 * Slides as a source.
 *
 * A presenter's deck used to reach the stream one of two ways: share the
 * screen that PowerPoint is on, which puts the presenter's notes, taskbar and
 * mouse at risk of going to air, or export every slide as an image and add
 * them one by one. Neither is a deck.
 *
 * A presentation source renders a PDF page onto a canvas and captures that
 * canvas as a stream, so the deck behaves like any other input: it can be on
 * programme, in a layout box, keyed, or on the vertical feed. Slide changes
 * repaint the canvas, so the stream follows without the source being torn
 * down and rebuilt.
 *
 * PDF is the format because it is the only one a renderer can draw without a
 * copy of Office. PowerPoint files are converted to PDF on import where a
 * converter exists on the machine; where none does, the operator is told to
 * export, rather than being handed a source that silently shows nothing.
 */
// The legacy build, not the modern one. pdf.js's modern entry point uses
// top-level await, which this project's build target rejects outright, and
// the legacy build is compiled for older engines - which is exactly what
// Electron 29 is.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'

// The worker ships with the package, so a deck works on a church network
// with no internet - a CDN would be one more thing to fail on a Sunday.
//
// It is imported as a worker rather than pointed at by URL. A URL built with
// `new URL('pdfjs-dist/...', import.meta.url)` does not resolve a bare
// package specifier at runtime, so the worker 404s - and pdf.js does not
// report that, it simply waits. getDocument() never settles, the source is
// never added, and nothing anywhere says why. This form is resolved by the
// bundler, in development and in a build alike.
// `?url` rather than `?worker`: pdf.js 6 ships an ES module worker, and
// Vite's `?worker` builds a classic one, which fails to start. pdf.js does
// not report a worker that never starts - it simply waits - so this showed
// up as getDocument() never settling.
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

export interface Deck {
  id: string
  canvas: HTMLCanvasElement
  pages: number
  page: number
  name: string
  /** Draw a page. Out-of-range pages are clamped, not an error. */
  show: (page: number) => Promise<void>
  destroy: () => void
}

const _decks = new Map<string, Deck>()

export function getDeck(id: string): Deck | undefined { return _decks.get(id) }
export function allDecks(): Deck[] { return [..._decks.values()] }

/**
 * Open a PDF and render its first page.
 *
 * The canvas is sized to the first page at a fixed height, so a deck in
 * portrait and a deck in widescreen both arrive at a sensible resolution
 * rather than one being rendered at thumbnail size.
 */
export async function openDeck(id: string, data: ArrayBuffer, name: string): Promise<Deck> {
  // A deadline, because the failure mode above is silence rather than an
  // error: without one, a broken worker leaves the operator watching a
  // button that never comes back. Twenty seconds is far longer than any
  // deck needs and short enough to still be an answer.
  const task = pdfjs.getDocument({ data })
  let late: ReturnType<typeof setTimeout> | undefined
  const doc = await Promise.race([
    task.promise.finally(() => clearTimeout(late)),
    new Promise<never>((_, reject) => {
      // Cleared the moment the document arrives. Left running, it destroys
      // the task twenty seconds later - in the middle of whatever page the
      // operator is on - and the deck dies mid-service with "rendering
      // cancelled" and no cause in sight.
      late = setTimeout(() => {
        void task.destroy()
        reject(new Error('The PDF renderer did not respond.'))
      }, 20_000)
    }),
  ])
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('No 2D context for the deck')

  const first = await doc.getPage(1)
  const base = first.getViewport({ scale: 1 })
  // 1080 tall is enough for a 1080p programme and cheap enough to repaint.
  const scale = 1080 / base.height
  const v = first.getViewport({ scale })
  canvas.width = Math.round(v.width)
  canvas.height = Math.round(v.height)

  let inFlight: pdfjs.RenderTask | null = null

  // A deck paints once per slide, and a canvas stream only emits a frame
  // when the canvas changes. Any output that attaches after that paint -
  // the vertical feed, an NDI sender, a recording started mid-service -
  // therefore never receives one, and shows black while programme shows
  // the slide. It looks like the output is broken; it is simply waiting
  // for a frame that will not come until the operator changes slide.
  //
  // So the current page is held as a bitmap and blitted back a few times a
  // second. It is the same picture every time - the cost is one GPU blit,
  // not a re-render of the PDF - and it keeps the stream alive for whoever
  // attaches next.
  let snap: ImageBitmap | null = null
  let beat: ReturnType<typeof setInterval> | undefined
  const keepAlive = (): void => {
    clearInterval(beat)
    beat = setInterval(() => { if (snap) ctx.drawImage(snap, 0, 0) }, 250)
  }

  const deck: Deck = {
    id, canvas, pages: doc.numPages, page: 1, name,
    show: async (page: number) => {
      const n = Math.max(1, Math.min(doc.numPages, Math.round(page)))

      // One render at a time. A canvas can only be drawn by one RenderTask,
      // and pdf.js answers a second one by cancelling the first - so an
      // operator pressing Next twice quickly would lose the slide rather
      // than skip one. Each call cancels the render it supersedes on purpose
      // and waits for it to finish unwinding before starting its own.
      if (inFlight) {
        inFlight.cancel()
        await inFlight.promise.catch(() => {})
      }

      const pg = await doc.getPage(n)
      const vp = pg.getViewport({ scale: canvas.height / pg.getViewport({ scale: 1 }).height })
      // A slide with transparency would otherwise show the one before it
      // through its gaps, which looks like a rendering fault on air.
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      // `canvas` as a render parameter arrived in pdf.js 5; this is pinned
      // to 4.0.379, which takes the context alone. The pin is deliberate:
      // pdf.js 4.6 and later call Promise.try, which needs Chrome 128, and
      // Electron 29 ships Chromium 122 - so a newer pdf.js throws inside its
      // own worker, where nothing surfaces and getDocument simply hangs.
      const job = pg.render({ canvasContext: ctx, viewport: vp })
      inFlight = job
      try {
        await job.promise
      } finally {
        if (inFlight === job) inFlight = null
      }
      snap?.close()
      snap = await createImageBitmap(canvas)
      keepAlive()
      deck.page = n
    },
    destroy: () => {
      clearInterval(beat)
      snap?.close()
      snap = null
      _decks.delete(id)
      void doc.cleanup()
    },
  }

  _decks.set(id, deck)
  await deck.show(1)
  return deck
}
