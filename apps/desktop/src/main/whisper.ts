import { spawn, spawnSync } from 'child_process'
import { app, ipcMain } from 'electron'
import { existsSync, mkdirSync, writeFileSync, unlinkSync, readdirSync, renameSync, statSync, createWriteStream, chmodSync } from 'fs'
import { join } from 'path'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'
import { WHISPER_MODELS } from '@glorycast/ai-core'
import { tmpdir } from 'os'

// ─────────────────────────────────────────────────────────────────────────────
// Whisper — local, offline speech recognition.
//
// Replaces the Web Speech API, which was the wrong foundation for this product
// in three ways: it ships every word of a service to Google's servers, it stops
// working without internet, and it can only ever hear the default microphone —
// never the soundboard feed, which is the one source that actually carries the
// preacher clearly.
//
// The renderer segments audio into utterances and hands us WAV files; we run
// whisper.cpp over each one and return the text. Per-utterance invocation keeps
// this simple and robust: a crashed transcription costs one sentence, not the
// whole service.
// ─────────────────────────────────────────────────────────────────────────────

export interface WhisperOptions {
  /** Model file id, e.g. "base.en". */
  model: string
  /** Prompt used to bias decoding toward scripture vocabulary. */
  prompt: string
  /** Worker threads. Defaults to half the cores so the encoder keeps its own. */
  threads?: number
}

export interface WhisperResult {
  text: string
  /** Seconds of wall clock the transcription took — surfaced to warn on lag. */
  elapsedSec: number
}

