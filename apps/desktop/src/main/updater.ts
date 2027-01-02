import path from 'node:path'
import { app, ipcMain, net, shell, type BrowserWindow } from 'electron'
import { autoUpdater } from 'electron-updater'
import { API_BASE_URL } from './config'
import { anythingEncoding } from './encoder'
import { downloadDmg, pickDmg, type ReleaseFile } from './macUpdate'

// ─────────────────────────────────────────────────────────────────────────────
// Updates.
//
// electron-updater has been a dependency since the app was scaffolded and
// nothing ever called it, so every copy of GloryCast stayed on whatever
// version it was installed with. That matters more here than in most products
// because the licence is perpetual and updates are what the renewal buys: a
// renewal you cannot deliver is not a product, it is a promise.
//
// Two decisions shape everything below.
//
// Nothing is downloaded or installed without the operator saying so. This is
// a live production tool. An update that restarts the app, or even pops a
// modal, during a Sunday service is far worse than being a version behind —
// so autoDownload is off, installation waits for a quit the operator chose,
// and a check is refused outright while anything is going to air.
//
// The feed is this product's own API rather than GitHub directly. GitHub's
// provider cannot read releases from a private repository without a token,
// and a token shipped inside a desktop app is a token anybody can extract.
// The API already proxies release downloads for the website, so pointing the
// updater at the same place means going private changes nothing here.
// ─────────────────────────────────────────────────────────────────────────────

export type UpdateState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'available'; version: string; notes: string }
  | { status: 'downloading'; percent: number; transferredMb: number; totalMb: number }
  /** `manual`: the installer opens and the operator drags it across (macOS). */
  | { status: 'ready'; version: string; manual?: boolean }
  | { status: 'current'; version: string }
  | { status: 'busy'; detail: string }
  | { status: 'error'; detail: string }

let _state: UpdateState = { status: 'idle' }
let _send: (s: UpdateState) => void = () => {}

/** macOS only: what the release offers, and the installer once it is here. */
let _files: ReleaseFile[] = []
let _dmg: string | null = null

function setState(next: UpdateState): void {
  _state = next
  _send(next)
}

/**
 * electron-updater refuses to run from a dev tree, which would make the whole
 * feature untestable without packaging. Saying so plainly beats a silent
 * no-op that looks like a broken server.
 */
function packaged(): boolean {
  return app.isPackaged
}

/**
 * Turn an updater error into something an operator can act on.
 *
 * The common case is not a fault at all: GitHub's "latest release" ignores
 * drafts, so until a release is published the feed legitimately has nothing
 * and electron-updater reports a 404. Showing that raw reads as a broken
 * server rather than "no release yet", and it would be the very first thing
 * anyone clicking this sees.
 */
function explain(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  // Network first: ENOTFOUND is a DNS failure, and it also contains "not
  // found", so testing for a missing release before a missing server reports
  // an outage as "no release yet".
  if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|network error/i.test(raw)) {
    return 'Could not reach the update server. Check the connection and try again.'
  }
  if (/\b404\b|not found|Cannot find/i.test(raw)) {
    return 'No published release to update to yet.'
  }
  // Worth saying plainly rather than passing through: a mismatch means the
  // download was corrupted or altered, and installing it would be the wrong
  // thing to do.
  if (/checksum|sha512|signature/i.test(raw)) {
    return 'The downloaded update failed its integrity check and was not installed. Try again.'
  }
  return raw
}

