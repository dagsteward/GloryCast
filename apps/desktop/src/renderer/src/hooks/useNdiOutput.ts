/**
 * Sending the programme out as an NDI source.
 *
 * Why this exists: a producer wants GloryCast's output inside Zoom, Teams
 * or Meet. Those take a webcam and nothing else, and presenting as a webcam
 * means shipping a signed driver on Windows and a system extension on
 * macOS. NDI's own free Virtual Input already does exactly that bridging,
 * so sending NDI buys the whole conferencing story for a fraction of the
 * work — the producer installs NDI Tools once and picks "NDI Video" in
 * Zoom's camera list.
 *
 * The cost of a frame is paid out of programme's budget, so the resolution
 * is the operator's choice and the UI is honest about what each one costs.
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { getCompositor } from './useCompositor'
import { getAudioMixer } from './useAudioMixer'

export type NdiSize = '720p' | '1080p' | '1440p' | '4k'

/**
 * Measured on this machine's integrated graphics — readback plus the hop to
 * the main process, 90 frames a run, against a 33.3 ms budget at 30fps:
 *
 *      720p   7.5 ms   22%    65 fps sustained
 *      900p  10.5 ms   32%    54 fps
 *     1080p  15.6 ms   47%    43 fps   (26.6 ms on a colder run — it varies)
 *     1440p  25.3 ms   76%    30 fps
 *       4K   58.2 ms  175%    15 fps
 *
 * A discrete GPU reads back considerably faster, so this is the floor case,
 * not the norm. Two things follow.
 *
 * Quality is available: 1080p is comfortable and 1440p works, so an operator
 * feeding a second production machine, a hardware decoder or a recorder is
 * not held to a conferencing resolution.
 *
 * And 4K is real but honest about itself. It cannot hold 30fps on this
 * hardware and would eat programme's budget whole, so it carries its own
 * frame rate rather than pretending — 4K at 15fps is a true 4K feed, and
 * a 4K button that silently dropped half the frames would not be.
 */
export const NDI_SIZES: Record<NdiSize, {
  width: number; height: number; label: string
  /** The highest rate this size can actually hold on the floor-case machine. */
  maxFps: number
  cost: string
  tone: 'easy' | 'fine' | 'heavy'
  /** Who this size is for, since the answer differs sharply by size. */
  who: string
}> = {
  '720p': {
    width: 1280, height: 720, label: '720p', maxFps: 60,
    cost: 'about a fifth of the frame budget',
    tone: 'easy',
    who: 'Zoom, Teams and Meet, which downscale an incoming camera anyway.',
  },
  '1080p': {
    width: 1920, height: 1080, label: '1080p', maxFps: 30,
    cost: 'roughly half the frame budget',
    tone: 'fine',
    who: 'Full HD into another switcher, a recorder or a hardware decoder.',
  },
  '1440p': {
    width: 2560, height: 1440, label: '1440p', maxFps: 30,
    cost: 'about three quarters of the frame budget',
    tone: 'heavy',
    who: 'A dedicated receiver on a fast network. Watch programme for judder.',
  },
  '4k': {
    width: 3840, height: 2160, label: '4K', maxFps: 15,
    cost: 'more than a whole 30fps budget — hence 15fps',
    tone: 'heavy',
    who: 'Mastering to a 4K recorder. Not for conferencing: Zoom and Teams '
       + 'cap an incoming camera at 1080p, so the extra pixels are thrown away '
       + 'before they leave the machine.',
  },
}

const SENDER_ID = 'program'

interface NdiOutputState {
  enabled: boolean
  /** Whether the mix is reaching NDI, and why not if it is not. */
  audioRunning: boolean
  audioError: string | null
  /** Samples per channel handed over, so the panel can prove sound is moving. */
  audioSamples: number
  /** The context's real rate — 44.1k machines exist, and assuming 48k misreports the time. */
  audioRate: number
  /** What the source is called on the network, and in Zoom's camera list. */
  name: string
  size: NdiSize
  fps: number

  /** Null until checked; then why sending is impossible, or null if it is. */
  error: string | null
  /** Whether a runtime was found at all, as opposed to found and broken. */
  runtimeMissing: boolean
  /** How many receivers are watching. 0 means nobody has connected yet. */
  connections: number
  framesSent: number

  setName: (name: string) => void
  setSize: (size: NdiSize) => void
  setFps: (fps: number) => void
  enable: () => Promise<void>
  disable: () => Promise<void>
  refresh: () => Promise<void>
}

