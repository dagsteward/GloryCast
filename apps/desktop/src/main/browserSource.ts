/**
 * A web page as a source.
 *
 * The page runs in a hidden window and the renderer captures that window
 * directly, picture and sound together. It used to render offscreen and copy
 * every frame through this process: measured on a 1080p60 YouTube video that
 * delivered 23 frames a second and starved the page until YouTube dropped
 * itself to 480p. Captured directly the same video stays at 1080p and arrives
 * at about twice the rate, because the frames never leave the GPU process.
 */
import { BrowserWindow, ipcMain } from 'electron'
import { resolveWebVideo, commandScript, STATE_SCRIPT, type WebVideoCommand } from './webVideo'

interface Source {
  win: BrowserWindow
  /** The window this page's events are reported to. */
  host: BrowserWindow
  /** Set for an online video: the poll that reports its player. */
  poll?: ReturnType<typeof setInterval>
  /** The first page is in place. Captured sooner, the capture can attach to
   *  the blank page that is about to be replaced. */
  ready: Promise<unknown>
}

const _sources = new Map<string, Source>()

/** The programme is never larger than this, so a larger page is only cost. */
const MAX_WIDTH = 1920
const MAX_HEIGHT = 1080

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.round(n)))
}

export function createBrowserSource(
  host: BrowserWindow,
  id: string,
  url: string,
  width: number,
  height: number,
  player = false,
): { ok: true } | { ok: false; error: string } {
  // The renderer only asks for an id it does not hold, so one that exists
  // here was left by a renderer that has since reloaded. Refusing it left
  // the restored card dead for the rest of the session.
  destroyBrowserSource(id)

  // Only http(s). A file:// or data: URL here would let a page reach the
  // user's disk through a field that looks like a browser address bar.
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { ok: false, error: 'That is not a valid web address.' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http and https addresses can be used as a browser source.' }
  }

  const w = clamp(width, 160, MAX_WIDTH)
  const h = clamp(height, 90, MAX_HEIGHT)

  const win = new BrowserWindow({
    width: w,
    height: h,
    show: false,
    frame: false,
    useContentSize: true,
    // A 1080p page on a laptop screen would otherwise be cut to fit it.
    enableLargerThanScreen: true,
    webPreferences: {
      // A browser source runs someone else's page. It gets no preload, no
      // Node, and its own session partition, so it cannot reach GloryCast's
      // IPC or share cookies with anything else the app loads.
      preload: undefined,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      partition: `browser-source-${id}`,
      backgroundThrottling: false,
    },
  })

  // Muted to the speakers only. The renderer captures the page's audio and
  // gives it a mixer channel, and capture is taken before this mute: played
  // here as well it would be heard twice, and could not be faded.
  win.webContents.setAudioMuted(true)
  // The page is someone else's, and a session with no handler allows
  // everything - including the camera and microphone in this room. The one
  // request let through is GloryCast's own capture of this page, which is
  // raised here but carries our origin rather than the page's.
  win.webContents.session.setPermissionRequestHandler((_wc, p, cb, details) => {
    const origin = (details as { securityOrigin?: string }).securityOrigin
    cb(p === 'mediaKeySystem'
      || (p === 'media' && !!origin && !host.isDestroyed() && host.webContents.getURL().startsWith(origin)))
  })
  win.webContents.session.setPermissionCheckHandler((_wc, p) => p === 'mediaKeySystem')

  win.webContents.on('did-fail-load', (_e, code, desc) => {
    if (host.isDestroyed()) return
    host.webContents.send('browser-source:error', { id, error: `${desc} (${code})` })
  })

  // A page that opens a window would otherwise spawn a real one on top of
  // the studio, which is the last thing an operator needs mid-service.
  // A target=_blank link used to go nowhere: the popup was denied and the
  // page sat there, which reads as a dead source. There is no second window
  // to show, so the link loads in this one instead - the behaviour of a
  // kiosk browser, and what an operator clicking a link actually wants.
  win.webContents.setWindowOpenHandler(({ url: next }) => {
    if (/^https?:\/\//i.test(next)) void win.webContents.loadURL(next)
    return { action: 'deny' }
  })

  // Where the page has got to, so the renderer's address bar can follow it
  // rather than showing whatever was first typed.
  const tellNav = (): void => {
    if (win.isDestroyed() || host.isDestroyed()) return
    host.webContents.send('browser-source:nav', {
      id,
      url: win.webContents.getURL(),
      title: win.webContents.getTitle(),
      canGoBack: win.webContents.canGoBack(),
      canGoForward: win.webContents.canGoForward(),
      loading: win.webContents.isLoading(),
    })
  }
  win.webContents.on('did-navigate', tellNav)
  win.webContents.on('did-navigate-in-page', tellNav)
  win.webContents.on('did-start-loading', tellNav)
  win.webContents.on('did-stop-loading', tellNav)

  const target = player ? resolveWebVideo(url) : { url }
  void win.loadURL(target.url, target.referrer ? { httpReferrer: target.referrer } : undefined)
    .catch(() => { /* reported by did-fail-load */ })
  const source: Source = {
    win, host,
    ready: new Promise<void>(done => {
      win.webContents.once('dom-ready', () => done())
      win.webContents.once('did-fail-load', () => done())
      setTimeout(done, 8000)
    }),
  }
  if (player) {
    source.poll = setInterval(() => {
      if (win.isDestroyed() || host.isDestroyed()) return
      win.webContents.executeJavaScript(STATE_SCRIPT, true)
        .then(state => { if (!host.isDestroyed()) host.webContents.send('browser-source:media', { id, ...state }) })
        .catch(() => { /* between pages */ })
    }, 500)
  }
  _sources.set(id, source)
  return { ok: true }
}

export function destroyBrowserSource(id: string): void {
  const s = _sources.get(id)
  if (!s) return
  clearInterval(s.poll)
  try { if (!s.win.isDestroyed()) s.win.destroy() } catch { /* already gone */ }
  _sources.delete(id)
}

/** Reload a page that has gone stale or errored, keeping the same source. */
export function reloadBrowserSource(id: string): void {
  const s = _sources.get(id)
  if (s && !s.win.isDestroyed()) s.win.webContents.reload()
}

export function destroyAllBrowserSources(): void {
  for (const id of [..._sources.keys()]) destroyBrowserSource(id)
}

export function registerBrowserSources(getHost: () => BrowserWindow | null): void {
  ipcMain.handle('browser-source:create',
    (_e, id: string, url: string, width: number, height: number, player?: boolean) => {
      const host = getHost()
      if (!host) return { ok: false, error: 'No window to render into.' }
      return createBrowserSource(host, id, url, width, height, player === true)
    })
  // Only the window that asked can redeem this, and only for ten seconds.
  ipcMain.handle('browser-source:capture-id', async (e, id: string) => {
    const s = _sources.get(id)
    await s?.ready
    return s && !s.win.isDestroyed() ? s.win.webContents.getMediaSourceId(e.sender) : null
  })
  ipcMain.handle('browser-source:media', (_e, id: string, cmd: WebVideoCommand) => {
    const s = _sources.get(id)
    if (s && !s.win.isDestroyed()) void s.win.webContents.executeJavaScript(commandScript(cmd), true).catch(() => {})
  })
  ipcMain.handle('browser-source:destroy', (_e, id: string) => { destroyBrowserSource(id) })
  ipcMain.handle('browser-source:reload', (_e, id: string) => { reloadBrowserSource(id) })
  ipcMain.handle('browser-source:input', (_e, id: string, event: unknown) => { sendBrowserSourceInput(id, event) })
  ipcMain.handle('browser-source:navigate', (_e, id: string, url: string) => { navigateBrowserSource(id, url) })
  ipcMain.handle('browser-source:history', (_e, id: string, dir: 'back' | 'forward') => { historyBrowserSource(id, dir) })
  ipcMain.handle('browser-source:scroll', (_e, id: string, dx: number, dy: number) => { scrollBrowserSource(id, dx, dy) })
}

/**
 * Send one input event to a browser source.
 *
 * The page's window is hidden, so nothing it draws is ever under the mouse -
 * which is why a browser source was a picture and not a page. The operator's
 * clicks and keystrokes happen on a canvas in the renderer, are turned into
 * page coordinates there, and arrive here to be replayed into the page.
 *
 * Shapes are not validated beyond the type, because Electron rejects a
 * malformed event itself and a throw here would take the IPC call down with
 * a stack trace rather than a failed click.
 */
export function sendBrowserSourceInput(id: string, event: unknown): void {
  const s = _sources.get(id)
  if (!s || s.win.isDestroyed() || !event || typeof event !== 'object') return
  try {
    s.win.webContents.sendInputEvent(event as Parameters<typeof s.win.webContents.sendInputEvent>[0])
  } catch { /* a malformed event is a dropped click, not a crash */ }
}

/** Point a browser source at another address. */
export function navigateBrowserSource(id: string, url: string): void {
  const s = _sources.get(id)
  if (!s || s.win.isDestroyed()) return
  const next = /^[a-z]+:\/\//i.test(url) ? url : `https://${url}`
  void s.win.webContents.loadURL(next).catch(() => { /* reported by did-fail-load */ })
}

/** Back, forward. Silently ignored when there is nowhere to go. */
export function historyBrowserSource(id: string, dir: 'back' | 'forward'): void {
  const s = _sources.get(id)
  if (!s || s.win.isDestroyed()) return
  // Electron 32 moved these onto webContents.navigationHistory; on 29 they
  // are still on webContents itself, and only the older pair exists here.
  const w = s.win.webContents
  if (dir === 'back' && w.canGoBack()) w.goBack()
  if (dir === 'forward' && w.canGoForward()) w.goForward()
}

/** Scroll the page, which a wheel event alone does not always reach. */
export function scrollBrowserSource(id: string, dx: number, dy: number): void {
  const s = _sources.get(id)
  if (!s || s.win.isDestroyed()) return
  void s.win.webContents.executeJavaScript(
    `window.scrollBy(${Number(dx) || 0}, ${Number(dy) || 0})`, true,
  ).catch(() => { /* a page that refuses to scroll is not an error */ })
}
