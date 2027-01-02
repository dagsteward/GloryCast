// ─────────────────────────────────────────────────────────────────────────────
// AudioMixer — the audio half of program output.
//
// Mirrors the Compositor: sources go in, one bus comes out, and that bus is
// what the encoder muxes alongside the composited video. Built on Web Audio so
// gain, muting and metering all happen on the audio thread rather than in
// React.
//
// Signal path per channel:
//   MediaStreamSource → gain (fader) → analyser (metering) → master
// and the master carries its own gain plus a limiter, because a church desk
// feed WILL clip at some point and clipping the stream is unrecoverable.
// ─────────────────────────────────────────────────────────────────────────────

import { ProgrammeAudioTap, type AudioTapBlock } from './audioTap'

export interface ChannelState {
  id: string
  label: string
  /** Linear gain, 0..2 (unity = 1). */

  gain: number
  muted: boolean
  soloed: boolean
  /** True when the channel's source actually carries audio. */
  hasSignal: boolean
  /** Stereo position, -1 (hard left) .. 1 (hard right). */
  pan: number
  /** Lip-sync delay in milliseconds, 0..1000. */
  delayMs: number
  /**
   * Follow video: the channel is heard only while its source is on
   * programme, and silent otherwise.
   *
   * This is the setting that stops a camera's open microphone leaking the
   * gallery, a side conversation or a backing track into the mix the whole
   * time it is merely in preview. Off by default — a desk feed or a lapel
   * mic is not tied to a camera and should stay up whatever is on screen.
   */
  followVideo: boolean
  /**
   * Three-band EQ in dB, -12..12.
   *
   * Chosen over a parametric EQ deliberately: a volunteer at a church desk
   * needs "less boom, more clarity", not frequency and Q controls. The bands
   * are fixed at the points that matter for spoken word — low shelf tames
   * handling noise and room rumble, mid is presence, high shelf is air.
   */
  eq: { low: number; mid: number; high: number }
}

/** Instantaneous level readings for one channel, in dBFS. */
export interface ChannelLevels {
  /**
   * RMS level in dBFS, floored at MIN_DB (-60). NOT a linear 0..1 amplitude:
   * silence reads -60 and full scale reads 0.
   */
  rms: number
  /** Sample peak since the last read, in dBFS. Same scale as `rms`. */
  peak: number
  /** True if any sample hit full scale since the last read. */
  clipped: boolean
}

const MIN_DB = -60

/** Convert a 0..1 linear amplitude to dBFS, floored at MIN_DB. */
function toDb(amplitude: number): number {
  if (amplitude <= 0) return MIN_DB
  return Math.max(MIN_DB, 20 * Math.log10(amplitude))
}

class Channel {
  readonly source: MediaStreamAudioSourceNode
  readonly gainNode: GainNode
  readonly analyser: AnalyserNode
  readonly low: BiquadFilterNode
  readonly mid: BiquadFilterNode
  readonly high: BiquadFilterNode
  readonly panner: StereoPannerNode
  readonly delay: DelayNode

  /** A microphone in the operator's own room — the only thing that can howl. */
  isLocalMic = false
  /** One send gain per aux bus, by bus id. */
  readonly sends = new Map<string, GainNode>()

  // Explicit ArrayBuffer backing: getFloatTimeDomainData rejects a
  // SharedArrayBuffer-backed view, which is what the bare Float32Array type
  // widens to under current lib.dom typings.
  private readonly buffer: Float32Array<ArrayBuffer>
  private peakHold = 0
  private clipped = false