export const useNdiOutput = create<NdiOutputState>()(persist((set, get) => ({
  enabled: false,
  audioRunning: false,
  audioError: null,
  audioSamples: 0,
  audioRate: 48000,
  name: 'GloryCast Programme',
  size: '720p',
  fps: 30,
  error: null,
  runtimeMissing: false,
  connections: 0,
  framesSent: 0,

  setName: name => set({ name: name.slice(0, 64) }),

  // A size or rate change has to go through a restart: the sender declares
  // its frame geometry to receivers when it is created, and NDI Virtual
  // Input in particular does not renegotiate mid-stream.
  setSize: size => {
    // A size that cannot hold the current rate takes its own, rather than
    // accepting a number it will miss every frame of.
    const max = NDI_SIZES[size].maxFps
    set({ size, fps: Math.min(get().fps, max) })
    if (get().enabled) { void get().disable().then(() => get().enable()) }
  },
  setFps: fps => {
    set({ fps: Math.max(1, Math.min(NDI_SIZES[get().size].maxFps, Math.round(fps))) })
    if (get().enabled) { void get().disable().then(() => get().enable()) }
  },

  async enable() {
    const send = window.glorycast?.ndi?.send
    if (!send) {
      set({ error: 'This build cannot send NDI.', runtimeMissing: true })
      return
    }

    const probe = await send.available()
    if (!probe.ok) {
      set({ error: probe.error, runtimeMissing: probe.runtime === null, enabled: false })
      return
    }

    const { name, size, fps } = get()
    const dims = NDI_SIZES[size]
    const started = await send.start({
      id: SENDER_ID, name, width: dims.width, height: dims.height, fps,
    })
    if (!started.ok) {
      set({ error: started.error, enabled: false })
      return
    }

    const compositor = getCompositor()
    if (!compositor) {
      await send.stop(SENDER_ID)
      set({ error: 'The compositor is not running yet.', enabled: false })
      return
    }

    let n = 0
    compositor.attachProgramTap({
      width: dims.width,
      height: dims.height,
      fps,
      onFrame: (data, width, height) => {
        // The buffer is reused between frames, and the IPC hop copies it,
        // so it can be handed over directly rather than cloned here.
        send.frame({ id: SENDER_ID, width, height, data })
        // Counting every frame into the store would re-render the whole UI
        // thirty times a second for a number nobody reads that fast.
        if (++n % 30 === 0) set({ framesSent: n })
      },
    })

    // Audio is attached after the video, and its failure is not fatal: a
    // picture with no sound is a problem the operator can see and work
    // around, but losing the picture because the mixer was not running yet
    // would be worse than the thing it was meant to fix.
    try {
      await getAudioMixer()?.attachProgrammeAudioTap(block => {
        // Planar float32, laid out channel after channel, which is what NDI
        // reads directly — no interleaving and no conversion on the way.
        const { channels, samples, sampleRate } = block
        if (get().audioRate !== sampleRate) set({ audioRate: sampleRate })
        const flat = new Float32Array(channels.length * samples)
        for (let c = 0; c < channels.length; c++) flat.set(channels[c], c * samples)
        send.audio({
          id: SENDER_ID,
          channels: channels.length,
          samples,
          rate: sampleRate,
          data: new Uint8Array(flat.buffer),
        })
      })
      set({ audioRunning: true })
    } catch (err) {
      set({ audioRunning: false, audioError: err instanceof Error ? err.message : String(err) })
    }

    set({ enabled: true, error: null, runtimeMissing: false, framesSent: 0 })
  },

  async disable() {
    getCompositor()?.attachProgramTap(null)
    await getAudioMixer()?.attachProgrammeAudioTap(null)
    await window.glorycast?.ndi?.send?.stop(SENDER_ID)
    set({ enabled: false, connections: 0, audioRunning: false, audioError: null })
  },

  async refresh() {
    const send = window.glorycast?.ndi?.send
    if (!send) return
    const rows = await send.status()
    const mine = rows.find(r => r.id === SENDER_ID)
    set({ connections: mine?.connections ?? 0, audioSamples: mine?.audioSamples ?? 0 })
  },
}), {
  name: 'gc-ndi-output',
  version: 2,
  /**
   * A stored size that no longer exists is not a cosmetic problem: every
   * read goes through NDI_SIZES[size], so one stale string takes the whole
   * panel down with `undefined.maxFps` and the operator sees a blank space
   * where the control used to be. Caught by a test machine that had '900p'
   * persisted from a build where that size existed — which is precisely
   * what an upgrade looks like.
   */
  migrate: (stored: unknown) => {
    const s = (stored ?? {}) as Partial<{ name: string; size: string; fps: number }>
    const size: NdiSize = (s.size && s.size in NDI_SIZES) ? s.size as NdiSize : '720p'
    return {
      name: typeof s.name === 'string' && s.name.trim() ? s.name : 'GloryCast Programme',
      size,
      fps: Math.max(1, Math.min(NDI_SIZES[size].maxFps, Math.round(Number(s.fps) || 30))),
    }
  },
  // Belt and braces: migrate only runs when the version differs, and a
  // future size could be removed without anyone remembering to bump it.
  onRehydrateStorage: () => state => {
    if (!state) return
    if (!(state.size in NDI_SIZES)) state.size = '720p'
    state.fps = Math.max(1, Math.min(NDI_SIZES[state.size].maxFps, state.fps || 30))
  },
  // Deliberately not persisting `enabled`: an app that starts sending on
  // launch, before the operator has looked at it, is a surprise on a
  // service morning. Settings persist; the switch does not.
  partialize: s => ({ name: s.name, size: s.size, fps: s.fps }),
}))
