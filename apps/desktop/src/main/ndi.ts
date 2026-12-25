import { ipcMain } from 'electron'
import { createSocket } from 'node:dgram'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

// ────────────────────────────────────────────────────────────────────────────
// Finding NDI senders on the network.
//
// NDI advertises itself over mDNS, the same discovery that Bonjour and
// AirPlay use, so senders can be FOUND without the NDI SDK. That matters:
// the SDK is a native dependency with its own licence, and until it is in
// the build the honest thing is a real list of what is out there plus a
// plain statement that receiving the video needs the runtime.
//
// This is a deliberately small mDNS client rather than a dependency: one
// query, one record type, a few seconds of listening.
// ────────────────────────────────────────────────────────────────────────────

const MDNS_ADDR = '224.0.0.251'
const MDNS_PORT = 5353
/** What an NDI sender advertises itself as. */
const NDI_SERVICE = '_ndi._tcp.local'

export interface NdiSender {
  /** The name NDI shows, e.g. "STUDIO-PC (Channel 1)". */
  name: string
  /** Host advertised alongside it, where one was seen. */
  host?: string
  address?: string
  port?: number
}

// ── Minimal DNS wire format ────────────────────────────────────────────────

function encodeName(name: string): Buffer {
  const parts = name.split('.').filter(Boolean)
  const out: number[] = []
  for (const p of parts) {
    const b = Buffer.from(p, 'utf8')
    out.push(b.length, ...b)
  }
  out.push(0)
  return Buffer.from(out)
}

/** Read a name, following the 0xC0 compression pointers DNS packs names with. */
function readName(buf: Buffer, offset: number): { name: string; next: number } {
  const parts: string[] = []
  let next = -1
  let guard = 0
  while (offset < buf.length && guard++ < 128) {
    const len = buf[offset]
    if (len === 0) { offset += 1; break }
    if ((len & 0xc0) === 0xc0) {
      // A pointer ends this name; the caller continues after the pointer.
      if (next === -1) next = offset + 2
      offset = ((len & 0x3f) << 8) | buf[offset + 1]
      continue
    }
    parts.push(buf.subarray(offset + 1, offset + 1 + len).toString('utf8'))
    offset += 1 + len
  }
  return { name: parts.join('.'), next: next === -1 ? offset : next }
}

interface Record { name: string; type: number; data: Buffer; offset: number }

function parseRecords(buf: Buffer): Record[] {
  if (buf.length < 12) return []
  const counts = [buf.readUInt16BE(4), buf.readUInt16BE(6), buf.readUInt16BE(8), buf.readUInt16BE(10)]
  let p = 12
  // Skip the questions.
  for (let i = 0; i < counts[0]; i++) {
    p = readName(buf, p).next
    p += 4
  }
  const out: Record[] = []
  const answers = counts[1] + counts[2] + counts[3]
  for (let i = 0; i < answers && p < buf.length; i++) {
    const { name, next } = readName(buf, p)
    p = next
    if (p + 10 > buf.length) break
    const type = buf.readUInt16BE(p)
    const len = buf.readUInt16BE(p + 8)
    const start = p + 10
    if (start + len > buf.length) break
    out.push({ name, type, data: buf.subarray(start, start + len), offset: start })
    p = start + len
  }
  return out
}

/**
 * Listen for NDI senders.
 *
 * Senders announce themselves unprompted as well as answering, so this both
 * asks and listens — a sender that came up before the query still turns up.
 */
