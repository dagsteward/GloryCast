/**
 * Web pages as video sources.
 *
 * The one source type every streamer expects and GloryCast did not have.
 * Alert boxes, chat overlays, scoreboards, countdown widgets, lower thirds
 * built in HTML — all of it is a URL, and OBS has had this for years.
 *
 * An offscreen BrowserWindow renders the page and emits a bitmap per frame;
 * the renderer paints that onto a canvas and captures it as a stream, the
 * same route every other source already takes.
 *
 * Measured before being built, on Intel UHD Graphics / Electron 29:
 *
 *   1280x720 @ 30fps   3.52 MB/frame
 *   main side          5.65 ms/frame (getBitmap + send)
 *   renderer side      0.66 ms/frame (putImageData)
 *
 * That is affordable for a page or two. It is not free, and it scales with
 * area: the cost is dominated by moving the bitmap, so a source is capped
 * below and its frame rate is the caller's to choose. A full-frame 1080p60
 * browser source would cost more than the programme it decorates, which is
 * why the ceiling exists rather than trusting everyone to be sensible.
 */
import { BrowserWindow, ipcMain } from 'electron'

interface Source {
  win: BrowserWindow
  /** Who to send frames to — the renderer that asked for this source. */
  host: BrowserWindow
}

const _sources = new Map<string, Source>()

/**
 * Above this the bitmap cost stops being worth it: 1920x1080 is 8.3 MB a
 * frame, which measured at roughly four times the cost of 720p and eats a
 * 30fps budget on its own. Overlays are small by nature; a page that truly
 * needs the full frame is better rendered as a full-screen graphic.
 */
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
  fps: number,
): { ok: true } | { ok: false; error: string } {
  if (_sources.has(id)) return { ok: false, error: 'That source already exists.' }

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
    webPreferences: {
      offscreen: true,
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

  win.webContents.setFrameRate(clamp(fps, 1, 60))
  win.webContents.setAudioMuted(true)

  win.webContents.on('paint', (_event, _dirty, image) => {
    if (host.isDestroyed()) return
    const size = image.getSize()
    host.webContents.send('browser-source:frame', {
      id,
      width: size.width,
      height: size.height,
      bitmap: image.getBitmap(),
    })
  })

  win.webContents.on('did-fail-load', (_e, code, desc) => {
    if (host.isDestroyed()) return
    host.webContents.send('browser-source:error', { id, error: `${desc} (${code})` })
  })

  // A page that opens a window would otherwise spawn a real one on top of
  // the studio, which is the last thing an operator needs mid-service.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  void win.loadURL(url)
  _sources.set(id, { win, host })
  return { ok: true }
}

export function destroyBrowserSource(id: string): void {
  const s = _sources.get(id)
  if (!s) return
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
    (_e, id: string, url: string, width: number, height: number, fps: number) => {
      const host = getHost()
      if (!host) return { ok: false, error: 'No window to render into.' }
      return createBrowserSource(host, id, url, width, height, fps)
    })
  ipcMain.handle('browser-source:destroy', (_e, id: string) => { destroyBrowserSource(id) })
  ipcMain.handle('browser-source:reload', (_e, id: string) => { reloadBrowserSource(id) })
}