  constructor(
    context: AudioContext,
    stream: MediaStream,
    public state: ChannelState,
  ) {
    this.source = context.createMediaStreamSource(stream)
    this.gainNode = context.createGain()
    this.analyser = context.createAnalyser()
    // Small FFT: we only need time-domain samples for levels, and a short
    // window keeps the meter responsive.
    this.analyser.fftSize = 1024
    this.analyser.smoothingTimeConstant = 0.3

    this.buffer = new Float32Array(this.analyser.fftSize)

    // EQ band frequencies chosen for spoken word on a church desk:
    // 120Hz shelf for rumble and plosives, 2.5kHz for intelligibility,
    // 8kHz shelf for air without pushing sibilance.
    this.low = context.createBiquadFilter()
    this.low.type = 'lowshelf'
    this.low.frequency.value = 120

    this.mid = context.createBiquadFilter()
    this.mid.type = 'peaking'
    this.mid.frequency.value = 2500
    this.mid.Q.value = 0.9

    this.high = context.createBiquadFilter()
    this.high.type = 'highshelf'
    this.high.frequency.value = 8000

    this.panner = context.createStereoPanner()

    // Per-channel delay, for lip-sync. A camera down an SDI or NDI path
    // arrives later than the desk feed taken straight off the stage, and
    // without this the preacher's voice runs ahead of their mouth. The
    // maximum is generous: a long encode chain can be most of a second.
    this.delay = context.createDelay(1.0)

    // EQ sits BEFORE the fader so a gain change does not alter the tonal
    // balance, and the meter reads post-fader — what actually reaches the bus.
    this.source.connect(this.low)
    this.low.connect(this.mid)
    this.mid.connect(this.high)
    this.high.connect(this.panner)
    // Delay sits after the tone shaping and before the fader, so holding a
    // channel back does not change how it sounds or what the meter reads.
    this.panner.connect(this.delay)
    this.delay.connect(this.gainNode)
    this.gainNode.connect(this.analyser)
  }

  /**
   * Ramped: jumping a delay line resamples it and clicks, which on air is
   * worse than the sync error being corrected.
   */
  applyDelay(context: AudioContext): void {
    this.delay.delayTime.setTargetAtTime(
      Math.max(0, Math.min(1, this.state.delayMs / 1000)), context.currentTime, 0.03)
  }

  /** Ramped, like gain — a stepped filter change is audible on air. */
  applyEq(context: AudioContext): void {
    const t = context.currentTime
    this.low.gain.setTargetAtTime(this.state.eq.low, t, 0.02)
    this.mid.gain.setTargetAtTime(this.state.eq.mid, t, 0.02)
    this.high.gain.setTargetAtTime(this.state.eq.high, t, 0.02)
    this.panner.pan.setTargetAtTime(this.state.pan, t, 0.02)
  }

  /**
   * Apply the channel's gain, accounting for mute and the mixer's solo state.
   * Ramped rather than stepped — an abrupt gain change is an audible click on
   * air.
   */
  applyGain(context: AudioContext, anySoloed: boolean, onProgram?: boolean): void {
    // Solo wins over follow: soloing a channel is an explicit instruction to
    // hear it now, and it would be useless if the feature silenced it again.
    const followed = !this.state.followVideo || onProgram === true || this.state.soloed
    const audible = !this.state.muted && followed && (!anySoloed || this.state.soloed)
    const target = audible ? this.state.gain : 0
    this.gainNode.gain.setTargetAtTime(target, context.currentTime, 0.015)
  }

  readLevels(): ChannelLevels {
    this.analyser.getFloatTimeDomainData(this.buffer)

    let sumSquares = 0
    let peak = 0
    for (let i = 0; i < this.buffer.length; i++) {
      const sample = this.buffer[i]
      sumSquares += sample * sample
      const abs = Math.abs(sample)
      if (abs > peak) peak = abs
    }

    if (peak >= 0.999) this.clipped = true
    if (peak > this.peakHold) this.peakHold = peak

    const rms = Math.sqrt(sumSquares / this.buffer.length)
    const levels: ChannelLevels = {
      rms: toDb(rms),
      peak: toDb(this.peakHold),
      clipped: this.clipped,
    }

    // Peak hold decays so the meter falls back after a transient.
    this.peakHold *= 0.88
    return levels
  }

  resetClip(): void {
    this.clipped = false
  }

  disconnect(): void {
    // Every node in the chain, or removing a channel leaks the EQ and panner
    // and the AudioContext keeps them alive for the life of the app.
    for (const node of [this.source, this.low, this.mid, this.high, this.panner, this.gainNode, this.analyser]) {
      try { node.disconnect() } catch { /* already torn down */ }
    }
  }
}

/**
 * A return feed for one guest: the desk, minus that guest.
 *
 * It carries its own limiter for the same reason the master does -- a guest
 * on a laptop has no desk to catch a hot moment, and clipping in their ear
 * is worse than it is on the stream, because they cannot turn it down.
 */
