import { createHash } from 'node:crypto'
import { createWriteStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

// ─────────────────────────────────────────────────────────────────────────────
// Updates on a Mac.
//
// macOS only lets an app replace itself if it is signed with an Apple
// Developer ID, and GloryCast is not yet. So the last step stays with the
// operator: this fetches the installer for their processor, checks it against
// the release's own checksum, and the updater opens it for them to drag across.
//
// Once builds are signed and carry a zip, electron-updater can do all of this
// and this file can go.
// ─────────────────────────────────────────────────────────────────────────────

export interface ReleaseFile { url: string; sha512: string; size?: number }

/** The disk image for this Mac. Undefined rather than the wrong processor's. */
export function pickDmg(files: ReleaseFile[], appleChip: boolean): ReleaseFile | undefined {
  return files.find(f => /\.dmg$/i.test(f.url) && /arm64/i.test(f.url) === appleChip)
}

/**
 * Download to `dir`, and resolve to the path only if the checksum matches.
 *
 * Written under a temporary name and renamed at the end, so a dropped
 * connection never leaves something that looks like a finished installer.
 */
export async function downloadDmg(
  file: ReleaseFile,
  feed: string,
  dir: string,
  onProgress: (transferred: number, total: number) => void,
  get: (url: string) => Promise<Response> = fetch,
): Promise<string> {
  // The name comes from the feed; only ever treat it as a name.
  const name = path.posix.basename(file.url)
  await fs.rm(dir, { recursive: true, force: true })
  await fs.mkdir(dir, { recursive: true })
  const partial = path.join(dir, `${name}.part`)

  const res = await get(`${feed}/${encodeURIComponent(name)}`)
  if (!res.ok || !res.body) throw new Error(`The update server answered ${res.status}`)

  const total = file.size ?? Number(res.headers.get('content-length') ?? 0)
  const hash = createHash('sha512')
  let transferred = 0
  let shown = 0
  const watch = new Transform({
    transform(chunk: Buffer, _enc, done) {
      hash.update(chunk)
      transferred += chunk.length
      if (Date.now() - shown > 200) { shown = Date.now(); onProgress(transferred, total) }
      done(null, chunk)
    },
  })

  try {
    await pipeline(Readable.fromWeb(res.body as never), watch, createWriteStream(partial))
    if (hash.digest('base64') !== file.sha512) throw new Error('sha512 checksum mismatch')
  } catch (err) {
    await fs.rm(partial, { force: true })
    throw err
  }

  const finished = path.join(dir, name)
  await fs.rename(partial, finished)
  return finished
}