export function registerUpdater(getWindow: () => BrowserWindow | null): void {
  _send = (s: UpdateState) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send('update:state', s)
  }

  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  // Default is the npm "latest" channel; a prerelease should never reach
  // someone who installed a stable build.
  autoUpdater.allowPrerelease = false
  const feed = `${API_BASE_URL.replace(/\/$/, '')}/updates`
  autoUpdater.setFeedURL({ provider: 'generic', url: feed })

  autoUpdater.on('error', err => setState({ status: 'error', detail: explain(err) }))

  autoUpdater.on('update-available', info => {
    // Already downloaded and waiting: a routine check must not undo that.
    if (_dmg && _state.status === 'ready' && _state.version === info.version) return
    _files = info.files
    setState({
      status: 'available',
      version: info.version,
      // releaseNotes can be a string, an array of objects, or absent.
      notes: typeof info.releaseNotes === 'string' ? info.releaseNotes : '',
    })
  })

  autoUpdater.on('update-not-available', () =>
    setState({ status: 'current', version: app.getVersion() }))

  autoUpdater.on('download-progress', p =>
    setState({
      status: 'downloading',
      percent: Math.round(p.percent),
      transferredMb: p.transferred / 1048576,
      totalMb: p.total / 1048576,
    }))

  autoUpdater.on('update-downloaded', info =>
    setState({ status: 'ready', version: info.version }))

  ipcMain.handle('update:state', () => _state)
  ipcMain.handle('update:version', () => app.getVersion())

  // Check without being asked.
  //
  // Until 1.0.2 the only way to discover an update was to open Settings and
  // press the button, so an operator had no way of learning that the release
  // which fixed streaming even existed. A broadcast tool that cannot tell you
  // it is broken is worse than one with no updater at all.
  //
  // Still never downloads on its own: autoDownload is off, so this only moves
  // the state to "available" and the operator decides. It also refuses while
  // anything is encoding, so a check can never disturb a service in progress.
  const FIRST_CHECK_MS = 25_000          // let the window settle before any network work
  const EVERY_MS = 6 * 60 * 60 * 1000    // and periodically, for a machine left running

  const checkQuietly = async () => {
    if (!packaged() || anythingEncoding() || _state.status === 'downloading') return
    // Nothing is shown for a routine check that finds nothing: the operator
    // did not ask, so silence is the correct outcome.
    try { await autoUpdater.checkForUpdates() } catch { /* offline is normal */ }
  }

  const first = setTimeout(checkQuietly, FIRST_CHECK_MS)
  const repeat = setInterval(checkQuietly, EVERY_MS)
  app.once('before-quit', () => { clearTimeout(first); clearInterval(repeat) })

  ipcMain.handle('update:check', async () => {
    if (!packaged()) {
      setState({ status: 'busy', detail: 'Updates only work in an installed copy, not a development build.' })
      return _state
    }
    if (anythingEncoding()) {
      setState({ status: 'busy', detail: 'Not while you are on air. Check again once the stream has stopped.' })
      return _state
    }
    setState({ status: 'checking' })
    try {
      await autoUpdater.checkForUpdates()
    } catch (err) {
      setState({ status: 'error', detail: explain(err) })
    }
    return _state
  })

  ipcMain.handle('update:download', async () => {
    if (_state.status !== 'available') {
      return { ok: false as const, error: 'No update is waiting to be downloaded.' }
    }
    if (anythingEncoding()) {
      return { ok: false as const, error: 'Not while you are on air.' }
    }
    const { version } = _state
    try {
      if (process.platform === 'darwin') {
        // An Intel copy on an Apple-chip Mac is running translated: offer the
        // native one.
        const dmg = pickDmg(_files, process.arch === 'arm64' || app.runningUnderARM64Translation)
        if (!dmg) throw new Error('This release has no installer for this Mac. Get it from the GloryCast website.')
        const report = (done: number, total: number) => setState({
          status: 'downloading',
          percent: total ? Math.min(100, Math.round(done / total * 100)) : 0,
          transferredMb: done / 1048576,
          totalMb: total / 1048576,
        })
        report(0, dmg.size ?? 0)
        _dmg = await downloadDmg(dmg, feed, path.join(app.getPath('userData'), 'update'), report, url => net.fetch(url))
        setState({ status: 'ready', version, manual: true })
      } else {
        await autoUpdater.downloadUpdate()
      }
      return { ok: true as const }
    } catch (err) {
      const detail = explain(err)
      setState({ status: 'error', detail })
      return { ok: false as const, error: detail }
    }
  })

  /**
   * Quit and install.
   *
   * Guarded even here: the renderer should not offer this mid-stream, but a
   * stray click must not take a service off air either.
   */
  ipcMain.handle('update:install', async () => {
    if (_state.status !== 'ready') {
      return { ok: false as const, error: 'No update has finished downloading yet.' }
    }
    if (anythingEncoding()) {
      return { ok: false as const, error: 'Stop the stream before restarting to update.' }
    }
    if (process.platform === 'darwin') {
      const problem = _dmg ? await shell.openPath(_dmg) : 'The installer is no longer there. Check for updates again.'
      if (problem) {
        setState({ status: 'error', detail: problem })
        return { ok: false as const, error: problem }
      }
      // A running app cannot be replaced. Long enough for the installer
      // window to appear first, so GloryCast does not seem to have crashed.
      setTimeout(() => app.quit(), 2000)
      return { ok: true as const }
    }
    // isSilent false so the installer is visible; isForceRunAfter true so the
    // operator gets the app back rather than a closed window.
    setImmediate(() => autoUpdater.quitAndInstall(false, true))
    return { ok: true as const }
  })
}