interface MixMinusBus {
  gain: GainNode
  limiter: DynamicsCompressorNode
  destination: MediaStreamAudioDestinationNode
}

/**
 * An aux bus: a second mix, built from the same channels as the programme
 * but with its own send level per channel.
 *
 * Distinct from a mix-minus return, which is generated per guest and whose
 * contents are decided for you. An aux is the operator's own mix -- stage
 * monitors, an overflow room, a separate recording, a translator's feed.
 */
export interface AuxBusState {
  id: string
  label: string
  /** Bus fader, 0..2. */
  gain: number
  muted: boolean
  /**
   * Pre-fader takes the channel before its programme fader, so riding the
   * programme does not move the aux. That is what a stage monitor needs:
   * pulling a mic down on air should not take it out of the performer's
   * wedge. Post-fader follows the programme, which is what a recording or
   * an overflow room wants.
   */
  prefader: boolean
}

interface AuxBus {
  state: AuxBusState
  /** Everything sent to this bus sums here, before its own fader. */
  input: GainNode
  gain: GainNode
  limiter: DynamicsCompressorNode
  analyser: AnalyserNode
  buffer: Float32Array<ArrayBuffer>
  destination: MediaStreamAudioDestinationNode
}

export class AudioMixer {
  private context: AudioContext
  private master: GainNode
  private limiter: DynamicsCompressorNode
  private masterAnalyser: AnalyserNode
  private destination: MediaStreamAudioDestinationNode
  private monitorGain: GainNode
  private _monitoring = false
  private _outputDevice = ''
  private monitorBus: GainNode
  private monitorLimiter: DynamicsCompressorNode
  private _monitorSource: 'programme' | 'safe' = 'safe'
  /** Which source is on programme, for channels that follow video. */
  private programSource: string | null = null

  private readonly channels = new Map<string, Channel>()
  /**
   * One return bus per remote guest: everything on the desk EXCEPT that
   * guest's own channel.
   *
   * A guest cannot be sent the programme mix. Their own voice is inside it,
   * delayed by the round trip, and hearing yourself a quarter-second late
   * makes it impossible to speak -- it is the single thing that makes a
   * call unusable. So each guest gets a bus of their own, built by summing
   * every channel but theirs. Built additively rather than by subtracting
   * their channel back out: phase cancellation only works if both paths are
   * sample-identical, which they are not once a fader or EQ moves.
   */
  private readonly busses = new Map<string, MixMinusBus>()
  /**
   * Operator-defined aux busses, keyed by id. Separate from `busses`, which
   * are the automatic per-guest returns.
   */
  private readonly auxes = new Map<string, AuxBus>()
  /** Send levels: channel id -> bus id -> 0..2. Kept outside the Channel so
   *  a channel that comes and goes does not lose its place in a mix. */
  private readonly sends = new Map<string, Map<string, number>>()
  private auxSeq = 0
  private readonly masterBuffer: Float32Array<ArrayBuffer>
  private programmeTap: ProgrammeAudioTap | null = null
  private masterPeakHold = 0
  private masterClipped = false

  /** Master fader, 0..2. */
  masterGain = 1

  constructor(context?: AudioContext) {
    this.context = context ?? new AudioContext({ latencyHint: 'interactive' })

    this.master = this.context.createGain()

    // Brick-wall-ish limiter. A hard knee just below full scale is the
    // difference between a hot moment sounding loud and it sounding broken.
    this.limiter = this.context.createDynamicsCompressor()
    this.limiter.threshold.value = -1.5
    this.limiter.knee.value = 0
    this.limiter.ratio.value = 20
    this.limiter.attack.value = 0.003
    this.limiter.release.value = 0.12

    this.masterAnalyser = this.context.createAnalyser()
    this.masterAnalyser.fftSize = 1024
    this.masterBuffer = new Float32Array(this.masterAnalyser.fftSize)

    this.destination = this.context.createMediaStreamDestination()

    this.master.connect(this.limiter)
    this.limiter.connect(this.masterAnalyser)
    this.masterAnalyser.connect(this.destination)

    // Built now, connected to the speakers only when asked. Fed from the
    // analyser so what is heard is what is going out, after the limiter —
    // monitoring a different point than the programme is how an operator
    // ends up confidently mixing something nobody else hears.
    this.monitorGain = this.context.createGain()
    this.monitorGain.gain.value = 0.8

    // A second, quieter path to the same speakers, carrying everything
    // except the microphones in this room. That is what makes monitoring on
    // a laptop possible at all: the howl comes from the room's own mic
    // hearing the speakers, and nothing else in the mix can cause it. A
    // caller, a clip, a bed — none of them feed back.
    this.monitorBus = this.context.createGain()
    this.monitorLimiter = this.context.createDynamicsCompressor()
    this.monitorLimiter.threshold.value = -2
    this.monitorLimiter.knee.value = 0
    this.monitorLimiter.ratio.value = 20
    this.monitorLimiter.attack.value = 0.003
    this.monitorLimiter.release.value = 0.12
    this.monitorBus.connect(this.monitorLimiter)

    this.applyMonitorSource()
  }

