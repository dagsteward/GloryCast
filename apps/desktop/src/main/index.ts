import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { app, BrowserWindow, ipcMain, screen, shell, Menu, session, desktopCapturer, clipboard } from 'electron'
import { join } from 'path'
import { createIPCHandlers } from './ipc-handlers'
import { createWindowManager } from './window-manager'
import { registerSystemStats } from './system-stats'
import { registerEncoder, shutdownEncoder } from './encoder'
import { registerClips } from './clips'
import { registerRecordings } from './recordings'
import { registerAssets } from './assets'
import { registerNdi } from './ndi'
import { registerNdiReceive, stopAllNdiReceivers } from './ndiReceive'
import { registerNdiSend, stopAllNdiSenders } from './ndiSend'
import { registerBrowserSources, destroyAllBrowserSources } from './browserSource'
import { registerPresentation } from './presentation'
import { registerVirtualInput } from './virtualInput'
import { registerWhisper, shutdownWhisperServer } from './whisper'
import { registerLicensing } from './licensing'
import { registerBible } from './bible'
import { registerMediaLibrary, registerMediaScheme } from './mediaLibrary'
import { registerBibleApi } from './bibleApi'
import { API_BASE_URL } from './config'
import { registerCalls } from './calls'
import { registerUpdater } from './updater'
import { AppStore } from './store'

// The Vite dev server legitimately needs 'unsafe-eval', which always triggers
// Electron's dev-only "Insecure Content-Security-Policy" console warning. A
// strict CSP is enforced for the packaged build (see bootstrap), so silence the
// noisy dev warning here. (This flag has no effect on packaged apps.)
if (process.env.NODE_ENV === 'development') {
  process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true'
}

// __dirname is dist/main → DIST is the dist/ root (holds renderer/index.html).
process.env.DIST = join(__dirname, '..')
process.env.VITE_PUBLIC = app.isPackaged
  ? process.env.DIST
  : join(process.env.DIST, '../public')

/**
 * The window icon, which Windows and Linux use for the title bar, the task
 * switcher and the taskbar while the app runs unpackaged. Both layouts are
 * tried rather than assumed: in development the file sits in public/, and a
 * packaged build has it where Vite copied it. Left unset if neither exists,
 * because an icon path that points at nothing makes Electron fall back to its
 * own logo without saying so.
 */
const windowIcon = [
  join(process.env.VITE_PUBLIC!, 'icon.png'),
  join(process.env.DIST!, 'renderer', 'icon.png'),
].find((p) => existsSync(p))

// In development, always load the live Vite dev server so the window never
// serves stale hashed bundles from a previous `vite build`. Falls back to the
// explicit env var, then to a sensible default dev port.
const DEV_SERVER_URL =
  process.env.VITE_DEV_SERVER_URL ||
  (process.env.NODE_ENV === 'development' ? 'http://localhost:5173/' : '')

let mainWindow: BrowserWindow | null = null
let stageDisplayWindow: BrowserWindow | null = null
let confidenceMonitorWindow: BrowserWindow | null = null

// The stage display is a separate renderer process with no shared JS memory,
// so the only way it learns what's actually live is this relayed payload.
// Cached so a stage window opened mid-service (or reopened after a crash)
// shows current state immediately instead of sitting blank until the next
// update fires.
let lastStagePayload: unknown = null

let bibleDisplayWindow: BrowserWindow | null = null
let lastBiblePayload: unknown = null

/**
 * Open (or focus) the congregation-facing scripture window.
 *
 * Prefers a second display so it lands on the projector, but deliberately
 * still opens on a single-monitor machine — an operator setting up before the
 * projector is plugged in must be able to see and position it.
 */
