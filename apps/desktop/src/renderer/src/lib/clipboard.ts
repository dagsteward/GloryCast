/**
 * Copy text, wherever the app happens to be running.
 *
 * Inside Electron the web clipboard API is subject to a page permission and
 * to the window being focused, and when either is missing the call rejects —
 * which is how every copy button in the app came to do nothing at all. The
 * main process has a clipboard that answers to neither, so prefer it and
 * keep the web API for running the renderer in a plain browser.
 *
 * Returns whether the text actually reached the clipboard, so a caller can
 * tell the operator rather than showing a tick that means nothing.
 */
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false

  const bridge = (window as any).glorycast?.copyText
  if (typeof bridge === 'function') {
    try {
      if (await bridge(text)) return true
    } catch { /* fall through to the web API */ }
  }

  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch { /* fall through to the legacy path */ }

  try {
    const el = document.createElement('textarea')
    el.value = text
    el.setAttribute('readonly', '')
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(el)
    return ok
  } catch {
    return false
  }
}