/** Where models live. Kept in userData so an app update never deletes them. */
export function modelsDirectory(): string {
  const dir = join(app.getPath('userData'), 'whisper-models')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

function modelPath(model: string): string {
  return join(modelsDirectory(), `ggml-${model}.bin`)
}

/**
 * Locate the whisper.cpp executable.
 *
 * Checked in order of how deliberate the choice is: an explicit override wins,
 * then a binary shipped beside the app, then whatever is on PATH.
 */
function resolveBinary(): string | null {
  const override = process.env.GLORYCAST_WHISPER_PATH
  if (override && existsSync(override)) return override

  const bundled = join(process.resourcesPath ?? '', 'whisper', binaryName())
  if (existsSync(bundled)) return bundled

  // One we fetched ourselves, ahead of anything on PATH: this is the build
  // we pinned, so it is the one whose behaviour we know.
  const fetched = findBinary(engineDirectory())
  if (fetched) return fetched

  const onPath = resolveFromPath(binaryName())
  if (onPath) return onPath

  return null
}

/**
 * Look up a binary on the system PATH. Node has no built-in equivalent of
 * `which`/`where` — `spawnSync` with `shell: true` lets the OS's own shell
 * resolve it exactly as a user's terminal would, including on Windows where
 * PATHEXT resolution (`.exe`, `.cmd`, etc.) isn't otherwise straightforward.
 */
function resolveFromPath(name: string): string | null {
  try {
    const cmd = process.platform === 'win32' ? `where ${name}` : `command -v ${name}`
    const result = spawnSync(cmd, { shell: true, encoding: 'utf8' })
    const found = result.stdout?.split(/\r?\n/).map(l => l.trim()).find(Boolean)
    return found && existsSync(found) ? found : null
  } catch {
    return null
  }
}

function binaryName(): string {
  return process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli'
}

export interface WhisperAvailability {
  ready: boolean
  binary: string | null
  /** Models actually present on disk. */
  installedModels: string[]
  detail: string
}

export function checkAvailability(): WhisperAvailability {
  const binary = resolveBinary()

  let installedModels: string[] = []
  try {
    installedModels = readdirSync(modelsDirectory())
      .filter(f => f.startsWith('ggml-') && f.endsWith('.bin'))
      .map(f => f.replace(/^ggml-|\.bin$/g, ''))
  } catch {
    installedModels = []
  }

  if (!binary) {
    return {
      ready: false,
      binary: null,
      installedModels,
      detail:
        'Whisper engine not found. Local transcription is unavailable — ' +
        'GloryCast will fall back to online recognition.',
    }
  }
  if (installedModels.length === 0) {
    return {
      ready: false,
      binary,
      installedModels,
      detail: 'No Whisper model installed. Download one in Settings → AI Services.',
    }
  }

  return { ready: true, binary, installedModels, detail: 'Local transcription ready.' }
}

// ─── Persistent server ───────────────────────────────────────────────────────
// whisper-cli loads the model from disk on every invocation. At ~142 MB for
// base.en that is one to three seconds of startup before a single word is
// transcribed — per utterance. Over a sermon that is the difference between
// scripture appearing while the verse is still being read and appearing after
// the preacher has moved on, and it is why slow utterances hit the timeout and
// vanished entirely.
//
// whisper-server loads the model once and stays resident, so each utterance
// costs only inference. We fall back to the CLI when the server binary is
// missing, so an older whisper.cpp build still works.

const SERVER_PORT = 8178
const SERVER_HOST = '127.0.0.1'

let _server: import('child_process').ChildProcess | null = null
let _serverModel: string | null = null
let _serverReady: Promise<boolean> | null = null

function serverBinary(): string | null {
  const cli = resolveBinary()
  if (!cli) return null
  const candidate = cli.replace(/whisper-cli(\.exe)?$/i, (_m, ext) => `whisper-server${ext ?? ''}`)
  return candidate !== cli && existsSync(candidate) ? candidate : null
}

export function shutdownWhisperServer(): void {
  if (_server && !_server.killed) {
    try { _server.kill() } catch { /* already gone */ }
  }
  _server = null
  _serverModel = null
  _serverReady = null
}

/** Start (or reuse) the server for `model`. Resolves false when unavailable. */
function ensureServer(model: string): Promise<boolean> {
  // A different model means the resident one is wrong — restart rather than
  // silently transcribing with whatever was loaded first.
  if (_server && _serverModel !== model) shutdownWhisperServer()
  if (_serverReady) return _serverReady

  const binary = serverBinary()
  const modelFile = modelPath(model)
  if (!binary || !existsSync(modelFile)) return Promise.resolve(false)

  _serverReady = new Promise<boolean>((resolve) => {
    try {
      _server = spawn(binary, [
        '-m', modelFile,
        '--host', SERVER_HOST,
        '--port', String(SERVER_PORT),
        '-t', String(Math.max(1, Math.floor((navigatorHardware() || 4) / 2))),
      ], { stdio: ['ignore', 'pipe', 'pipe'] })
      _serverModel = model

      _server.on('error', () => { shutdownWhisperServer(); resolve(false) })
      _server.on('exit', () => { _server = null; _serverModel = null; _serverReady = null })

      // Poll until it answers rather than guessing a fixed delay — model load
      // time varies hugely between base.en and a large model.
      const deadline = Date.now() + 60_000
      const probe = async () => {
        if (Date.now() > deadline) { shutdownWhisperServer(); resolve(false); return }
        try {
          const res = await fetch(`http://${SERVER_HOST}:${SERVER_PORT}/`, { method: 'GET' })
          if (res.status < 500) { resolve(true); return }
        } catch { /* not up yet */ }
        setTimeout(probe, 400)
      }
      setTimeout(probe, 400)
    } catch {
      shutdownWhisperServer()
      resolve(false)
    }
  })

  return _serverReady
}

/** Transcribe via the resident server. Returns null when it cannot be used. */
async function transcribeViaServer(
  wav: ArrayBuffer, options: WhisperOptions,
): Promise<WhisperResult | null> {
  if (!(await ensureServer(options.model))) return null

  const started = Date.now()
  try {
    const form = new FormData()
    form.append('file', new Blob([wav], { type: 'audio/wav' }), 'audio.wav')
    form.append('response_format', 'json')
    form.append('language', 'en')
    form.append('temperature', '0')
    if (options.prompt) form.append('prompt', options.prompt)

    const res = await fetch(`http://${SERVER_HOST}:${SERVER_PORT}/inference`, {
      method: 'POST',
      body: form,
    })
    if (!res.ok) return null

    const json: any = await res.json()
    const cleaned = cleanTranscript(String(json?.text ?? ''))
    if (!cleaned) return null

    return { text: cleaned, elapsedSec: (Date.now() - started) / 1000 }
  } catch {
    return null
  }
}

/** Transcribe one WAV buffer. Resolves to null when nothing intelligible. */
async function transcribe(wav: ArrayBuffer, options: WhisperOptions): Promise<WhisperResult | null> {
  const availability = checkAvailability()
  if (!availability.ready || !availability.binary) return null

  const model = modelPath(options.model)
  if (!existsSync(model)) return null

  // Resident server first — no model reload, so this is the fast path. Falls
  // through to the CLI when whisper-server is absent or failed to start.
  const viaServer = await transcribeViaServer(wav, options)
  if (viaServer) return viaServer

  // whisper.cpp reads from disk; a temp file per utterance is cheap and avoids
  // any stdin framing ambiguity.
  const file = join(tmpdir(), `glorycast-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`)
  writeFileSync(file, Buffer.from(wav))

  const started = Date.now()

  try {
    const text = await new Promise<string>((resolve, reject) => {
      const args = [
        '-m', model,
        '-f', file,
        '--output-txt', 'false',
        '--no-timestamps',
        '--language', 'en',
        // Bias decoding toward scripture vocabulary.
        '--prompt', options.prompt,
        '--threads', String(options.threads ?? Math.max(1, Math.floor((navigatorHardware() || 4) / 2))),
        // Suppress the "[BLANK_AUDIO]" style markers whisper emits on silence.
        '--no-prints',
        // whisper.cpp defaults to beam search (width 5) with temperature
        // fallback, which is noticeably slower on CPU than greedy decoding.
        // This is live scripture detection, not a transcript for the record —
        // matches go through fuzzy/regex lookup afterward, so exact wording
        // barely matters and latency matters a lot.
        '--beam-size', '1', '--best-of', '1',
      ]

      const proc = spawn(availability.binary as string, args, { stdio: ['ignore', 'pipe', 'pipe'] })

      let stdout = ''
      let stderr = ''
      proc.stdout?.on('data', (d: Buffer) => { stdout += d.toString() })
      proc.stderr?.on('data', (d: Buffer) => { stderr += d.toString() })

      // A single utterance must never hang the pipeline; if the model is too
      // slow for this machine we drop the sentence and keep listening.
      const timeout = setTimeout(() => {
        try { proc.kill('SIGKILL') } catch { /* already gone */ }
        reject(new Error('Transcription timed out'))
      }, 20000)

      proc.on('error', (err) => {
        clearTimeout(timeout)
        reject(err)
      })

      proc.on('close', (code) => {
        clearTimeout(timeout)
        if (code === 0) resolve(stdout)
        else reject(new Error(stderr.trim().split('\n').pop() ?? `whisper exited ${code}`))
      })
    })

    const cleaned = cleanTranscript(text)
    if (!cleaned) return null

    return { text: cleaned, elapsedSec: (Date.now() - started) / 1000 }
  } finally {
    try { unlinkSync(file) } catch { /* best effort */ }
  }
}

function navigatorHardware(): number {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return (require('os') as typeof import('os')).cpus().length
  } catch {
    return 4
  }
}

