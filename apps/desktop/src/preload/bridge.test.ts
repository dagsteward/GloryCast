import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const preload = readFileSync(join(here, 'index.ts'), 'utf8')
const types = readFileSync(
  join(here, '..', 'renderer', 'src', 'types', 'global.d.ts'), 'utf8')

/** The text of one `name: { ... }` group, found by brace depth. */
function group(src: string, name: string): string {
  // global.d.ts declares these groups optional (`encoder?: {`), the preload
  // does not, so tolerate the question mark in either.
  let start = src.indexOf(`\n  ${name}: {`)
  if (start === -1) start = src.indexOf(`\n  ${name}?: {`)
  if (start === -1) throw new Error(`no "${name}" group`)
  let depth = 0
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i)
  }
  throw new Error(`unterminated "${name}" group`)
}

const methods = (text: string) =>
  new Set([...text.matchAll(/^\s{4}(\w+):/gm)].map(m => m[1]))

/**
 * The encoder bridge shipped broken in 1.0.0 and 1.0.1: a brace closed the
 * `encoder` group early, so `stop`, `onStats` and `chunk` were defined on
 * `recordings` instead. `window.glorycast.encoder.chunk` was therefore
 * undefined, every media chunk threw, and because the handler was async the
 * rejection was swallowed. FFmpeg connected to YouTube and received nothing,
 * so the platform sat on "connecting" with the app showing live.
 *
 * A type-check could not catch it: global.d.ts is hand-written and described
 * the intended shape, so TypeScript happily agreed with itself. This compares
 * the two for real.
 */
describe('the preload bridge', () => {
  const encoder = methods(group(preload, 'encoder'))

  it('puts every encoder method on the encoder object', () => {
    for (const m of ['available', 'state', 'start', 'stop', 'onStats', 'chunk']) {
      expect(encoder, `encoder.${m} is missing`).toContain(m)
    }
  })

  it('does not leak encoder methods onto recordings', () => {
    const recordings = methods(group(preload, 'recordings'))
    for (const m of ['stop', 'onStats', 'chunk']) {
      expect(recordings, `recordings.${m} belongs to encoder`).not.toContain(m)
    }
  })

  it('matches what global.d.ts promises the renderer', () => {
    const declared = methods(group(types, 'encoder'))
    for (const m of declared) {
      expect(encoder, `global.d.ts declares encoder.${m}, preload lacks it`).toContain(m)
    }
  })

  it('routes every encoder channel from the encoder group', () => {
    for (const ch of ['encoder:chunk', 'encoder:stop', 'encoder:stats']) {
      expect(group(preload, 'encoder'), `${ch} is wired outside encoder`).toContain(ch)
    }
  })
})
