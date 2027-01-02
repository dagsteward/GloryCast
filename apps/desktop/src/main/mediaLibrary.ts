import { app, dialog, ipcMain, net, protocol, shell } from 'electron'
import { createRequire } from 'module'
import * as fs from 'fs'
import * as path from 'path'
import { pathToFileURL } from 'url'

// ─────────────────────────────────────────────────────────────────────────────
// Media library — the church's own files, remembered between services.
//
// The renderer runs on http://localhost under webSecurity, so it cannot read
// file:// at all. Reading whole files over IPC was the obvious alternative and
// is the wrong one: a two-hour sermon recording would be pulled into memory
// before a single frame played, and seeking would do it again.
//
// Instead a gcmedia:// scheme streams from disk with byte-range support, so a
// large clip starts instantly and scrubs properly. It serves ONLY files the
// user has explicitly added — the renderer cannot name an arbitrary path and
// have it read.
// ─────────────────────────────────────────────────────────────────────────────

export interface MediaAsset {
  id: string
  /** Absolute path on disk. Never sent anywhere but this app. */
  filePath: string
  name: string
  kind: 'video' | 'image' | 'audio'
  bytes: number
  addedAt: number
  /** Missing if the file has since been moved or deleted. */
  missing?: boolean
}

const VIDEO = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v'])
const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.avif'])
const AUDIO = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac'])

function kindOf(file: string): MediaAsset['kind'] | null {
  const ext = path.extname(file).toLowerCase()
  if (VIDEO.has(ext)) return 'video'
  if (IMAGE.has(ext)) return 'image'
  if (AUDIO.has(ext)) return 'audio'
  return null
}

/**
 * Paths the user has added. The protocol refuses anything absent from this
 * set, so a compromised renderer cannot read the filesystem through it.
 */
const allowed = new Set<string>()
const keyOf = (p: string) => path.resolve(p).toLowerCase()

let assets: MediaAsset[] = []
let storePath = ''

function load(): void {
  storePath = path.join(app.getPath('userData'), 'media-library.json')
  try {
    assets = JSON.parse(fs.readFileSync(storePath, 'utf8')) as MediaAsset[]
  } catch {
    // Absent on first run, and a corrupt file must not stop the app booting.
    assets = []
  }
  // Re-check existence every boot: files get moved between services, and a
  // library that silently serves a dead path is worse than one that says so.
  for (const a of assets) {
    a.missing = !fs.existsSync(a.filePath)
    if (!a.missing) allowed.add(keyOf(a.filePath))
  }
}

function save(): void {
  try {
    fs.writeFileSync(storePath, JSON.stringify(assets, null, 2), 'utf8')
  } catch (err) {
    console.error('[media] could not save library:', err)
  }
}

function addPaths(paths: string[]): MediaAsset[] {
  const added: MediaAsset[] = []
  for (const p of paths) {
    const kind = kindOf(p)
    if (!kind) continue
    // Adding the same file twice would give two entries that cue separately
    // and drift — the operator sees one clip and gets two.
    if (assets.some(a => keyOf(a.filePath) === keyOf(p))) continue
    let bytes = 0
    try { bytes = fs.statSync(p).size } catch { continue }
    const asset: MediaAsset = {
      id: `asset-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      filePath: p, name: path.basename(p), kind, bytes, addedAt: Date.now(),
    }
    assets.push(asset)
    allowed.add(keyOf(p))
    added.push(asset)
  }
  if (added.length) save()
  return added
}

/** Must run before app ready — a scheme cannot be privileged afterwards. */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([{
    scheme: 'gcmedia',
    privileges: {
      // stream + supportFetchAPI are what give range requests, and so
      // seeking in a long clip rather than buffering from the start.
      stream: true,
      supportFetchAPI: true,
      bypassCSP: false,
      corsEnabled: true,
      standard: true,
      secure: true,
    },
  }])
}

export function registerMediaLibrary(): void {
  load()

  protocol.handle('gcmedia', async (request) => {
    try {
      const url = new URL(request.url)
      // gcmedia://file/<encoded absolute path>
      const raw = decodeURIComponent(url.pathname).replace(/^\/+/, '')
      if (!raw || !allowed.has(keyOf(raw))) {
        return new Response('Not in library', { status: 403 })
      }
      // Forward the request headers so Range survives and the player can seek.
      const res = await net.fetch(pathToFileURL(raw).toString(), {
        headers: request.headers,
      })
      // Without this the clip plays but its pixels are off limits to the
      // compositor, so it can be seen in the rack and not put on air.
      const headers = new Headers(res.headers)
      headers.set('Access-Control-Allow-Origin', '*')
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
    } catch (err) {
      console.error('[media] serve failed:', err)
      return new Response('Error', { status: 500 })
    }
  })

  ipcMain.handle('media:list', () => assets)

  // A clip or picture added straight to the rack, reopened on the next launch.
  // Media files only: this is not a way to read anything else on the disk.
  ipcMain.handle('media:open', (_e, filePath: unknown) => {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) return null
    if (![...VIDEO, ...IMAGE, ...AUDIO].includes(path.extname(filePath).toLowerCase())) return null
    try { if (!fs.statSync(filePath).isFile()) return null } catch { return null }
    allowed.add(keyOf(filePath))
    return `gcmedia://file/${encodeURIComponent(filePath)}`
  })

  ipcMain.handle('media:add', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Add media to the library',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Media', extensions: [...VIDEO, ...IMAGE, ...AUDIO].map(e => e.slice(1)) },
        { name: 'All files', extensions: ['*'] },
      ],
    })
    if (res.canceled) return []
    return addPaths(res.filePaths)
  })

  ipcMain.handle('media:addFolder', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Add a folder of media',
      properties: ['openDirectory'],
    })
    if (res.canceled || !res.filePaths[0]) return []
    const dir = res.filePaths[0]
    let entries: string[] = []
    try {
      // One level only. Recursing a whole drive because someone picked their
      // home folder would hang the app with no way to stop it.
      entries = fs.readdirSync(dir).map(f => path.join(dir, f))
    } catch (err) {
      console.error('[media] could not read folder:', err)
      return []
    }
    return addPaths(entries.filter(f => { try { return fs.statSync(f).isFile() } catch { return false } }))
  })

  ipcMain.handle('media:remove', (_e, id: string) => {
    const asset = assets.find(a => a.id === id)
    if (!asset) return false
    // Removes it from the library only. Never deletes the file: the operator
    // asked to stop listing it, not to destroy the church's footage.
    assets = assets.filter(a => a.id !== id)
    allowed.delete(keyOf(asset.filePath))
    save()
    return true
  })

  ipcMain.handle('media:reveal', (_e, id: string) => {
    const asset = assets.find(a => a.id === id)
    if (asset) shell.showItemInFolder(asset.filePath)
  })

  /** Re-check which files still exist, without re-adding anything. */
  ipcMain.handle('media:rescan', () => {
    for (const a of assets) {
      a.missing = !fs.existsSync(a.filePath)
      if (a.missing) allowed.delete(keyOf(a.filePath))
      else allowed.add(keyOf(a.filePath))
    }
    save()
    return assets
  })
}
