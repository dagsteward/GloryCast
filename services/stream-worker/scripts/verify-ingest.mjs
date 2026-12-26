/**
 * Browser ingest, end to end, without a browser.
 *
 * Starts the real service, reserves a stream over HTTP, opens the real
 * WebSocket, pushes a MediaRecorder-shaped WebM through it, and checks what
 * arrives at an RTMP server on the other side. The browser contributes
 * nothing to this path that a socket cannot: it produces WebM chunks and
 * sends them, which is exactly what this does.
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'

const FF = process.env.FFMPEG_PATH ?? 'D:/PROJECTS/GloryCast/node_modules/ffmpeg-static/ffmpeg.exe'
const PORT = 3099
const RTMP_PORT = 1937
const dir = mkdtempSync(join(tmpdir(), 'gc-ingest-'))
let failures = 0
const ok   = (m, d = '') => console.log(`PASS  ${m}${d ? ' — ' + d : ''}`)
const bad  = (m, d = '') => { failures++; console.log(`FAIL  ${m}${d ? ' — ' + d : ''}`) }
const sleep = ms => new Promise(r => setTimeout(r, ms))

const children = []
const kill = () => children.forEach(c => { try { c.kill('SIGKILL') } catch {} })
process.on('exit', kill)

async function main() {
  // ── A source shaped like what MediaRecorder produces ──
  const src = join(dir, 'source.webm')
  spawnSync(FF, ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', '8', '-c:v', 'libvpx', '-b:v', '1500k', '-c:a', 'libopus',
    '-f', 'webm', src], { stdio: 'ignore' })
  statSync(src).size > 10000 ? ok('WebM source built', `${statSync(src).size} bytes`)
                             : bad('WebM source built')

  // ── An RTMP server to receive the push ──
  const received = join(dir, 'received.flv')
  children.push(spawn(FF, ['-y', '-listen', '1', '-f', 'flv',
    '-i', `rtmp://127.0.0.1:${RTMP_PORT}/live/test`, '-c', 'copy', received],
    { stdio: 'ignore' }))
  await sleep(1200)

  // ── The service itself ──
  // Compiled, not ts-node: ts-node resolves ambient declarations per file and
  // misses src/types, and more to the point this is the artefact that ships.
  const built = spawnSync('npx', ['tsc', '-p', 'tsconfig.json'], {
    cwd: 'services/stream-worker', shell: true, encoding: 'utf8',
  })
  if (built.status !== 0) { bad('service compiles', (built.stdout ?? '').slice(0, 300)); return }
  ok('service compiles')

  const svc = spawn('node', ['dist/main.js'], {
    cwd: 'services/stream-worker', shell: true,
    env: { ...process.env, PORT: String(PORT), RTMP_PORT: '1938', HLS_PORT: '8099', FFMPEG_PATH: FF },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(svc)
  let svcLog = ''
  svc.stdout.on('data', b => { svcLog += b })
  svc.stderr.on('data', b => { svcLog += b })

  for (let i = 0; i < 40; i++) {
    await sleep(1000)
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/ingest/none`)
      if (r.status === 404) break          // service up, no such stream
    } catch { /* not listening yet */ }
    if (i === 39) { bad('service started', svcLog.slice(-400)); return }
  }
  ok('service started')

  // ── Reserve a stream ──
  const res = await fetch(`http://127.0.0.1:${PORT}/ingest`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      destinations: [{ id: 'a', name: 'Test', url: `rtmp://127.0.0.1:${RTMP_PORT}/live/test` }],
      width: 1280, height: 720, fps: 30, videoBitrate: 2500,
    }),
  })
  if (!res.ok) { bad('stream reserved', `HTTP ${res.status}`); return }
  const session = await res.json()
  session.token ? ok('stream reserved', `id ${session.id}`) : bad('stream reserved')

  // ── Refuse a bad token, before accepting a good one ──
  const refused = await new Promise(resolve => {
    const w = new WebSocket(`ws://127.0.0.1:${PORT}/ingest?token=not-a-real-token`)
    w.on('open',  () => { w.close(); resolve(false) })
    w.on('error', () => resolve(true))
  })
  refused ? ok('a bad token is refused') : bad('a bad token is refused', 'it was let in')

  // ── Push the media ──
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ingest?token=${encodeURIComponent(session.token)}`)
  const ready = await new Promise(resolve => {
    ws.on('message', d => { try { if (JSON.parse(d).type === 'ready') resolve(true) } catch {} })
    ws.on('error', () => resolve(false))
    setTimeout(() => resolve(false), 15000)
  })
  ready ? ok('socket accepted and encoder started') : bad('socket accepted and encoder started')

  // Chunked the way MediaRecorder delivers, not as one blob.
  const bytes = readFileSync(src)
  for (let off = 0; off < bytes.length; off += 48 * 1024) {
    ws.send(bytes.subarray(off, off + 48 * 1024))
    await sleep(12)
  }
  await sleep(2500)

  const stat = await (await fetch(`http://127.0.0.1:${PORT}/ingest/${session.id}`)).json()
  stat.bytesIn > 100000 ? ok('service accepted the media', `${stat.bytesIn} bytes`)
                        : bad('service accepted the media', JSON.stringify(stat))
  stat.state === 'live' ? ok('stream reports live') : bad('stream reports live', `state ${stat.state}; ${stat.error ?? ''}`)

  // ── Stop cleanly and look at what landed ──
  ws.close()
  await sleep(4000)

  const size = (() => { try { return statSync(received).size } catch { return 0 } })()
  size > 50000 ? ok('arrived over RTMP', `${size} bytes`) : bad('arrived over RTMP', `${size} bytes`)

  const probe = spawnSync(FF, ['-hide_banner', '-i', received], { encoding: 'utf8' }).stderr ?? ''
  const has = re => re.test(probe)
  if (has(/h264/))     ok('video is H.264');       else bad('video is H.264', probe.slice(-200))
  if (has(/aac/))      ok('audio is AAC');         else bad('audio is AAC')
  if (has(/1280x720/)) ok('resolution preserved'); else bad('resolution preserved')

  const dec = spawnSync(FF, ['-v', 'error', '-i', received, '-f', 'null', '-'], { encoding: 'utf8' })
  const decErr = (dec.stderr ?? '').trim()
  if (decErr === '') ok('decodes with no errors'); else bad('decodes with no errors', decErr.slice(0, 200))
}

main()
  .catch(e => { bad('verification crashed', String(e)); })
  .finally(async () => {
    kill()
    console.log(failures ? `\n${failures} check(s) failed.` : '\nBrowser ingest verified.')
    process.exit(failures ? 1 : 0)
  })