function openBibleDisplay(): BrowserWindow {
  if (bibleDisplayWindow && !bibleDisplayWindow.isDestroyed()) {
    bibleDisplayWindow.focus()
    return bibleDisplayWindow
  }

  const second = screen.getAllDisplays().find(d => d.id !== screen.getPrimaryDisplay().id)

  bibleDisplayWindow = new BrowserWindow({
    x: second?.bounds.x ?? undefined,
    y: second?.bounds.y ?? undefined,
    width: second?.bounds.width ?? 1280,
    height: second?.bounds.height ?? 720,
    backgroundColor: '#000000',
    title: 'GloryCast — Scripture Display',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // Chromium throttles unfocused windows to ~1Hz. This one is never
      // focused during a service, and a throttled projector output would drop
      // transitions on the congregation's screen.
      backgroundThrottling: false,
    },
    fullscreen: !!second,
    show: false,
  })

  if (DEV_SERVER_URL) {
    bibleDisplayWindow.loadURL(`${DEV_SERVER_URL}#/bible-display`)
  } else {
    bibleDisplayWindow.loadFile(join(process.env.DIST!, 'renderer/index.html'), { hash: 'bible-display' })
  }

  bibleDisplayWindow.once('ready-to-show', () => {
    bibleDisplayWindow?.show()
    if (lastBiblePayload !== null) {
      bibleDisplayWindow?.webContents.send('bible:display', lastBiblePayload)
    }
  })

  bibleDisplayWindow.on('closed', () => { bibleDisplayWindow = null })
  return bibleDisplayWindow
}

const store = new AppStore()
const windowManager = createWindowManager()

function createMainWindow(): BrowserWindow {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize

  mainWindow = new BrowserWindow({
    width: Math.min(1920, width),
    height: Math.min(1080, height),
    minWidth: 1280,
    minHeight: 720,
    backgroundColor: '#0a0a0f',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
      // Chromium suspends rAF and clamps timers to ~1Hz in backgrounded
      // windows. For a live switcher that would freeze program output the
      // moment the operator minimises the window or moves to another desktop —
      // the stream must keep running regardless of what has focus.
      backgroundThrottling: false,
    },
    frame: process.platform !== 'darwin',
    show: false,
    ...(windowIcon ? { icon: windowIcon } : {}),
  })

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
    if (process.env.NODE_ENV === 'development') {
      mainWindow?.webContents.openDevTools({ mode: 'detach' })
    }
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  if (DEV_SERVER_URL) {
    mainWindow.loadURL(DEV_SERVER_URL)
  } else {
    mainWindow.loadFile(join(process.env.DIST!, 'renderer/index.html'))
  }

  return mainWindow
}

function createStageDisplay(): BrowserWindow {
  const primary = screen.getPrimaryDisplay()
  const secondDisplay = screen.getAllDisplays().find(d => d.id !== primary.id)

  // With a second monitor this is a fullscreen projection: no title bar, no
  // taskbar entry, nothing of the app's chrome in front of the stage.
  //
  // With only one monitor the same settings were a trap. The window opened at
  // 0,0 at full desktop size, so it covered the entire application, and it had
  // neither a title bar to drag nor a taskbar entry to find — the operator
  // clicked "Open Stage Display" and lost their studio behind a black
  // rectangle with no way back. On a single screen it is therefore an ordinary
  // movable window, inset from the corner so it is plainly a separate thing.
  const bounds = secondDisplay
    ? secondDisplay.bounds
    : (() => {
        const { x, y, width, height } = primary.workArea
        const w = Math.round(width * 0.6)
        const h = Math.round(height * 0.6)
        return { x: x + width - w - 40, y: y + height - h - 40, width: w, height: h }
      })()

  stageDisplayWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    backgroundColor: '#000000',
    title: 'GloryCast — Stage Display',
    titleBarStyle: secondDisplay ? 'hidden' : 'default',
    frame: !secondDisplay,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // The stage display lives on a second monitor and is never focused —
      // without this it would render at 1Hz for the entire service.
      backgroundThrottling: false,
    },
    fullscreen: !!secondDisplay,
    show: false,
    // Always findable when it is not a fullscreen projection.
    skipTaskbar: !!secondDisplay,
  })

  // Escape always closes it, on either layout. A projection with no chrome
  // needs one keystroke that is guaranteed to work.
  stageDisplayWindow.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') closeStageDisplay()
  })

  if (DEV_SERVER_URL) {
    stageDisplayWindow.loadURL(`${DEV_SERVER_URL}#/stage-display`)
  } else {
    stageDisplayWindow.loadFile(join(process.env.DIST!, 'renderer/index.html'), {
      hash: 'stage-display',
    })
  }

  stageDisplayWindow.once('ready-to-show', () => {
    stageDisplayWindow?.show()
    // Replay the last known state so a window opened mid-service isn't blank.
    if (lastStagePayload !== null) stageDisplayWindow?.webContents.send('stage:update', lastStagePayload)
  })
  return stageDisplayWindow
}

