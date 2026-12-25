import { ipcMain, app, shell, type BrowserWindow } from 'electron'
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { ffmpegPath, BUFFER_SEGMENT_SECONDS } from './encoder'

// ────────────────────────────────────────────────────────────────────────────
// Clipping the last N seconds of a live feed.
//
// The encoder tees a ring of short MPEG-TS segments while it runs. A clip is
// the newest few of those concatenated by stream copy: no re-encode, so it
// costs almost nothing and cannot steal CPU from the stream that is on air.
// That matters more than it sounds — the operator reaches for this button
// during the service, which is exactly when there is no headroom to spare.
// ────────────────────────────────────────────────────────────────────────────

/** Where a feed's rolling buffer lives. Cleared when a feed starts. */
export function bufferDirFor(feed: string): string {
  return join(app.getPath('userData'), 'clip-buffer', feed)
}

/** Where finished clips are kept. Durable: these are the deliverable. */
export function clipsDir(): string {
  return join(app.getPath('videos'), 'GloryCast Clips')
}

export async function prepareBuffer(feed: string): Promise<string> {
  const dir = bufferDirFor(feed)
  await fs.mkdir(dir, { recursive: true })
  // Clear stale segments: leftovers from a previous service would otherwise
  // be the "oldest" entries and could be spliced into a clip.
  for (const f of await fs.readdir(dir).catch(() => [])) {
    if (f.endsWith('.ts')) await fs.rm(join(dir, f)).catch(() => {})
  }
  return dir
}

interface Segment { path: string; mtimeMs: number }

async function segmentsNewestFirst(dir: string): Promise<Segment[]> {
  const names = (await fs.readdir(dir).catch(() => [])).filter(n => n.endsWith('.ts'))
  const stats = await Promise.all(names.map(async n => {
    const path = join(dir, n)
    const st = await fs.stat(path).catch(() => null)
    return st ? { path, mtimeMs: st.mtimeMs, size: st.size } : null
  }))
  // Filenames cycle with segment_wrap, so name order is meaningless once the
  // ring has turned over — modification time is the only reliable order.
  // Empty segments are skipped: one is always being created.
  return stats
    .filter((s): s is Segment & { size: number } => !!s && s.size > 0)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
}

export interface ClipResult {
  ok: boolean
  path?: string
  seconds?: number
  error?: string
}

/**
 * Cut the last `seconds` of a feed into an MP4.
 *
 * The newest segment is left out: it is still being written, so its tail is
 * a partial fragment that makes players report a broken duration.
 */
export async function grabClip(
  feed: string,
  seconds: number,
  label?: string,
): Promise<ClipResult> {
  const dir = bufferDirFor(feed)
  const all = await segmentsNewestFirst(dir)
  if (all.length < 2) {
    return { ok: false, error: 'Nothing buffered yet — the feed has to be running first.' }
  }

  const wanted = Math.max(1, Math.ceil(seconds / BUFFER_SEGMENT_SECONDS))
  const chosen = all.slice(1, 1 + wanted).reverse()   // drop the open one, back into order
  if (chosen.length === 0) {
    return { ok: false, error: 'Not enough buffered yet. Give it a few more seconds.' }
  }

  const out = clipsDir()
  await fs.mkdir(out, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const safe = (label ?? feed).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'clip'
  const target = join(out, `${safe}-${stamp}.mp4`)

  const listFile = join(dir, `concat-${Date.now()}.txt`)
  // Paths are quoted and single quotes escaped: a user directory can contain
  // spaces and apostrophes, and concat's parser would otherwise split on them.
  await fs.writeFile(
    listFile,
    chosen.map(s => `file '${s.path.replace(/'/g, "'\\''")}'`).join('\n'),
    'utf8',
  )

  try {
    await run([
      '-hide_banner', '-loglevel', 'error',
      '-f', 'concat', '-safe', '0', '-i', listFile,
      // Stream copy. Re-encoding here would fight the live encode for CPU.
      '-c', 'copy',
      // The segments carry their own timestamps; without this the clip
      // starts at whatever the service clock said and seeks badly.
      '-reset_timestamps', '1', '-avoid_negative_ts', 'make_zero',
      '-movflags', '+faststart',
      '-y', target,
    ])
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    await fs.rm(listFile).catch(() => {})
  }

  return { ok: true, path: target, seconds: chosen.length * BUFFER_SEGMENT_SECONDS }
}

function run(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), args, { windowsHide: true })
    let err = ''
    p.stderr.on('data', d => { err += String(d) })
    p.on('error', reject)
    p.on('close', code =>
      code === 0 ? resolve() : reject(new Error(err.trim().split('\n').pop() || `ffmpeg exited ${code}`)),
    )
  })
}

export function registerClips(_getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('clips:grab', (_e, feed: string, seconds: number, label?: string) =>
    grabClip(feed, seconds, label),
  )
  ipcMain.handle('clips:prepare', (_e, feed: string) => prepareBuffer(feed))
  ipcMain.handle('clips:dir', () => clipsDir())
  ipcMain.handle('clips:reveal', async (_e, path?: string) => {
    if (path) shell.showItemInFolder(path)
    else await shell.openPath(clipsDir())
    return { ok: true as const }
  })
  ipcMain.handle('clips:list', async () => {
    const dir = clipsDir()
    const names = (await fs.readdir(dir).catch(() => [])).filter(n => n.endsWith('.mp4'))
    const items = await Promise.all(names.map(async n => {
      const path = join(dir, n)
      const st = await fs.stat(path).catch(() => null)
      return st ? { name: n, path, size: st.size, createdMs: st.mtimeMs } : null
    }))
    return items.filter(Boolean).sort((a, b) => b!.createdMs - a!.createdMs)
  })
}