  /**
   * Point the monitor at the full programme or at the speaker-safe bus.
   *
   * 'safe' is pre-master, so the master fader does not move it — the
   * monitor has its own level for that. It is also not the exact mix going
   * out, by design: it is missing this room, which is the entire point.
   */
  private applyMonitorSource(): void {
    try { this.masterAnalyser.disconnect(this.monitorGain) } catch { /* not connected */ }
    try { this.monitorLimiter.disconnect(this.monitorGain) } catch { /* not connected */ }
    if (this._monitorSource === 'safe') this.monitorLimiter.connect(this.monitorGain)
    else this.masterAnalyser.connect(this.monitorGain)
  }

  setMonitorSource(source: 'programme' | 'safe'): void {
    if (source === this._monitorSource) return
    this._monitorSource = source
    this.applyMonitorSource()
  }

  get monitorSource(): 'programme' | 'safe' {
    return this._monitorSource
  }

  /**
   * Mark a channel as a microphone in the operator's own room.
   *
   * Only these are capable of feeding back, so only these are held off the
   * safe bus. Called again when a channel changes identity rather than
   * assumed once, since a source can be replaced under the same id.
   */
  setChannelIsLocalMic(id: string, isLocalMic: boolean): void {
    const channel = this.channels.get(id)
    if (!channel) return
    if (channel.isLocalMic === isLocalMic) return
    channel.isLocalMic = isLocalMic
    try { channel.gainNode.disconnect(this.monitorBus) } catch { /* not connected */ }
    if (!isLocalMic) channel.gainNode.connect(this.monitorBus)
  }

  /**
   * Hear the programme mix on this machine.
   *
   * Off until asked, and it stays that way, because in a room with an open
   * microphone this is a feedback loop: the speakers feed the mic, the mic
   * feeds the mix, the mix feeds the speakers. Headphones make it safe;
   * nothing in software can.
   *
   * Without it the operator hears nothing at all — not the programme, and
   * not a remote caller, who exists only as a channel on this desk.
   */
  setMonitor(on: boolean): void {
    if (on === this._monitoring) return
    try {
      if (on) this.monitorGain.connect(this.context.destination)
      else this.monitorGain.disconnect(this.context.destination)
      this._monitoring = on
    } catch {
      // Disconnecting something already disconnected throws; the state it
      // was trying to reach is the state we are in, so record it.
      this._monitoring = on
    }
  }

  get monitoring(): boolean {
    return this._monitoring
  }

  /** Monitor loudness, which must not touch what is broadcast. */
  setMonitorLevel(value: number): void {
    const v = Math.max(0, Math.min(1.5, value))
    this.monitorGain.gain.setTargetAtTime(v, this.context.currentTime, 0.02)
  }

  get monitorLevel(): number {
    return this.monitorGain.gain.value
  }

  /**
   * Which physical output the monitor plays out of.
   *
   * Worth having separately from the system default, because the default
   * is whatever Windows last decided — frequently an HDMI monitor with no
   * speakers, or a headset that is no longer plugged in. Monitoring that
   * sounds like monitoring that is broken, and the operator has no way to
   * tell the two apart.
   *
   * Only the monitor moves. Everything that is broadcast leaves through
   * MediaStreamDestination nodes, which no output device touches, so a
   * wrong choice here can make the room silent but can never affect what
   * the audience hears.
   */
  async setOutputDevice(deviceId: string): Promise<boolean> {
    const ctx = this.context as AudioContext & { setSinkId?: (id: string) => Promise<void> }
    if (typeof ctx.setSinkId !== 'function') return false
    try {
      // '' is the documented way to ask for the default again, and is not
      // the same as a device whose id happens to be empty.
      await ctx.setSinkId(deviceId)
      this._outputDevice = deviceId
      return true
    } catch {
      return false
    }
  }

