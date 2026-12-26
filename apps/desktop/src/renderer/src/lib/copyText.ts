/**
 * Put text on the clipboard, from wherever the app happens to be running.
 *
 * Three routes, because no single one covers the places this app runs.
 * The main process is tried first: it owns the real system clipboard and
 * needs no permission and no secure context, which is what makes it the
 * only route that works in a packaged build served from file://.
 */
export async function copyText(text: string): Promise<boolean> {
  const value = String(text ?? '')
  if (!value) return false

  // 1. Electron's own clipboard.
  const bridge = (window as unknown as {
    glorycast?: { copyText?: (t: string) => Promise<boolean> }
  }).glorycast
  if (bridge?.copyText) {
    try {
      if (await bridge.copyText(value)) return true
    } catch { /* fall through to the web routes */ }
  }

  // 2. The async clipboard API. Needs a secure context, which file:// is
  // not, so this is really the browser build's route.
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value)
      return true
    } catch { /* permission refused, or not a secure context */ }
  }

  // 3. The deprecated route, which still works where the other two are
  // refused. Kept because the alternative is a copy button that silently
  // does nothing, and the operator has no idea the link was never taken.
  try {
    const area = document.createElement('textarea')
    area.value = value
    area.setAttribute('readonly', '')
    // Off-screen rather than hidden: a display:none element cannot be
    // selected, so the copy would quietly take nothing.
    area.style.cssText = 'position:fixed;top:-1000px;left:-1000px;opacity:0'
    document.body.appendChild(area)
    area.select()
    area.setSelectionRange(0, value.length)
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}
