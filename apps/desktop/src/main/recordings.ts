import { app, ipcMain, shell } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'

/**
 * Where a recorded show goes.
 *
 * Beside the clips rather than inside them: a clip is a fragment pulled out
 * of the past for social, a recording is the service itself, and someone
 * looking for last Sunday should not have to pick it out of forty clips.
 */
export function recordingsDir(): string {
  return join(app.getPath('videos'), 'GloryCast Recordings')
}

/**
 * A path for a recording about to start.
 *
 * Named by local date and time, not an epoch or a counter, because the
 * person looking for it knows when the service was and nothing else. The
 * seconds are included so two recordings started in the same minute cannot
 * collide and silently overwrite a service.
 */
export async function newRecordingPath(label?: string): Promise<string> {
  const dir = recordingsDir()
  await fs.mkdir(dir, { recursive: true })
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
                ` ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  const safe = (label ?? '').replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 48)
  return join(dir, `${stamp}${safe ? ` ${safe}` : ''}.mp4`)
}

export interface RecordingFile {
  path: string
  name: string
  bytes: number
  modified: number
}

export async function listRecordings(): Promise<RecordingFile[]> {
  const dir = recordingsDir()
  const names = await fs.readdir(dir).catch(() => [] as string[])
  const out: RecordingFile[] = []
  for (const name of names) {
    if (!name.toLowerCase().endsWith('.mp4')) continue
    const path = join(dir, name)
    const st = await fs.stat(path).catch(() => null)
    if (!st) continue
    out.push({ path, name, bytes: st.size, modified: st.mtimeMs })
  }
  return out.sort((a, b) => b.modified - a.modified)
}

export function registerRecordings(): void {
  ipcMain.handle('recordings:path', (_e, label?: string) => newRecordingPath(label))
  ipcMain.handle('recordings:dir', () => recordingsDir())
  ipcMain.handle('recordings:list', () => listRecordings())
  ipcMain.handle('recordings:reveal', async (_e, path?: string) => {
    if (path) { shell.showItemInFolder(path); return }
    const dir = recordingsDir()
    await fs.mkdir(dir, { recursive: true })
    await shell.openPath(dir)
  })
}
