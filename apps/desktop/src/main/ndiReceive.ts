/**
 * Receiving NDI video.
 *
 * Discovery (ndi.ts) only ever listed senders over mDNS — it could name a
 * source and nothing more, so the NDI tab found cameras it could not open.
 * This is the half that actually pulls pixels.
 *
 * NDI is a closed protocol with no wire-format implementation we can ship,
 * and FFmpeg dropped libndi in 2021 at NewTek's request, so the only route
 * is the official runtime. We do not redistribute it: we look for a copy
 * already on the machine, which in practice means the NDI Tools runtime or
 * one bundled by vMix, OBS or similar. Calling it through koffi avoids a
 * native addon that would need rebuilding for every Electron release.
 */
import { ipcMain, type BrowserWindow } from 'electron'
import { existsSync } from 'node:fs'
import { defineNdiStructs } from './ndiTypes'

/** Where an NDI runtime is normally found, best first. */
const RUNTIME_CANDIDATES = [
  'C:/Program Files/NDI/NDI 6 Runtime/v6/Processing.NDI.Lib.x64.dll',
  'C:/Program Files/NDI/NDI 5 Runtime/v5/Processing.NDI.Lib.x64.dll',
  'C:/Program Files/NDI/NDI 4 Runtime/v4/Processing.NDI.Lib.x64.dll',
  'C:/Program Files (x86)/vMix/ndi/x64/Processing.NDI.Lib.dll',
  'C:/Program Files/obs-studio/obs-plugins/64bit/Processing.NDI.Lib.x64.dll',
]

export function findNdiRuntime(): string | null {
  const fromEnv = process.env.NDI_RUNTIME_DIR_V6 ?? process.env.NDI_RUNTIME_DIR_V5
  if (fromEnv) {
    for (const n of ['Processing.NDI.Lib.x64.dll', 'Processing.NDI.Lib.dll']) {
      const p = `${fromEnv.replace(/\\/g, '/')}/${n}`
      if (existsSync(p)) return p
    }
  }
  return RUNTIME_CANDIDATES.find(existsSync) ?? null
}

/* ── The slice of the NDI C API we need ───────────────────────────────── */

interface NdiApi {
  initialize: () => boolean
  recvCreate: (settings: unknown) => unknown
  recvCapture: (
    recv: unknown,
    frame: Record<string, unknown>,
    audio: Record<string, unknown> | null,
    m: null,
    ms: number,
  ) => number
  recvFreeVideo: (recv: unknown, frame: unknown) => void
  recvFreeAudio: (recv: unknown, frame: unknown) => void
  recvDestroy: (recv: unknown) => void
  decode: (ptr: unknown, type: string, len: number) => Buffer
}

let _api: NdiApi | null = null
let _loadError: string | null = null

function api(): NdiApi | null {
  if (_api || _loadError) return _api
  const dll = findNdiRuntime()
  if (!dll) { _loadError = 'No NDI runtime found on this machine.'; return null }

  try {
    // Required at run time only, so a machine with no NDI runtime still boots.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const koffi = require('koffi')
    const lib = koffi.load(dll)

    // Shared with ndiSend: koffi's type registry is global to the process
    // and refuses a second registration of the same name.
    defineNdiStructs(koffi)

    _api = {
      initialize:    lib.func('bool NDIlib_initialize()'),
      recvCreate:    lib.func('void * NDIlib_recv_create_v3(const NDIlib_recv_create_v3_t *)'),
      recvCapture:   lib.func('int NDIlib_recv_capture_v2(void *, _Out_ NDIlib_video_frame_v2_t *, _Out_ NDIlib_audio_frame_v2_t *, void *, uint32_t)'),
      recvFreeAudio: lib.func('void NDIlib_recv_free_audio_v2(void *, const NDIlib_audio_frame_v2_t *)'),
      recvFreeVideo: lib.func('void NDIlib_recv_free_video_v2(void *, const NDIlib_video_frame_v2_t *)'),
      recvDestroy:   lib.func('void NDIlib_recv_destroy(void *)'),
      decode:        koffi.decode,
    }
    if (!_api.initialize()) { _api = null; _loadError = 'NDIlib_initialize failed — the CPU may be unsupported.' }
  } catch (e) {
    _loadError = `Could not load the NDI runtime: ${(e as Error).message}`
    _api = null
  }
  return _api
}

/* ── Receivers ────────────────────────────────────────────────────────── */

