#!/usr/bin/env node
/**
 * Prove the streaming pipeline actually delivers a broadcast-valid stream.
 *
 * Runs the REAL encoder arguments from src/main/encoder.ts against a local
 * RTMP server, so it exercises the same path as YouTube or Facebook without
 * needing a platform key. RTMP is RTMP: if this passes, the encoder settings
 * are correct for the real thing.
 *
 * What it does NOT cover: the renderer half — compositor canvas to
 * MediaRecorder to IPC. That needs the Electron app running with a live
 * source. This verifies everything from the WebM chunk onward.
 *
 *   node scripts/verify-stream.mjs
 */

import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, existsSync, statSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const FF = require('ffmpeg-static')
const work = mkdtempSync(join(tmpdir(), 'glorycast-stream-'))

let failures = 0
const ok = (label, pass, detail = '') => {
  if (!pass) failures++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
}

const run = (args, opts = {}) =>
  spawnSync(FF, args, { encoding: 'utf8', maxBuffer: 1 << 26, ...opts })

console.log(`ffmpeg: ${FF}\nwork:   ${work}\n`)

// ── 1. Binary and codecs ────────────────────────────────────────────────────
const version = run(['-version'])
ok('ffmpeg runs', version.status === 0, version.stdout.split('\n')[0]?.slice(0, 48))
const encoders = run(['-hide_banner', '-encoders']).stdout ?? ''
ok('libx264 available', encoders.includes('libx264'))
ok('aac available', /\baac\b/.test(encoders))

// ── 2. Build a source matching MediaRecorder output ─────────────────────────
// chooseMimeType() prefers vp9/opus then vp8/opus — both Matroska.
const source = join(work, 'source.webm')
run([
  '-hide_banner', '-loglevel', 'error', '-y',
  '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30',
  '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
  '-t', '6',
  '-c:v', 'libvpx', '-b:v', '2M', '-deadline', 'realtime', '-cpu-used', '8',
  '-c:a', 'libopus', '-b:a', '128k',
  source,
])
ok('MediaRecorder-format source built', existsSync(source) && statSync(source).size > 10_000)

/**
 * The real argument list, imported from the compiled main process rather
 * than copied. A copy is worse than no test: it passes while the product
 * breaks. Requires `npm run build:main` first.
 */
const { buildEncoderArgs } = require('../dist/main/encoder.js')

function encoderArgs(overrides, tail) {
  const config = {
    destinations: [], width: 1280, height: 720, fps: 30,
    videoBitrate: 2500, audioBitrate: 160, preset: 'veryfast',
    latency: 'normal', encoder: 'x264',
    ...overrides,
  }
  // buildEncoderArgs refuses a config with nowhere to send the output, which is
  // right for the product. This harness supplies its own destination through
  // `tail` and slices the real one off, so give it a placeholder to satisfy
  // that check — but only when there is genuinely nothing, or a record-only
  // case would quietly become a record-and-stream one and test the wrong thing.
  if (config.destinations.length === 0 && !config.recordPath && !config.bufferDir) {
    config.destinations = [{ id: 'placeholder', name: 'placeholder', url: 'rtmp://127.0.0.1:1/live/x' }]
  }
  const args = buildEncoderArgs(config, 'x264')
  // buildEncoderArgs ends in its own output flags; this harness supplies
  // its own destination, so drop them and append the tail.
  const cut = args.lastIndexOf('-f')
  return [...args.slice(0, cut), ...tail]
}

/** Start an RTMP server, push the source at it, return the received file. */
async function pushTo(port, tail, outName, overrides = {}) {
  const received = join(work, outName)
  const listener = spawn(FF, [
    '-hide_banner', '-loglevel', 'warning', '-y', '-listen', '1',
    '-f', 'flv', '-i', `rtmp://127.0.0.1:${port}/live/testkey`,
    '-c', 'copy', received,
  ], { stdio: 'ignore' })

  await new Promise(r => setTimeout(r, 3000))
  const push = run(encoderArgs(overrides, tail), { input: require('node:fs').readFileSync(source) })
  await new Promise(r => setTimeout(r, 1500))
  listener.kill()
  await new Promise(r => setTimeout(r, 500))
  return { received, pushStatus: push.status, stderr: push.stderr }
}