/**
 * Strip whisper.cpp's non-speech annotations.
 *
 * On silence or music the model emits bracketed markers, and on very short
 * segments it is prone to hallucinating stock phrases. Both would otherwise
 * flow straight into scripture detection as if they were spoken words.
 */
export function cleanTranscript(raw: string): string {
  let text = raw
    .replace(/\[[^\]]*\]/g, ' ')      // [BLANK_AUDIO], [MUSIC]
    .replace(/\([^)]*\)/g, ' ')       // (upbeat music)
    .replace(/\s+/g, ' ')
    .trim()

  // Common Whisper hallucinations on near-silence.
  const noise = [
    'thank you.', 'thanks for watching!', 'you', 'bye.', 'subtitles by',
    'thank you for watching.', '.', 'okay.',
  ]
  if (noise.includes(text.toLowerCase())) return ''

  return text
}


// ─── Getting a model onto the machine ────────────────────────────────────────
// Transcription needs two things: the whisper binary and a model. The UI has
// been telling people to "download one in Settings → AI Services" since the
// feature shipped, and nothing in Settings could download anything — so the
// signature feature of this product was unreachable unless you knew to drop a
// .bin into a folder nobody names.
//
// Models come from the whisper.cpp author's own Hugging Face repository, which
// is where whisper.cpp's own download scripts point.

