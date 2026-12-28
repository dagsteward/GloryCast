/**
 * Sending GloryCast's output as an NDI source.
 *
 * The point of this is not NDI for its own sake. It is the shortest honest
 * route to "put the programme into Zoom, Teams or Meet": NDI's own free
 * Virtual Input bridges any NDI source onto the machine as a webcam, so a
 * producer picks "NDI Video" in Zoom's camera list and sees the programme.
 * The alternative — shipping a real virtual-camera driver — needs a signed
 * kernel-adjacent filter on Windows and a system extension on macOS, which
 * is weeks of work gated behind certificates we do not have.
 *
 * Structure deliberately mirrors ndiReceive.ts, so there is one obvious
 * place to look for NDI code and one place the runtime is found.
 *
 *
 * On resolution, which decides whether this works at all
 *
 * A frame reaches the sender by being read back off the GPU and copied
 * across the process boundary, and both costs scale with pixel count.
 * Measured on this machine's integrated graphics, 90 frames a run:
 *
 *     720p   6.96 ms/frame    21% of a 30fps budget    67 fps sustained
 *     900p  11.97 ms/frame    36%                      50 fps
 *    1080p  26.57 ms/frame    80%                      29 fps
 *
 * 1080p leaves four fifths of the frame budget gone before a single pixel
 * is composited, and the readback stalls the GPU while it happens — so it
 * is offered, but it costs programme smoothness and the UI says so. 720p
 * is the default because it is both comfortable and correct: Zoom and
 * Teams downscale an incoming webcam regardless, so sending more pixels
 * buys the viewer nothing and costs the operator frames.
 */
import { ipcMain, type BrowserWindow } from 'electron'
import { findNdiRuntime } from './ndiReceive'
import { defineNdiStructs } from './ndiTypes'

/* ── The slice of the NDI C API that sending needs ────────────────────── */

interface SendApi {
  initialize: () => boolean
  sendCreate: (settings: unknown) => unknown
  sendVideoAsync: (send: unknown, frame: Record<string, unknown> | null) => void
  /**
   * Synchronous, unlike video: it returns once NDI has taken the samples, so
   * there is no buffer to keep alive afterwards. Audio is small enough that
   * the copy costs nothing worth measuring.
   */
  sendAudio: (send: unknown, frame: Record<string, unknown>) => void
  sendConnections: (send: unknown, timeoutMs: number) => number
  sendDestroy: (send: unknown) => void
}

let _api: SendApi | null = null
let _loadError: string | null = null

/**
 * FourCC for RGBA, which is what readPixels gives us.
 *
 * This said BGRA until a loopback test read the bars back as
 * white|cyan|yellow|green|magenta|blue|red where SMPTE is
 * white|yellow|cyan|green|magenta|red|blue — red and blue transposed, in
 * exactly the pattern a mislabelled channel order produces. The bytes were
 * always RGBA; only the label was wrong, so NDI dutifully swapped them for
 * every receiver. Declaring the truth costs nothing and removes the need
 * to swizzle anywhere.
 */
const NDI_FOURCC_RGBA = 0x41424752 // 'RGBA', little-endian

function api(): SendApi | null {
  if (_api || _loadError) return _api
  const dll = findNdiRuntime()
  if (!dll) { _loadError = 'No NDI runtime found on this machine.'; return null }

  try {
    // Required at run time only, so a machine with no NDI runtime still boots.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const koffi = require('koffi')
    const lib = koffi.load(dll)

    // Shared with ndiReceive: koffi's type registry is global to the
    // process and refuses a second registration of the same name.
    defineNdiStructs(koffi)

    _api = {
      initialize:      lib.func('bool NDIlib_initialize()'),
      sendCreate:      lib.func('void * NDIlib_send_create(const NDIlib_send_create_t *)'),
      sendVideoAsync:  lib.func('void NDIlib_send_send_video_async_v2(void *, const NDIlib_video_frame_v2_t *)'),
      sendAudio:       lib.func('void NDIlib_send_send_audio_v2(void *, const NDIlib_audio_frame_v2_t *)'),
      sendConnections: lib.func('int NDIlib_send_get_no_connections(void *, uint32_t)'),
      sendDestroy:     lib.func('void NDIlib_send_destroy(void *)'),
    }
    if (!_api.initialize()) {
      _api = null
      _loadError = 'NDIlib_initialize failed — the CPU may be unsupported.'
    }
  } catch (e) {
    _loadError = `Could not load the NDI runtime: ${(e as Error).message}`
    _api = null
  }
  return _api
}

/* ── One sender per feed ──────────────────────────────────────────────── */

interface Sender {
  handle: unknown
  name: string
  width: number
  height: number
  fps: number
  /** Frames handed to NDI since this sender started. */
  sent: number
  /** Audio samples handed over, per channel — the proof sound is flowing. */
  audioSamples: number
  /** How many receivers are watching, refreshed as frames go out. */
  connections: number
  /**
   * send_video_async_v2 returns before NDI has finished reading the buffer,
   * so the buffer must outlive the call. Holding the previous frame until
   * the next one is sent is exactly the guarantee NDI documents, and
   * dropping it early is a use-after-free that shows as tearing or a crash.
   */
  held: Buffer | null
  /** Connection count is a lock, so it is polled rather than read per frame. */
  lastPoll: number
}

const _senders = new Map<string, Sender>()

export function sendAvailable(): { ok: boolean; runtime: string | null; error: string | null } {
  const runtime = findNdiRuntime()
  if (!runtime) {
    return {
      ok: false,
      runtime: null,
      error: 'No NDI runtime is installed. NDI output needs the free NDI Tools '
           + 'from ndi.video — GloryCast is not permitted to redistribute it.',
    }
  }
  const ready = api() !== null
  return { ok: ready, runtime, error: ready ? null : _loadError }
}