  get outputDevice(): string {
    return this._outputDevice
  }

  /** Whether this build can choose an output at all. */
  get canChooseOutput(): boolean {
    return typeof (this.context as AudioContext & { setSinkId?: unknown }).setSinkId === 'function'
  }

  /**
   * The mixed output, ready to be muxed with the composited video.
   *
   * Deliberately NOT connected to context.destination — routing the program
   * mix to the operator's speakers is how you get feedback howl in a room with
   * open microphones. Monitoring is a separate, explicit opt-in.
   */
  get outputTrack(): MediaStreamTrack | null {
    return this.destination.stream.getAudioTracks()[0] ?? null
  }

  get outputStream(): MediaStream {
    return this.destination.stream
  }

  /**
   * Hand the finished mix to something that wants the samples themselves —
   * NDI output, today — or pass null to stop.
   *
   * Tapped at the analyser, after the limiter, which is the same point the
   * operator monitors. Tapping anywhere else would mean the sound going out
   * over NDI was not the sound in the room's headphones, and a mismatch like
   * that is only ever discovered by the audience.
   */
  async attachProgrammeAudioTap(
    onBlock: ((block: AudioTapBlock) => void) | null,
  ): Promise<void> {
    if (!onBlock) {
      this.programmeTap?.stop()
      return
    }
    this.programmeTap ??= new ProgrammeAudioTap(this.context, 2)
    await this.programmeTap.start(this.masterAnalyser, onBlock)
  }

  get programmeAudioTapRunning(): boolean {
    return this.programmeTap?.running ?? false
  }

  get sampleRate(): number {
    return this.context.sampleRate
  }

  /** Browsers start AudioContexts suspended until a user gesture. */
  async resume(): Promise<void> {
    if (this.context.state === 'suspended') {
      await this.context.resume()
    }
  }

  get running(): boolean {
    return this.context.state === 'running'
  }

  // ── Channels ──────────────────────────────────────────────────────────────

  /**
   * Add (or replace) a channel fed by `stream`. Streams with no audio track
   * are ignored rather than creating a silent dead channel.
   */
  addChannel(id: string, label: string, stream: MediaStream): boolean {
    if (stream.getAudioTracks().length === 0) return false

    this.removeChannel(id)

    const channel = new Channel(this.context, stream, {
      id, label, gain: 1, muted: false, soloed: false, hasSignal: true,
      pan: 0, eq: { low: 0, mid: 0, high: 0 }, followVideo: false,
      delayMs: 0,
    })
    channel.gainNode.connect(this.master)
    // On the safe bus until told otherwise. A caller arriving mid-service
    // should be audible immediately; a mic that joins silently and then
    // turns out to howl is the worse failure of the two.
    channel.gainNode.connect(this.monitorBus)
    this.channels.set(id, channel)

    // Every existing guest should hear this new channel -- except the guest
    // it belongs to, if this channel IS a guest.
    for (const [guestId, bus] of this.busses) {
      if (guestId !== id) channel.gainNode.connect(bus.gain)
    }

    // A channel added mid-service joins every aux at its stored level, so
    // a source that drops and comes back returns to the mix it was in.
    for (const bus of this.auxes.values()) this.wireSend(channel, bus)

    this.refreshGains()
    return true
  }

  removeChannel(id: string): void {
    const channel = this.channels.get(id)
    if (!channel) return
    // disconnect() drops every destination at once, the busses included.
    channel.disconnect()
    this.channels.delete(id)
    this.refreshGains()
  }

  // ── Aux busses ───────────────────────────────────────────────────────────

  /** The tap a bus takes from a channel: before or after the programme fader. */
  private tapFor(channel: Channel, bus: AuxBus): AudioNode {
    return bus.state.prefader ? channel.delay : channel.gainNode
  }