const MODEL_HOST = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main'

/**
 * Only models this build knows about can be fetched.
 *
 * The id reaches here from the renderer and ends up in both a URL and a file
 * path, so it is matched against the built-in list rather than sanitised —
 * an allowlist cannot be talked around, and "../../" never matches an entry.
 */
function knownModel(model: string): { id: string; sizeMb: number } | null {
  return WHISPER_MODELS.find(m => m.id === model) ?? null
}

export interface DownloadProgress {
  model: string
  receivedMb: number
  totalMb: number
  /** 0–100, or -1 when the server did not say how big the file is. */
  percent: number
}

let _inFlight: { model: string; controller: AbortController } | null = null

export function cancelModelDownload(): void {
  _inFlight?.controller.abort()
}

/**
 * Download a model, reporting progress as it goes.
 *
 * Written to a .part file and renamed only once complete, so an interrupted
 * download can never leave something that looks like a working model — which
 * would fail later, mid-service, as a transcription error rather than an
 * obvious missing file.
 */
export async function downloadModel(
  model: string,
  onProgress: (p: DownloadProgress) => void,
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const known = knownModel(model)
  if (!known) return { ok: false, error: `Unknown model "${model}".` }

  const target = modelPath(known.id)
  if (existsSync(target)) return { ok: true, path: target }

  if (_inFlight) return { ok: false, error: `Already downloading ${_inFlight.model}.` }

  mkdirSync(modelsDirectory(), { recursive: true })
  const part = `${target}.part`
  const controller = new AbortController()
  _inFlight = { model: known.id, controller }

  try {
    const res = await fetch(`${MODEL_HOST}/ggml-${known.id}.bin`, {
      headers: { 'user-agent': 'GloryCast' },
      signal: controller.signal,
      redirect: 'follow',
    })
    if (!res.ok || !res.body) {
      return { ok: false, error: `Download failed: the server returned ${res.status}.` }
    }

    // Hugging Face serves these from a CDN that does send a length, but a
    // proxy in front of it may not. Fall back to the size we shipped.
    const header = Number(res.headers.get('content-length') ?? 0)
    const totalMb = header > 0 ? header / 1048576 : known.sizeMb

    let received = 0
    let lastReport = 0
    const body = Readable.fromWeb(res.body as never)
    body.on('data', (chunk: Buffer) => {
      received += chunk.length
      // Once every half-second: a progress bar does not need more, and the
      // renderer should not be woken for every 16 KB off the wire.
      const now = Date.now()
      if (now - lastReport < 500) return
      lastReport = now
      const receivedMb = received / 1048576
      onProgress({
        model: known.id,
        receivedMb,
        totalMb,
        percent: header > 0 ? Math.min(99, (received / header) * 100) : -1,
      })
    })

    await pipeline(body, createWriteStream(part))

    // A truncated response still completes the pipeline cleanly, so check the
    // size rather than trusting that no error was thrown.
    if (header > 0 && statSync(part).size !== header) {
      unlinkSync(part)
      return { ok: false, error: 'Download was incomplete. Check the connection and try again.' }
    }

    renameSync(part, target)
    onProgress({ model: known.id, receivedMb: totalMb, totalMb, percent: 100 })
    return { ok: true, path: target }
  } catch (err) {
    try { if (existsSync(part)) unlinkSync(part) } catch { /* nothing more to do */ }
    const aborted = err instanceof Error && err.name === 'AbortError'
    return {
      ok: false,
      error: aborted ? 'Download cancelled.' : err instanceof Error ? err.message : String(err),
    }
  } finally {
    _inFlight = null
  }
}

