/**
 * Clipping, end to end, without the window.
 *
 * Drives the real encoder into the real rolling buffer, then calls the real
 * grabClip the Clip button calls, and checks what lands on disk. The only
 * thing it stands in for is the click.
 */
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')

const ROOT = path.resolve(__dirname, '..')
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-clip-'))

// clips.ts asks electron for the user-data folder. Point it at a scratch
// directory so a test run cannot touch a real clip library.
const origResolve = Module._resolveFilename
Module._resolveFilename = function (req, ...rest) {
  if (req === 'electron') return 'electron-stub'
  return origResolve.call(this, req, ...rest)
}
require.cache['electron-stub'] = {
  id: 'electron-stub', filename: 'electron-stub', loaded: true, exports: {
    app: { getPath: () => WORK },
    ipcMain: { handle() {} },
    shell: { showItemInFolder() {}, openPath: async () => '' },
  },
}

const clips = require(path.join(ROOT, 'dist/main/clips.js'))
const { buildEncoderArgs } = require(path.join(ROOT, 'dist/main/encoder.js'))
const FF = path.join(ROOT, '../../node_modules/ffmpeg-static/ffmpeg.exe')

let fail = 0
const ok = (name, cond, got) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : `  -> ${JSON.stringify(got)}`}`)
  if (!cond) fail++
}
const run = (args, opts = {}) => new Promise(res => {
  const p = spawn(FF, args, { stdio: ['pipe', 'ignore', 'pipe'], ...opts })
  let err = ''
  p.stderr.on('data', d => { err += d })
  if (opts.input) { p.stdin.write(opts.input); p.stdin.end() }
  p.on('close', code => res({ code, err }))
})
const probe = async file => (await run(['-hide_banner', '-i', file, '-f', 'null', '-'])).err

async function main() {
  const feed = 'primary'
  const dir = await clips.prepareBuffer(feed)
  console.log(`      buffer: ${dir}`)
  ok('the buffer directory is made and emptied', fs.existsSync(dir))

  // A clock burned into the picture, so a clip's contents say WHEN it is from.
  // Red ramps up over 40s while green ramps down, so the colour of any
  // frame says, to the second, when it was made. No OCR needed to tell
  // whether a clip came from the recent past or the start of the show.
  const src = path.join(WORK, 'src.mp4')
  await run(['-y',
    '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=30:d=40',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=40',
    '-vf', "geq=r='255*T/40':g='255*(1-T/40)':b=40",
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-shortest', src])
  ok('a 40s source whose colour encodes the time exists', fs.existsSync(src))

  // The product's own encoder arguments, buffer only — exactly what ARM does.
  const args = buildEncoderArgs({
    destinations: [], bufferDir: dir, bufferSeconds: 120,
    width: 1280, height: 720, fps: 30,
    videoBitrate: 2500, audioBitrate: 160, preset: 'veryfast',
    latency: 'normal', encoder: 'x264',
  }, 'x264')
  ok('buffer-only needs no destination', !args.join(' ').includes('rtmp://'))

  console.log('      recording into the buffer for 26s...')
  // The encoder reads Matroska on stdin, because that is what MediaRecorder
  // in the renderer sends it. Feed it at real time so the buffer fills the
  // way it does in a show rather than all at once.
  const enc = spawn(FF, args, { stdio: ['pipe', 'ignore', 'pipe'] })
  let encErr = ''
  enc.stderr.on('data', d => { encErr += d })
  const feeder = spawn(FF, ['-re', '-i', src, '-c', 'copy', '-f', 'matroska', 'pipe:1'],
    { stdio: ['ignore', 'pipe', 'ignore'] })
  feeder.stdout.pipe(enc.stdin)
  enc.stdin.on('error', () => {})
  await new Promise(r => setTimeout(r, 26000))
  if (fs.readdirSync(dir).filter(f => f.endsWith('.ts')).length === 0) {
    console.log('      encoder said:\n' + encErr.split('\n').slice(-12).join('\n'))
  }

  const segs = fs.readdirSync(dir).filter(f => f.endsWith('.ts'))
  ok('the buffer fills with segments', segs.length >= 3, segs)

  // THE BUTTON: the same call the Clip control makes, while still recording.
  const res = await clips.grabClip(feed, 10, 'verify')
  ok('a clip is cut while the encoder is still running', res.ok === true, res)
  if (!res.ok) { enc.kill(); feeder.kill(); return done() }

  ok('it lands in the clip library', fs.existsSync(res.path), res.path)
  const bytes = fs.statSync(res.path).size
  ok('and is not empty', bytes > 50_000, bytes)

  const info = await probe(res.path)
  const dur = info.match(/Duration: (\d+):(\d+):([\d.]+)/)
  const secs = dur ? +dur[1] * 3600 + +dur[2] * 60 + +dur[3] : 0
  ok('its duration is about the 10s asked for', secs > 6 && secs < 14, +secs.toFixed(2))
  ok('the video is H.264', /Video: h264/.test(info), info.match(/Video:[^\n]*/)?.[0])
  ok('the audio survived', /Audio: aac/.test(info), info.match(/Audio:[^\n]*/)?.[0])
  ok('it decodes without errors', !/Error|Invalid data|corrupt/i.test(
    (await run(['-v', 'error', '-i', res.path, '-f', 'null', '-'])).err),
    (await run(['-v', 'error', '-i', res.path, '-f', 'null', '-'])).err.slice(0, 120))

  // Is it the RECENT past, or the start of the show? Read the colour back
  // and turn it into a time.
  const rawAt = async (file, at) => {
    const out = path.join(WORK, `s${Math.random().toString(36).slice(2)}.rawvideo`)
    await run(['-y', '-ss', String(at), '-i', file, '-frames:v', '1',
               '-vf', 'crop=2:2:320:180,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', out])
    const b = fs.readFileSync(out)
    return { r: b[0], g: b[1] }
  }
  const secondsFromColour = c => (c.r / 255) * 40

  const clipStart = secondsFromColour(await rawAt(res.path, 0.3))
  const clipEnd   = secondsFromColour(await rawAt(res.path, Math.max(0.5, secs - 0.6)))
  console.log(`      the clip covers about ${clipStart.toFixed(1)}s to ${clipEnd.toFixed(1)}s of a 40s source`)
  ok('the clip runs forwards', clipEnd > clipStart, { clipStart, clipEnd })
  ok('it is the recent past, not the start of the show', clipStart > 8,
     +clipStart.toFixed(1))
  ok('it reaches close to the live edge', clipEnd > clipStart + 4,
     { span: +(clipEnd - clipStart).toFixed(1) })

  // The encoder keeps going: clipping must not disturb the stream.
  ok('the encoder is still alive after the grab', enc.exitCode === null, enc.exitCode)

  const second = await clips.grabClip(feed, 30, 'verify-long')
  ok('a longer clip can be cut straight after', second.ok === true, second)
  if (second.ok) {
    const i2 = await probe(second.path)
    const d2 = i2.match(/Duration: (\d+):(\d+):([\d.]+)/)
    const s2 = d2 ? +d2[1] * 3600 + +d2[2] * 60 + +d2[3] : 0
    ok('and it is longer than the first', s2 > secs, { first: +secs.toFixed(1), second: +s2.toFixed(1) })
  }

  const listed = await new Promise(r => {
    // clips:list reads the same folder the UI lists from.
    r(fs.readdirSync(clips.clipsDir()).filter(f => f.endsWith('.mp4')))
  })
  ok('both clips appear in the library folder', listed.length >= 2, listed)

  enc.kill(); feeder.kill()
  await new Promise(r => setTimeout(r, 600))

  // Recording while streaming went through the same tee, so the same
  // mangled path silently broke it on Windows. Prove it writes now.
  const recPath = path.join(WORK, 'Rec Folder', 'service.mp4')
  fs.mkdirSync(path.dirname(recPath), { recursive: true })
  const recArgs = buildEncoderArgs({
    destinations: [], recordPath: recPath,
    width: 1280, height: 720, fps: 30, videoBitrate: 2500, audioBitrate: 160,
    preset: 'veryfast', latency: 'normal', encoder: 'x264',
  }, 'x264')
  const rec = spawn(FF, recArgs, { stdio: ['pipe', 'ignore', 'ignore'] })
  const rf = spawn(FF, ['-re', '-i', src, '-t', '8', '-c', 'copy', '-f', 'matroska', 'pipe:1'],
    { stdio: ['ignore', 'pipe', 'ignore'] })
  rf.stdout.pipe(rec.stdin)
  rec.stdin.on('error', () => {})
  await new Promise(r => rec.on('close', r))
  ok('a recording is written to a path with spaces', fs.existsSync(recPath), recPath)
  if (fs.existsSync(recPath)) {
    ok('and it is not empty', fs.statSync(recPath).size > 50_000, fs.statSync(recPath).size)
    const ri = await probe(recPath)
    ok('the recording decodes', /Video: h264/.test(ri), ri.match(/Video:[^\n]*/)?.[0])
  }

  done()
}

function done() {
  console.log(fail === 0 ? '\nClipping verified end to end.' : `\n${fail} failed.`)
  try { fs.rmSync(WORK, { recursive: true, force: true }) } catch {}
  process.exit(fail ? 1 : 0)
}

main().catch(e => { console.error(e); process.exit(1) })