  /** Connect one channel to one bus at its stored send level. */
  private wireSend(channel: Channel, bus: AuxBus): void {
    const level = this.sends.get(channel.state.id)?.get(bus.state.id) ?? 0
    let send = channel.sends.get(bus.state.id)
    if (!send) {
      send = this.context.createGain()
      channel.sends.set(bus.state.id, send)
      send.connect(bus.input)
    }
    // Always connected, at zero when unused: creating the node on first use
    // would click, and a send is nudged up during a service, not armed.
    send.gain.setTargetAtTime(level, this.context.currentTime, 0.01)
    try { this.tapFor(channel, bus).connect(send) } catch { /* already */ }
  }

  /** Re-tap every channel on a bus, after its pre/post choice changes. */
  private rewireBus(bus: AuxBus): void {
    for (const channel of this.channels.values()) {
      const send = channel.sends.get(bus.state.id)
      if (send) {
        try { channel.delay.disconnect(send) } catch { /* not connected */ }
        try { channel.gainNode.disconnect(send) } catch { /* not connected */ }
      }
      this.wireSend(channel, bus)
    }
  }

  addAuxBus(label?: string): string {
    const n = ++this.auxSeq
    const id = 'aux' + n
    const input = this.context.createGain()
    const gain = this.context.createGain()
    const limiter = this.context.createDynamicsCompressor()
    const analyser = this.context.createAnalyser()
    analyser.fftSize = 1024
    analyser.smoothingTimeConstant = 0.3
    const destination = this.context.createMediaStreamDestination()

    // Same guard as the master: a bus that leaves the building needs a
    // ceiling, because nobody downstream can turn it down.
    limiter.threshold.value = -3
    limiter.knee.value = 0
    limiter.ratio.value = 20
    limiter.attack.value = 0.003
    limiter.release.value = 0.25

    input.connect(gain)
    gain.connect(limiter)
    limiter.connect(analyser)
    analyser.connect(destination)

    const bus: AuxBus = {
      state: { id, label: label ?? ('AUX ' + n), gain: 1, muted: false, prefader: false },
      input, gain, limiter, analyser,
      buffer: new Float32Array(analyser.fftSize),
      destination,
    }
    this.auxes.set(id, bus)
    for (const channel of this.channels.values()) this.wireSend(channel, bus)
    return id
  }

  removeAuxBus(id: string): void {
    const bus = this.auxes.get(id)
    if (!bus) return
    for (const channel of this.channels.values()) {
      const send = channel.sends.get(id)
      if (!send) continue
      try { send.disconnect() } catch { /* already */ }
      try { channel.delay.disconnect(send) } catch { /* not connected */ }
      try { channel.gainNode.disconnect(send) } catch { /* not connected */ }
      channel.sends.delete(id)
    }
    try { bus.input.disconnect() } catch { /* already */ }
    try { bus.gain.disconnect() } catch { /* already */ }
    try { bus.limiter.disconnect() } catch { /* already */ }
    try { bus.analyser.disconnect() } catch { /* already */ }
    this.auxes.delete(id)
    // The send levels stay: deleting a bus by accident mid-service should
    // not also throw away the mix that was built on it.
  }

  getAuxBuses(): AuxBusState[] {
    return [...this.auxes.values()].map(b => ({ ...b.state }))
  }

  /** 0..2, where 0 is off. */
  getSend(channelId: string, busId: string): number {
    return this.sends.get(channelId)?.get(busId) ?? 0
  }

  setSend(channelId: string, busId: string, level: number): void {
    const v = Math.max(0, Math.min(2, level))
    let row = this.sends.get(channelId)
    if (!row) { row = new Map(); this.sends.set(channelId, row) }
    row.set(busId, v)
    const channel = this.channels.get(channelId)
    const bus = this.auxes.get(busId)
    if (!channel || !bus) return
    const send = channel.sends.get(busId)
    if (send) send.gain.setTargetAtTime(v, this.context.currentTime, 0.01)
    else this.wireSend(channel, bus)
  }

  setAuxGain(id: string, gain: number): void {
    const bus = this.auxes.get(id)
    if (!bus) return
    bus.state.gain = Math.max(0, Math.min(2, gain))
    this.applyAuxGain(bus)
  }