// ── The speech engine binary ────────────────────────────────────────────────
//
// whisper.cpp is MIT licensed, so redistributing a build is allowed, but the
// installers do not carry one: it is ~9 MB per platform that most of the
// matrix would never run. It is fetched once, on first use of voice
// detection, into userData - which an app update does not touch, so it
// survives upgrades like the models beside it.
//
// The binaries live on BUILD tags (b5907), never on the version tags
// (v1.9.6), which carry source only. Pinning a build keeps this honest: an
// upstream retag cannot silently change what a user downloads.
const WHISPER_BUILD = 'b5907'
const BINARY_HOST = `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_BUILD}`

/**
 * The archive for this machine, or null when upstream publishes none.
 *
 * There is deliberately no macOS entry: whisper.cpp ships no prebuilt macOS
 * CLI on any build tag. Saying so and pointing at Homebrew is honest;
 * downloading a Linux binary and watching it fail would not be.
 */
function engineArchive(): string | null {
  if (process.platform === 'win32') {
    return process.arch === 'arm64' ? 'whisper-bin-win-cpu-arm64.zip' : 'whisper-bin-x64.zip'
  }
  if (process.platform === 'linux') {
    return process.arch === 'arm64' ? 'whisper-bin-ubuntu-arm64.tar.gz' : 'whisper-bin-ubuntu-x64.tar.gz'
  }
  return null
}

/** Where a fetched engine lives. Beside the models, for the same reason. */
export function engineDirectory(): string {
  return join(app.getPath('userData'), 'whisper-bin')
}

/** What to tell someone whose machine cannot download an engine. */
export function engineAdvice(): string {
  if (process.platform === 'darwin') {
    return 'whisper.cpp publishes no ready-made macOS build. Install it with '
      + '"brew install whisper-cpp" and GloryCast will find it automatically.'
  }
  return 'No ready-made speech engine is published for this machine. Build '
    + 'whisper.cpp yourself and set GLORYCAST_WHISPER_PATH to its whisper-cli.'
}

/** True when this machine can fetch an engine at all. */
export function engineDownloadable(): boolean {
  return engineArchive() !== null
}

/**
 * Fetch and unpack the speech engine.
 *
 * Extraction uses the system's bsdtar, which ships with Windows 10+, macOS
 * and every mainstream Linux and reads both zip and tar.gz. That avoids
 * pulling an archive library into the main process for something used once.
 */
