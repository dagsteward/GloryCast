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
import * as pdfjs from 'pdfjs-dist'

// The worker ships with the package. Pointing at the bundled copy rather than
// a CDN keeps a deck working on a church network with no internet.
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url,
).toString()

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
  const doc = await pdfjs.getDocument({ data }).promise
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

  const deck: Deck = {
    id, canvas, pages: doc.numPages, page: 1, name,
    show: async (page: number) => {
      const n = Math.max(1, Math.min(doc.numPages, Math.round(page)))
      const pg = await doc.getPage(n)
      const vp = pg.getViewport({ scale: canvas.height / pg.getViewport({ scale: 1 }).height })
      // A slide with transparency would otherwise show the one before it
      // through its gaps, which looks like a rendering fault on air.
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      await pg.render({ canvas, canvasContext: ctx, viewport: vp }).promise
      deck.page = n
    },
    destroy: () => {
      _decks.delete(id)
      void doc.cleanup()
    },
  }

  _decks.set(id, deck)
  await deck.show(1)
  return deck
}
