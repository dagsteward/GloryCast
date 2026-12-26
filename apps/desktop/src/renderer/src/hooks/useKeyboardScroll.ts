import { useEffect } from 'react'

/**
 * Keyboard scrolling for the page area.
 *
 * The shell holds every page inside an overflow-hidden <main>, so the
 * element that actually scrolls is a div the page itself owns. Nothing in
 * that arrangement is focusable and the document is pinned at
 * overflow: hidden, which means Page Down, Home, End and the arrow keys did
 * nothing at all, anywhere in the app. The wheel was the only way to move a
 * page, and over a panel with its own list it does not reach the page
 * behind it. That is the whole of "difficult to scroll up and down".
 *
 * The scroller is found rather than declared, so pages stay free to own
 * their own layout — which several of them need, Production most of all.
 */

const PAGE_OVERLAP = 60   // keep a little context when paging, as readers expect
const LINE = 64           // a comfortable arrow-key step

function isTyping(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null
  if (!node || !node.tagName) return false
  const tag = node.tagName.toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || node.isContentEditable
}

/** The tallest overflowing element under <main> — the page's own scroller. */
function findScroller(): HTMLElement | null {
  const main = document.querySelector('main')
  if (!main) return null
  let best: HTMLElement | null = null
  for (const el of Array.from(main.querySelectorAll<HTMLElement>('*'))) {
    if (el.scrollHeight <= el.clientHeight + 4) continue
    const oy = getComputedStyle(el).overflowY
    if (oy !== 'auto' && oy !== 'scroll') continue
    if (!best || el.clientHeight > best.clientHeight) best = el
  }
  return best
}

export function useKeyboardScroll(): void {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // Never steal a key from a field, and never from a shortcut.
      if (isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return

      const keys = ['PageDown', 'PageUp', 'Home', 'End', 'ArrowDown', 'ArrowUp', ' ']
      if (!keys.includes(e.key)) return

      const el = findScroller()
      if (!el) return

      // A page of content, less a strip of overlap so the eye keeps its place.
      const page = Math.max(120, el.clientHeight - PAGE_OVERLAP)

      let delta: number | null = null
      let absolute: number | null = null
      switch (e.key) {
        case 'PageDown': delta = page; break
        case ' ':        delta = e.shiftKey ? -page : page; break
        case 'PageUp':   delta = -page; break
        case 'ArrowDown': delta = LINE; break
        case 'ArrowUp':   delta = -LINE; break
        case 'Home':     absolute = 0; break
        case 'End':      absolute = el.scrollHeight; break
      }

      if (absolute !== null) {
        e.preventDefault()
        el.scrollTo({ top: absolute, behavior: 'smooth' })
        return
      }
      if (delta !== null) {
        // Only claim the key when there is somewhere to go, so a page that
        // does not overflow leaves the arrows to whatever else wants them.
        const atTop = el.scrollTop <= 0 && delta < 0
        const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 1 && delta > 0
        if (atTop || atEnd) return
        e.preventDefault()
        el.scrollBy({ top: delta, behavior: 'smooth' })
      }
    }

    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
