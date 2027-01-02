import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { downloadDmg, pickDmg } from './macUpdate'

const bytes = Buffer.alloc(300_000, 7)
const sha512 = createHash('sha512').update(bytes).digest('base64')
const arm = { url: 'GloryCast-1.2.0-arm64.dmg', sha512, size: bytes.length }
const intel = { url: 'GloryCast-1.2.0.dmg', sha512, size: bytes.length }

describe('pickDmg', () => {
  it('gives each Mac its own installer', () => {
    expect(pickDmg([arm, intel], true)).toBe(arm)
    expect(pickDmg([arm, intel], false)).toBe(intel)
  })
  it('never offers the other processor, or a zip', () => {
    expect(pickDmg([arm], false)).toBeUndefined()
    expect(pickDmg([{ ...intel, url: 'GloryCast-1.2.0.zip' }], false)).toBeUndefined()
  })
})

describe('downloadDmg', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'gc-update-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const serve = (body: Buffer, status = 200) => async () => new Response(new Uint8Array(body), { status })

  it('keeps a file that matches its checksum', async () => {
    const asked: string[] = []
    const seen: number[] = []
    const file = await downloadDmg(intel, 'https://x/updates', dir, n => seen.push(n),
      async url => { asked.push(url); return serve(bytes)() })
    expect(asked).toEqual(['https://x/updates/GloryCast-1.2.0.dmg'])
    expect(readFileSync(file).equals(bytes)).toBe(true)
    expect(readdirSync(dir)).toEqual(['GloryCast-1.2.0.dmg'])
    expect(seen.length).toBeGreaterThan(0)
  })
  it('leaves nothing behind when the file is wrong or cut short', async () => {
    await expect(downloadDmg(intel, 'https://x', dir, () => {}, serve(bytes.subarray(1)))).rejects.toThrow(/checksum/)
    expect(readdirSync(dir)).toEqual([])
  })
  it('reports a missing file', async () => {
    await expect(downloadDmg(intel, 'https://x', dir, () => {}, serve(bytes, 404))).rejects.toThrow(/404/)
  })
  it('cannot be pointed outside its folder', async () => {
    const file = await downloadDmg({ ...intel, url: '../../evil.dmg' }, 'https://x', dir, () => {}, serve(bytes))
    expect(path.dirname(file)).toBe(dir)
  })
})
