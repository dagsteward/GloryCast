import { app, ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { join, normalize, sep } from 'node:path'

/**
 * Reading the app's own bundled files for the renderer.
 *
 * The renderer runs from file:// in a packaged build, where fetch() is
 * refused — so anything loaded by URL at runtime, like a model and its
 * wasm runtime, simply fails once the app is installed while working
 * perfectly against the dev server. Handing the bytes over IPC behaves the
 * same in both.
 */

function roots(): string[] {
  // Packaged: everything lives beside the built renderer, because Vite copies
  // its publicDir into the build output.
  //
  // That publicDir is src/renderer/public, since vite.config.ts sets
  // `root: 'src/renderer'` and Vite resolves publicDir against the root — not
  // apps/desktop/public, which is where the segmentation wasm and model used
  // to sit. Vite therefore never copied them, so they were absent from every
  // installer ever shipped, while a dev run found them perfectly through the
  // apps/desktop/public entry below. Background removal looked like a working
  // feature here and had never once worked for a customer.
  //
  // The files have moved into src/renderer/public. Dev is served from there
  // rather than copied, so it is listed first; apps/desktop/public stays last
  // so an asset still living in the old place keeps resolving instead of
  // silently disappearing.
  return app.isPackaged
    ? [join(app.getAppPath(), 'dist', 'renderer')]
    : [
        join(app.getAppPath(), 'src', 'renderer', 'public'),
        join(app.getAppPath(), 'dist', 'renderer'),
        join(app.getAppPath(), 'public'),
      ]
}

/**
 * Resolve a relative asset path, refusing anything that climbs out.
 *
 * The renderer is the only caller and asks for fixed paths, but this is a
 * main-process file read driven by a renderer string: a '..' here would
 * hand the page any file the user can read.
 */
async function resolveAsset(rel: string): Promise<string | null> {
  const clean = normalize(rel).replace(/^([.][.][/\\])+/, '').replace(/^[/\\]+/, '')
  if (clean.includes('..')) return null
  for (const root of roots()) {
    const full = join(root, clean)
    if (!full.startsWith(root + sep)) continue
    try { await fs.access(full); return full } catch { /* try the next root */ }
  }
  return null
}

export function registerAssets(): void {
  ipcMain.handle('assets:read', async (_e, rel: string) => {
    const full = await resolveAsset(String(rel ?? ''))
    if (!full) return null
    const buf = await fs.readFile(full).catch(() => null)
    return buf ? new Uint8Array(buf) : null
  })
}