function startSender(id: string, name: string, width: number, height: number, fps: number): string | null {
  const a = api()
  if (!a) return _loadError ?? 'NDI unavailable'
  stopSender(id)

  // clock_video makes NDI pace the output itself, so a feed arriving in
  // bursts still leaves at a steady rate — which is what a receiver expects
  // and what keeps Zoom from showing judder on an otherwise fine stream.
  const handle = a.sendCreate({
    p_ndi_name: name,
    p_groups: null,
    clock_video: true,
    clock_audio: false,
  })
  if (!handle) return 'NDIlib_send_create returned nothing'

  _senders.set(id, {
    handle, name, width, height, fps,
    sent: 0, audioSamples: 0, connections: 0, held: null, lastPoll: 0,
  })
  return null
}

function stopSender(id: string): void {
  const s = _senders.get(id)
  if (!s) return
  const a = api()
  // A null frame tells NDI to finish with whatever buffer it still holds,
  // which has to happen before the buffer is dropped and before destroy.
  if (a) { try { a.sendVideoAsync(s.handle, null) } catch { /* shutting down */ } }
  s.held = null
  if (a) { try { a.sendDestroy(s.handle) } catch { /* shutting down */ } }
  _senders.delete(id)
}

/**
 * Push one frame. Returns the number of receivers watching, or -1 if the
 * sender is gone, so the renderer can stop reading pixels when nobody is
 * there to see them.
 */
function pushAudio(id: string, data: Buffer, channels: number, samples: number, rate: number): void {
  const s = _senders.get(id)
  const a = api()
  if (!s || !a) return

  // Planar float32: every sample of channel 0, then every sample of channel 1.
  // That is the layout Web Audio hands out, so nothing is interleaved or
  // converted on the way through — the stride is simply the channel length.
  const expected = channels * samples * 4
  if (data.length < expected) return

  try {
    a.sendAudio(s.handle, {
      sample_rate: rate,
      no_channels: channels,
      no_samples: samples,
      timecode: 0n as unknown as number,  // 0 lets NDI timestamp it, as with video
      p_data: data,
      channel_stride_in_bytes: samples * 4,
      p_metadata: null,
      timestamp: 0n as unknown as number,
    })
    s.audioSamples += samples
  } catch {
    // A failed audio frame is a gap, not a reason to tear the sender down —
    // losing a few milliseconds of sound beats dropping the video with it.
  }
}

function pushFrame(id: string, data: Buffer, width: number, height: number): number {
  const s = _senders.get(id)
  const a = api()
  if (!s || !a) return -1

  const expected = width * height * 4
  if (data.length < expected) return s.connections   // a short frame is a dropped frame, not a crash

  if (width !== s.width || height !== s.height) {
    s.width = width
    s.height = height
  }

  try {
    a.sendVideoAsync(s.handle, {
      xres: width,
      yres: height,
      FourCC: NDI_FOURCC_RGBA,
      frame_rate_N: s.fps * 1000,
      frame_rate_D: 1000,
      picture_aspect_ratio: 0,   // 0 means "derive it from the resolution"
      frame_format_type: 1,      // progressive
      timecode: 0n as unknown as number,  // 0 lets NDI timestamp it
      p_data: data,
      line_stride_in_bytes: width * 4,
      p_metadata: null,
      timestamp: 0n as unknown as number,
    })
  } catch {
    return s.connections
  }

  // Only now is the previous buffer certainly finished with.
  s.held = data
  s.sent++

  const now = Date.now()
  if (now - s.lastPoll > 1000) {
    s.lastPoll = now
    try { s.connections = a.sendConnections(s.handle, 0) } catch { /* keep the last figure */ }
  }
  return s.connections
}

export function registerNdiSend(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('ndi:send:available', () => sendAvailable())

  ipcMain.handle('ndi:send:start', (_e, args: {
    id: string; name: string; width: number; height: number; fps: number
  }) => {
    const error = startSender(
      String(args.id), String(args.name),
      Math.max(16, Math.round(args.width)),
      Math.max(16, Math.round(args.height)),
      Math.max(1, Math.min(60, Math.round(args.fps))),
    )
    return { ok: error === null, error }
  })

  ipcMain.on('ndi:send:audio', (_e, p: {
    id: string; channels: number; samples: number; rate: number; data: ArrayBuffer | Uint8Array
  }) => {
    try {
      pushAudio(p.id, Buffer.from(p.data as ArrayBuffer), p.channels, p.samples, p.rate)
    } catch {
      // Same reasoning as a dropped audio frame: never let it reach the window.
    }
  })

  ipcMain.on('ndi:send:frame', (_e, args: {
    id: string; width: number; height: number; data: Uint8Array
  }) => {
    pushFrame(String(args.id), Buffer.from(args.data.buffer, args.data.byteOffset, args.data.byteLength),
              Math.round(args.width), Math.round(args.height))
  })

  ipcMain.handle('ndi:send:stop', (_e, id: string) => { stopSender(String(id)); return true })

  ipcMain.handle('ndi:send:status', () => [..._senders.entries()].map(([id, s]) => ({
    id, name: s.name, width: s.width, height: s.height, fps: s.fps,
    sent: s.sent, audioSamples: s.audioSamples, connections: s.connections,
  })))

  void getWindow
}

/** Tear every sender down, for app shutdown. */
export function stopAllNdiSenders(): void {
  for (const id of [..._senders.keys()]) stopSender(id)
}