// A privileged scheme must be declared before the app is ready; afterwards
// the call is ignored and gcmedia:// loses streaming and range support.
registerMediaScheme()

async function bootstrap() {
  await app.whenReady()

  // Grant camera, microphone, and screen-capture permissions automatically.
  // Without this handler Electron denies all getUserMedia / getDisplayMedia calls.
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    // Copying is something the operator asked for by pressing a button, and
    // writing to their own clipboard exposes nothing. Left out, every copy
    // button in the app failed silently.
    const allowed = ['media', 'display-capture', 'mediaKeySystem',
                     'clipboard-sanitized-write', 'clipboard-read']
    callback(allowed.includes(permission))
  })
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    const allowed = ['media', 'display-capture', 'mediaKeySystem',
                     'clipboard-sanitized-write', 'clipboard-read']
    return allowed.includes(permission)
  })

  // Electron ≥ 22 requires an explicit display-media handler for getDisplayMedia
  // (screen share). Without it, "Add Source → Screen" silently fails. Grant the
  // primary screen automatically so the producer's screen-capture just works.
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    desktopCapturer.getSources({ types: ['screen', 'window'] }).then(sources => {
      callback(sources.length ? { video: sources[0] } : {})
    }).catch(() => callback({}))
  })

  // Enforce a strict Content-Security-Policy for the packaged app (file://).
  // The built bundle needs no eval, so this closes the security gap without
  // breaking the dev server (which is left untouched and requires unsafe-eval).
  if (!DEV_SERVER_URL) {
    const apiOrigin = API_BASE_URL
    const csp = [
      "default-src 'self'",
      "img-src 'self' data: blob: gcmedia:",
      "media-src 'self' blob: gcmedia:",
      "style-src 'self' 'unsafe-inline'",
      // blob: is here for one reason: the segmentation runtime is handed to
      // MediaPipe as blob URLs, because a packaged renderer runs from file://
      // where fetch() of its own files is refused. MediaPipe loads that
      // runtime by injecting a <script> and spawning a worker, and both were
      // refused by `script-src 'self'` — so background removal failed in
      // every packaged build with nothing but an opaque Event to show for it,
      // while a dev run (no CSP at all) worked perfectly.
      //
      // This does not admit remote code. A blob: URL can only be minted by
      // script already running in this page, so anything able to use it has
      // script execution already; 'self' still bars every remote origin.
      // 'wasm-unsafe-eval', not 'unsafe-eval': it permits WebAssembly
      // compilation and nothing else, leaving eval() and new Function() as
      // barred as they were. The segmentation runtime is a wasm module, so
      // without it the blob loads, runs, and then aborts on
      // WebAssembly.instantiate — the third and last thing standing between
      // this feature and a customer.
      "script-src 'self' blob: 'wasm-unsafe-eval'",
      "worker-src 'self' blob:",
      "font-src 'self' data:",
      // The API origin is baked in at build time; allow it plus secure
      // transports. Without this the packaged app silently fails every
      // request to a deployed backend.
      `connect-src 'self' blob: ${apiOrigin} ${apiOrigin.replace(/^http/, 'ws')} wss: https:`,
    ].join('; ')
    session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
      cb({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] } })
    })
  }

  createIPCHandlers(store, windowManager)
  registerSystemStats()
  registerEncoder(() => mainWindow)
  registerClips(() => mainWindow)
  registerBrowserSources(() => mainWindow)
  registerPresentation()
  registerVirtualInput()
  registerRecordings()
  registerAssets()
  registerNdi()
  registerWhisper()
  registerLicensing()
  registerCalls()
  registerNdiReceive(() => mainWindow)
  registerNdiSend(() => mainWindow)
  registerUpdater(() => mainWindow)
  // Which server this copy talks to. Changing it needs a restart, so the
  // renderer is told that rather than left to wonder why nothing moved.
  ipcMain.handle('app:get-server-url', () => API_BASE_URL)
  ipcMain.handle('app:set-server-url', (_e, url: string) => {
    const clean = String(url ?? '').trim().replace(/\/+$/, '')
    if (clean && !/^https?:\/\//i.test(clean)) {
      return { ok: false, error: 'Start the address with http:// or https://' }
    }
    try {
      const f = join(app.getPath('userData'), 'config.json')
      const cfg = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {}
      if (clean) cfg.apiUrl = clean
      else delete cfg.apiUrl
      writeFileSync(f, JSON.stringify(cfg, null, 2))
      return { ok: true, restartRequired: clean !== API_BASE_URL }
    } catch {
      return { ok: false, error: 'Could not save the server address.' }
    }
  })

  // Electron's own clipboard, which needs no page permission and does not
  // care whether the window is focused. The web API is kept as a fallback
  // for running the renderer in a plain browser.
  ipcMain.handle('app:copy-text', (_e, text: string) => {
    clipboard.writeText(String(text ?? ''))
    return true
  })
  registerBible()
  registerMediaLibrary()
  registerBibleApi(store)
  createMainWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
  })

  ipcMain.on('open-stage-display', () => openStageDisplay())
  ipcMain.on('close-stage-display', () => closeStageDisplay())

  // Relay live stage content from the main window's renderer to the
  // stage-display window's renderer — the two are separate processes with no
  // shared JS state, so this IPC hop is the only path between them.
  ipcMain.on('stage:update', (_event, payload) => {
    lastStagePayload = payload
    stageDisplayWindow?.webContents.send('stage:update', payload)
  })

  ipcMain.on('open-bible-display', () => openBibleDisplay())
  ipcMain.on('close-bible-display', () => {
    bibleDisplayWindow?.close()
    bibleDisplayWindow = null
  })

  // Congregation-facing scripture output. Same relay shape as the stage
  // display: separate renderer, no shared state, last payload cached so a
  // window opened mid-service shows what is already live.
  ipcMain.on('bible:display', (_event, payload) => {
    lastBiblePayload = payload
    bibleDisplayWindow?.webContents.send('bible:display', payload)
  })

  Menu.setApplicationMenu(buildAppMenu())
}