export async function downloadEngine(
  onProgress: (p: { receivedMb: number; totalMb: number; percent: number }) => void,
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const archive = engineArchive()
  if (!archive) return { ok: false, error: engineAdvice() }

  const existing = resolveBinary()
  if (existing) return { ok: true, path: existing }

  const dir = engineDirectory()
  mkdirSync(dir, { recursive: true })
  const part = join(dir, `${archive}.part`)

  try {
    const res = await fetch(`${BINARY_HOST}/${archive}`, {
      headers: { 'user-agent': 'GloryCast' },
      redirect: 'follow',
    })
    if (!res.ok || !res.body) {
      return { ok: false, error: `Could not fetch the speech engine: the server returned ${res.status}.` }
    }

    const header = Number(res.headers.get('content-length') ?? 0)
    const totalMb = header > 0 ? header / 1048576 : 9
    let received = 0
    let lastReport = 0
    const body = Readable.fromWeb(res.body as never)
    body.on('data', (chunk: Buffer) => {
      received += chunk.length
      const now = Date.now()
      if (now - lastReport < 500) return
      lastReport = now
      onProgress({
        receivedMb: received / 1048576,
        totalMb,
        percent: header > 0 ? Math.min(99, (received / header) * 100) : -1,
      })
    })
    await pipeline(body, createWriteStream(part))

    // A truncated response still completes the pipeline cleanly, so check
    // the size rather than trusting that nothing threw.
    if (header > 0 && statSync(part).size !== header) {
      unlinkSync(part)
      return { ok: false, error: 'The download was incomplete. Check the connection and try again.' }
    }

    const unpacked = await unpack(part, dir)
    if (!unpacked.ok) return unpacked
    try { unlinkSync(part) } catch { /* the engine is in place; this is tidying */ }

    const found = findBinary(dir)
    if (!found) {
      return { ok: false, error: 'The engine downloaded but no whisper-cli was found inside it.' }
    }
    if (process.platform !== 'win32') {
      try { chmodSync(found, 0o755) } catch { /* it will report itself if it cannot run */ }
    }
    onProgress({ receivedMb: totalMb, totalMb, percent: 100 })
    return { ok: true, path: found }
  } catch (err) {
    try { if (existsSync(part)) unlinkSync(part) } catch { /* nothing more to do */ }
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** Unpack with the system bsdtar, which reads zip and tar.gz alike. */
function unpack(archivePath: string, into: string): Promise<{ ok: true } | { ok: false; error: string }> {
  return new Promise(resolve => {
    const tar = process.platform === 'win32'
      ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
      : 'tar'
    const child = spawn(tar, ['-xf', archivePath, '-C', into], { windowsHide: true })
    let stderr = ''
    child.stderr?.on('data', (d: Buffer) => { stderr += d.toString() })
    child.on('error', e => resolve({ ok: false, error: `Could not unpack the engine: ${e.message}` }))
    child.on('close', code => resolve(code === 0
      ? { ok: true }
      : { ok: false, error: `Could not unpack the engine${stderr ? `: ${stderr.trim().slice(0, 160)}` : '.'}` }))
  })
}

/**
 * Find whisper-cli inside an unpacked engine.
 *
 * The Windows archive puts it in Release/ and the Linux one elsewhere, and
 * upstream has moved it before, so this looks rather than assumes.
 */
function findBinary(dir: string, depth = 0): string | null {
  if (depth > 3) return null
  let entries: string[]
  try { entries = readdirSync(dir) } catch { return null }

  const want = binaryName()
  for (const e of entries) if (e === want) return join(dir, e)

  for (const e of entries) {
    const full = join(dir, e)
    try { if (!statSync(full).isDirectory()) continue } catch { continue }
    const found = findBinary(full, depth + 1)
    if (found) return found
  }
  return null
}

export function registerWhisper(): void {
  ipcMain.handle('whisper:availability', () => checkAvailability())
  ipcMain.handle('whisper:models-dir', () => modelsDirectory())
  ipcMain.handle('whisper:cancel-download', () => { cancelModelDownload() })
  ipcMain.handle('whisper:engine-state', () => ({
    present: resolveBinary() !== null,
    downloadable: engineDownloadable(),
    advice: engineAdvice(),
  }))
  ipcMain.handle('whisper:download-engine', async event =>
    downloadEngine(p => {
      if (!event.sender.isDestroyed()) event.sender.send('whisper:engine-progress', p)
    }))

  ipcMain.handle('whisper:download-model', async (event, model: string) =>
    downloadModel(model, p => {
      // The window can be gone by the time a chunk lands — closing it
      // mid-download should not crash the main process.
      if (!event.sender.isDestroyed()) event.sender.send('whisper:download-progress', p)
    }),
  )

  ipcMain.handle(
    'whisper:transcribe',
    async (_event, payload: { wav: ArrayBuffer; model: string; prompt: string }) => {
      try {
        const result = await transcribe(payload.wav, {
          model: payload.model,
          prompt: payload.prompt,
        })
        return { ok: true as const, result }
      } catch (err) {
        return {
          ok: false as const,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    },
  )
}