  setAuxMuted(id: string, muted: boolean): void {
    const bus = this.auxes.get(id)
    if (!bus) return
    bus.state.muted = muted
    this.applyAuxGain(bus)
  }

  setAuxPrefader(id: string, prefader: boolean): void {
    const bus = this.auxes.get(id)
    if (!bus || bus.state.prefader === prefader) return
    bus.state.prefader = prefader
    this.rewireBus(bus)
  }

  renameAuxBus(id: string, label: string): void {
    const bus = this.auxes.get(id)
    if (bus) bus.state.label = label
  }

  private applyAuxGain(bus: AuxBus): void {
    bus.gain.gain.setTargetAtTime(
      bus.state.muted ? 0 : bus.state.gain, this.context.currentTime, 0.015)
  }

  /** The bus as a stream, for an encoder, a recorder or a device out. */
  auxStream(id: string): MediaStream | null {
    return this.auxes.get(id)?.destination.stream ?? null
  }

  /**
   * The bus as a single track, for the encoder or a recording.
   *
   * A stream can carry a different mix from the room: a broadcast with the
   * house PA left out, or a clean feed with no talkback on it.
   */
  auxTrack(id: string): MediaStreamTrack | null {
    return this.auxes.get(id)?.destination.stream.getAudioTracks()[0] ?? null
  }

  /** dBFS for a bus, floored at -60, so it can be metered like a channel. */
  readAuxLevel(id: string): number {
    const bus = this.auxes.get(id)
    if (!bus) return -60
    bus.analyser.getFloatTimeDomainData(bus.buffer)
    let sum = 0
    for (let i = 0; i < bus.buffer.length; i++) sum += bus.buffer[i] * bus.buffer[i]
    const rms = Math.sqrt(sum / bus.buffer.length)
    return rms <= 0.001 ? -60 : Math.max(-60, 20 * Math.log10(rms))
  }

  // ── Mix-minus return busses ───────────────────────────────────────────────

  /**
   * Open a return feed for `guestChannelId` and hand back the stream to send
   * them. Safe to call for a guest with no channel of their own yet: the
   * wiring in addChannel keeps them out of their own bus when it arrives.
   */
  openReturn(guestChannelId: string): MediaStream {
    this.closeReturn(guestChannelId)

    const gain = this.context.createGain()
    const limiter = this.context.createDynamicsCompressor()
    limiter.threshold.value = -1.5
    limiter.knee.value = 0
    limiter.ratio.value = 20
    limiter.attack.value = 0.003
    limiter.release.value = 0.12
    const destination = this.context.createMediaStreamDestination()

    gain.connect(limiter)
    limiter.connect(destination)

    for (const [id, channel] of this.channels) {
      if (id !== guestChannelId) channel.gainNode.connect(gain)
    }

    this.busses.set(guestChannelId, { gain, limiter, destination })
    return destination.stream
  }

  closeReturn(guestChannelId: string): void {
    const bus = this.busses.get(guestChannelId)
    if (!bus) return
    // Drop the feeds first, or the orphaned bus keeps pulling on every
    // channel that still points at it.
    for (const [id, channel] of this.channels) {
      if (id !== guestChannelId) {
        try { channel.gainNode.disconnect(bus.gain) } catch { /* never connected */ }
      }
    }
    for (const node of [bus.gain, bus.limiter]) {
      try { node.disconnect() } catch { /* already torn down */ }
    }
    this.busses.delete(guestChannelId)
  }

  /** Which guests currently have a return feed open. */
  get returns(): string[] {
    return [...this.busses.keys()]
  }

  hasChannel(id: string): boolean {
    return this.channels.has(id)
  }

  getChannels(): ChannelState[] {
    return [...this.channels.values()].map(c => ({ ...c.state }))
  }

  setLabel(id: string, label: string): void {
    const channel = this.channels.get(id)
    if (channel) channel.state.label = label
  }

  setGain(id: string, gain: number): void {
    const channel = this.channels.get(id)
    if (!channel) return
    channel.state.gain = Math.max(0, Math.min(2, gain))
    this.refreshGains()
  }

  /** Stereo position, clamped to -1..1. */
  setPan(id: string, pan: number): void {
    const channel = this.channels.get(id)
    if (!channel) return
    channel.state.pan = Math.max(-1, Math.min(1, pan))
    channel.applyEq(this.context)
  }