function openStageDisplay(): void {
  if (!stageDisplayWindow || stageDisplayWindow.isDestroyed()) {
    createStageDisplay()
  } else {
    stageDisplayWindow.focus()
  }
}

function closeStageDisplay(): void {
  stageDisplayWindow?.close()
  stageDisplayWindow = null
}

/**
 * The app menu was previously stripped entirely (`setApplicationMenu(null)`),
 * which meant no Restart, no Exit, no way to reopen a DevTools window you
 * closed, and no keyboard-accessible path to the stage display — everything
 * had to go through the in-app UI. This restores a conventional menu bar in
 * the shape a broadcast operator would expect from vMix or similar switcher
 * software: File for session/lifecycle actions, Edit/View for the standard
 * OS-level affordances, Output for the second-monitor windows, Help for
 * support links.
 */
function buildAppMenu(): Menu {
  const isMac = process.platform === 'darwin'

  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Restart GloryCast',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => { app.relaunch(); app.quit() },
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { label: 'Exit', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Output',
      submenu: [
        {
          label: 'Open Scripture Display',
          accelerator: 'CmdOrCtrl+Shift+B',
          click: () => openBibleDisplay(),
        },
        {
          label: 'Close Scripture Display',
          click: () => { bibleDisplayWindow?.close(); bibleDisplayWindow = null },
        },
        { type: 'separator' },
        { label: 'Open Stage Display', click: () => openStageDisplay() },
        { label: 'Close Stage Display', click: () => closeStageDisplay() },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        ...(isMac ? [{ role: 'zoom' } as const, { type: 'separator' } as const, { role: 'front' } as const] : []),
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'GloryCast Support',
          click: () => shell.openExternal('https://glorycast.ai/support'),
        },
        { label: 'About GloryCast', click: () => app.showAboutPanel() },
      ],
    },
  ]

  return Menu.buildFromTemplate(template)
}

app.on('before-quit', () => { stopAllNdiReceivers(); stopAllNdiSenders(); destroyAllBrowserSources() })

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// FFmpeg is a detached child process; without this it can outlive the app and
// keep holding the RTMP connection open, which some platforms treat as a
// still-live stream long after the operator has closed GloryCast.
app.on('before-quit', (event) => {
  event.preventDefault()
  // The Whisper server is a detached child like FFmpeg; without this it
  // outlives the app and keeps the model resident in RAM.
  shutdownWhisperServer()
  void shutdownEncoder().finally(() => app.exit(0))
})

bootstrap().catch(console.error)