interface Receiver {
  id: string
  handle: unknown
  timer: NodeJS.Timeout
  width: number
  height: number
  frames: number
  /** Samples per channel received, so a silent source is distinguishable
   *  from one sending no audio at all. */
  audioSamples: number
}

const _receivers = new Map<string, Receiver>()

/**
 * Polls with a zero timeout rather than blocking. NDIlib_recv_capture_v2
 * blocks for its timeout, and on the main thread that would freeze the whole
 * window between frames — a 12fps source would stall the UI for 80ms at a
 * time. Zero returns immediately whether or not a frame is ready.
 */
function startPump(win: BrowserWindow, r: Receiver, a: NdiApi): void {
  r.timer = setInterval(() => {
    const frame: Record<string, unknown> = {}
    const audio: Record<string, unknown> = {}
    const type = a.recvCapture(r.handle, frame, audio, null, 0)

    // 2 is audio. Sources that carry sound deliver it interleaved with the
    // picture on the same capture call, so ignoring it does not merely lose
    // the sound — it leaves NDI's buffers unfreed.
    if (type === 2) {
      const channels = audio.no_channels as number
      const samples = audio.no_samples as number
      try {
        if (channels > 0 && samples > 0) {
          const stride = audio.channel_stride_in_bytes as number
          const raw = a.decode(audio.p_data, 'uint8_t', stride * channels)
          r.audioSamples += samples
          if (!win.isDestroyed()) {
            win.webContents.send('ndi:audio', {
              id: r.id,
              channels,
              samples,
              rate: audio.sample_rate as number,
              stride,
              data: raw,
            })
          }
        }
      } finally {
        a.recvFreeAudio(r.handle, audio)
      }
      return
    }

    if (type !== 1) return

    const w = frame.xres as number
    const h = frame.yres as number
    const stride = frame.line_stride_in_bytes as number
    try {
      const raw = a.decode(frame.p_data, 'uint8_t', stride * h)
      // Rows can be padded, and ImageData cannot be: repack when they differ.
      let data: Buffer
      if (stride === w * 4) {
        data = raw
      } else {
        data = Buffer.allocUnsafe(w * h * 4)
        for (let y = 0; y < h; y++) raw.copy(data, y * w * 4, y * stride, y * stride + w * 4)
      }
      r.width = w; r.height = h; r.frames++
      if (!win.isDestroyed()) win.webContents.send('ndi:frame', { id: r.id, width: w, height: h, data })
    } finally {
      a.recvFreeVideo(r.handle, frame)
    }
  }, 1000 / 60)
}

export function registerNdiReceive(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('ndi:receive-available', () => {
    const dll = findNdiRuntime()
    api()
    return { available: Boolean(_api), runtime: dll, error: _loadError }
  })

  ipcMain.handle('ndi:open', (_e, payload: { id: string; name: string; url?: string }) => {
    const a = api()
    if (!a) return { ok: false, error: _loadError ?? 'NDI unavailable.' }
    if (_receivers.has(payload.id)) return { ok: true, already: true }

    const win = getWindow()
    if (!win) return { ok: false, error: 'No window to deliver frames to.' }

    const handle = a.recvCreate({
      source_to_connect_to: { p_ndi_name: payload.name, p_url_address: payload.url || null },
      color_format: 2,        // RGBX_RGBA — goes straight into an ImageData
      bandwidth: 100,         // highest; the preview proxy is not good enough for programme
      allow_video_fields: false,
      p_ndi_recv_name: 'GloryCast',
    })
    if (!handle) return { ok: false, error: `Could not open "${payload.name}".` }

    const r: Receiver = { id: payload.id, handle, timer: null as never, width: 0, height: 0, frames: 0, audioSamples: 0 }
    _receivers.set(payload.id, r)
    startPump(win, r, a)
    return { ok: true }
  })

  ipcMain.handle('ndi:close', (_e, id: string) => {
    const r = _receivers.get(id)
    if (!r) return { ok: true }
    clearInterval(r.timer)
    _receivers.delete(id)
    const a = api()
    if (a) a.recvDestroy(r.handle)
    return { ok: true }
  })

  ipcMain.handle('ndi:stats', (_e, id: string) => {
    const r = _receivers.get(id)
    return r ? { frames: r.frames, width: r.width, height: r.height } : null
  })
}

/** Called on quit so a receiver never outlives the window. */
export function stopAllNdiReceivers(): void {
  const a = _api
  for (const r of _receivers.values()) {
    clearInterval(r.timer)
    if (a) a.recvDestroy(r.handle)
  }
  _receivers.clear()
}