  /** Set one EQ band in dB, clamped to -12..12. */
  setEq(id: string, band: 'low' | 'mid' | 'high', db: number): void {
    const channel = this.channels.get(id)
    if (!channel) return
    channel.state.eq[band] = Math.max(-12, Math.min(12, db))
    channel.applyEq(this.context)
  }

  /** Flatten EQ and centre pan — the "start again" a desk always needs. */
  resetChannel(id: string): void {
    const channel = this.channels.get(id)
    if (!channel) return
    channel.state.pan = 0
    channel.state.eq = { low: 0, mid: 0, high: 0 }
    channel.applyEq(this.context)
  }

  setMuted(id: string, muted: boolean): void {
    const channel = this.channels.get(id)
    if (!channel) return
    channel.state.muted = muted
    this.refreshGains()
  }

  /** Make a channel follow programme, or stop following. */
  /** Hold a channel back to match a late picture. */
  setDelay(id: string, ms: number): void {
    const channel = this.channels.get(id)
    if (!channel) return
    channel.state.delayMs = Math.max(0, Math.min(1000, ms))
    channel.applyDelay(this.context)
  }

  setFollowVideo(id: string, follow: boolean): void {
    const channel = this.channels.get(id)
    if (!channel) return
    channel.state.followVideo = follow
    this.refreshGains()
  }

  /**
   * Tell the mixer which source is on programme.
   *
   * Call it on every take. Channels that follow video are faded rather than
   * switched, by the same ramp as any other gain change — a hard cut in the
   * audio on every camera change is audible as a click.
   */
  setProgramSource(sourceId: string | null): void {
    if (this.programSource === sourceId) return
    this.programSource = sourceId
    this.refreshGains()
  }

  setSoloed(id: string, soloed: boolean): void {
    const channel = this.channels.get(id)
    if (!channel) return
    channel.state.soloed = soloed
    this.refreshGains()
  }

  setMasterGain(gain: number): void {
    this.masterGain = Math.max(0, Math.min(2, gain))
    this.master.gain.setTargetAtTime(this.masterGain, this.context.currentTime, 0.015)
  }

  /** Recompute every channel's effective gain — solo is a mixer-wide state. */
  private refreshGains(): void {
    const anySoloed = [...this.channels.values()].some(c => c.state.soloed)
    for (const channel of this.channels.values()) {
      channel.applyGain(this.context, anySoloed, channel.state.id === this.programSource)
    }
  }

  // ── Metering ──────────────────────────────────────────────────────────────

  /** Read every channel's levels. Call on an animation frame from the UI. */
  readLevels(): Record<string, ChannelLevels> {
    const out: Record<string, ChannelLevels> = {}
    for (const [id, channel] of this.channels) {
      out[id] = channel.readLevels()
    }
    return out
  }

  readMasterLevels(): ChannelLevels {
    this.masterAnalyser.getFloatTimeDomainData(this.masterBuffer)

    let sumSquares = 0
    let peak = 0
    for (let i = 0; i < this.masterBuffer.length; i++) {
      const sample = this.masterBuffer[i]
      sumSquares += sample * sample
      const abs = Math.abs(sample)
      if (abs > peak) peak = abs
    }

    if (peak >= 0.999) this.masterClipped = true
    if (peak > this.masterPeakHold) this.masterPeakHold = peak

    const rms = Math.sqrt(sumSquares / this.masterBuffer.length)
    const levels: ChannelLevels = {
      rms: toDb(rms),
      peak: toDb(this.masterPeakHold),
      clipped: this.masterClipped,
    }
    this.masterPeakHold *= 0.88
    return levels
  }

  /** Clear latched clip indicators after the operator acknowledges them. */
  resetClipIndicators(): void {
    this.masterClipped = false
    for (const channel of this.channels.values()) channel.resetClip()
  }

  dispose(): void {
    for (const channel of this.channels.values()) channel.disconnect()
    this.channels.clear()
    try { this.master.disconnect() } catch { /* already torn down */ }
    try { this.limiter.disconnect() } catch { /* already torn down */ }
    try { this.masterAnalyser.disconnect() } catch { /* already torn down */ }
    void this.context.close().catch(() => {})
  }
}

export { MIN_DB }