export function discoverNdi(ms = 2500): Promise<NdiSender[]> {
  return new Promise(resolve => {
    const found = new Map<string, NdiSender>()
    const addresses = new Map<string, string>()
    const sock = createSocket({ type: 'udp4', reuseAddr: true })
    let done = false

    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { sock.close() } catch { /* already closed */ }
      // Fill in addresses learnt from A records after the sender was seen.
      for (const s of found.values()) {
        if (s.host && !s.address) s.address = addresses.get(s.host)
      }
      resolve([...found.values()].sort((a, b) => a.name.localeCompare(b.name)))
    }

    sock.on('error', finish)

    sock.on('message', msg => {
      let records: Record[]
      try { records = parseRecords(msg) } catch { return }

      for (const r of records) {
        // PTR: the service instance. This is the NDI name.
        if (r.type === 12 && r.name.toLowerCase().endsWith(NDI_SERVICE)) {
          const { name } = readName(msg, r.offset)
          const label = name.replace(new RegExp(`\\.?${NDI_SERVICE}$`, 'i'), '')
          if (label && !found.has(label)) found.set(label, { name: ndiName(label) })
        }
        // SRV: host and port for an instance.
        if (r.type === 33 && r.name.toLowerCase().includes('_ndi._tcp')) {
          const label = r.name.replace(new RegExp(`\\.?${NDI_SERVICE}$`, 'i'), '')
          const key = label
          const port = r.data.length >= 6 ? r.data.readUInt16BE(4) : undefined
          const host = readName(msg, r.offset + 6).name
          const existing = found.get(key) ?? { name: ndiName(label) }
          found.set(key, { ...existing, host, port })
        }
        // A: an address we can attach to a host seen above.
        if (r.type === 1 && r.data.length === 4) {
          addresses.set(r.name, Array.from(r.data).join('.'))
        }
      }
    })

    sock.bind(MDNS_PORT, () => {
      try {
        sock.setMulticastTTL(255)
        sock.addMembership(MDNS_ADDR)
      } catch { /* an interface may refuse; the query below may still work */ }

      const header = Buffer.alloc(12)
      header.writeUInt16BE(1, 4)                 // one question
      const question = Buffer.concat([
        encodeName(NDI_SERVICE),
        Buffer.from([0x00, 0x0c, 0x00, 0x01]),   // PTR, IN
      ])
      const query = Buffer.concat([header, question])
      sock.send(query, MDNS_PORT, MDNS_ADDR, () => {})
    })

    const timer = setTimeout(finish, ms)
  })
}

/** mDNS escapes a dot inside an instance label; NDI names often contain one. */
function ndiName(label: string): string {
  return label.replace(/\\\./g, '.').replace(/\\032/g, ' ')
}

/**
 * Whether the NDI runtime is installed.
 *
 * Discovery works without it, but receiving the video does not, and saying
 * so is better than a source that joins the rail and never shows a picture.
 */
export function ndiRuntime(): { installed: boolean; path?: string } {
  const candidates: string[] = []
  for (const v of ['NDI_RUNTIME_DIR_V6', 'NDI_RUNTIME_DIR_V5', 'NDI_RUNTIME_DIR_V4']) {
    const dir = process.env[v]
    if (dir) candidates.push(dir)
  }
  if (process.platform === 'win32') {
    candidates.push(
      'C:\\Program Files\\NDI\\NDI 6 Runtime\\v6',
      'C:\\Program Files\\NDI\\NDI 5 Runtime\\v5',
      'C:\\Windows\\System32',
    )
  } else if (process.platform === 'darwin') {
    candidates.push('/usr/local/lib', '/Library/NDI SDK for Apple/lib/macOS')
  } else {
    candidates.push('/usr/lib', '/usr/local/lib')
  }

  const names = process.platform === 'win32'
    ? ['Processing.NDI.Lib.x64.dll']
    : process.platform === 'darwin'
      ? ['libndi.dylib']
      : ['libndi.so.6', 'libndi.so.5', 'libndi.so']

  for (const dir of candidates) {
    for (const n of names) {
      const p = join(dir, n)
      if (existsSync(p)) return { installed: true, path: p }
    }
  }
  return { installed: false }
}

export function registerNdi(): void {
  ipcMain.handle('ndi:discover', (_e, ms?: number) => discoverNdi(ms ?? 2500))
  ipcMain.handle('ndi:runtime', () => ndiRuntime())
}