// ── 3. Single destination ───────────────────────────────────────────────────
const single = await pushTo(1935, ['-f', 'flv', 'rtmp://127.0.0.1:1935/live/testkey'], 'single.flv')
ok('encoder exits cleanly', single.pushStatus === 0)
ok('stream arrived over RTMP',
   existsSync(single.received) && statSync(single.received).size > 100_000,
   existsSync(single.received) ? `${statSync(single.received).size} bytes` : 'nothing received')

// ── 4. The received stream must be what platforms require ───────────────────
const probe = run(['-hide_banner', '-i', single.received]).stderr ?? ''
ok('video is H.264 High / yuv420p', /h264 \(High\)/.test(probe) && /yuv420p/.test(probe))
ok('audio is AAC 48kHz stereo', /aac/.test(probe) && /48000 Hz/.test(probe) && /stereo/.test(probe))
ok('resolution and rate preserved', /1280x720/.test(probe) && /30 fps/.test(probe))

const decode = run(['-v', 'error', '-i', single.received, '-f', 'null', '-'])
ok('decodes with no errors', decode.status === 0 && !(decode.stderr ?? '').trim(),
   (decode.stderr ?? '').trim().split('\n')[0]?.slice(0, 60))

// Platforms segment HLS on keyframes; an irregular cadence causes stalls.
const kf = run(['-v', 'error', '-i', single.received,
  '-vf', 'select=eq(pict_type\\,I)', '-vsync', '0', '-f', 'image2', '-y', join(work, 'kf_%03d.png')])
const kfCount = require('node:fs').readdirSync(work).filter(f => f.startsWith('kf_')).length
ok('keyframe every ~2s', kfCount >= 3 && kfCount <= 5, `${kfCount} in 6s`)

// ── 5. One dead platform must not take the service off air ──────────────────
const tee = await pushTo(1936, [
  '-f', 'tee', '-map', '0:v', '-map', '0:a',
  '[f=flv:onfail=ignore]rtmp://127.0.0.1:1936/live/testkey|' +
  '[f=flv:onfail=ignore]rtmp://127.0.0.1:1937/live/dead',
], 'tee.flv')
ok('live destination survives a dead one',
   existsSync(tee.received) && statSync(tee.received).size > 100_000,
   existsSync(tee.received) ? `${statSync(tee.received).size} bytes` : 'nothing received')


// ── 6. The vertical feed, as TikTok / Instagram / Shorts ingest it ─────────
// A second encode at 9:16, not a crop of the wide one. This is the shape all
// three platforms take, so if it arrives decodable the feed is acceptable to
// them; what is NOT proven here is their acceptance of a given account or key.
const vert = await pushTo(1938, [
  '-f', 'flv', 'rtmp://127.0.0.1:1938/live/vertical',
], 'vertical.flv', { width: 1080, height: 1920, videoBitrate: 6000 })

ok('vertical feed arrives over RTMP',
   existsSync(vert.received) && statSync(vert.received).size > 100_000,
   existsSync(vert.received) ? `${statSync(vert.received).size} bytes` : 'nothing received')

const vprobe = run(['-hide_banner', '-i', vert.received]).stderr ?? ''
// Square pixels and 1080x1920 ARE 9:16; ffmpeg only prints an explicit DAR
// when it differs from the frame size, so requiring the string was wrong.
ok('vertical is 1080x1920 with square pixels',
   /1080x1920/.test(vprobe) && !/DAR (?!9:16)/.test(vprobe),
   (vprobe.match(/Stream #0:0[^\n]*/) ?? [''])[0].slice(0, 120))
ok('vertical is H.264 High / yuv420p',
   /h264 \(High\)/.test(vprobe) && /yuv420p/.test(vprobe))
ok('vertical carries AAC 48kHz stereo',
   /aac/.test(vprobe) && /48000 Hz/.test(vprobe) && /stereo/.test(vprobe))

const vdecode = run(['-v', 'error', '-i', vert.received, '-f', 'null', '-'])
ok('vertical decodes with no errors',
   vdecode.status === 0 && !(vdecode.stderr ?? '').trim(),
   (vdecode.stderr ?? '').trim().split('\n')[0]?.slice(0, 60))

rmSync(work, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'Streaming pipeline verified.' : `${failures} check(s) failed.`}`)
process.exit(failures === 0 ? 0 : 1)
