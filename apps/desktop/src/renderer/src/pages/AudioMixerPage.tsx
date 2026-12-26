import { useEffect, useRef, useState } from 'react'
import { useAudioRoutingStore } from '../stores/audioRoutingStore'
import { Mic, RotateCcw, Headphones, AlertTriangle } from 'lucide-react'
import { getAudioMixer } from '../hooks/useAudioMixer'
import type { AuxBusState } from '@glorycast/media-engine'
import { useMediaEngine, getStream } from '../hooks/useMediaEngine'
import { cn } from '../lib/utils'
import { Knob } from '../components/audio/Knob'
import { Fader } from '../components/audio/Fader'
import { Meter } from '../components/audio/Meter'

// ─────────────────────────────────────────────────────────────────────────────
// Audio Mixer — the full desk.
//
// Production carries a compact strip for quick level rides mid-service. This
// is the page you open to actually set a service up: per-channel EQ, pan,
// mute/solo and metering, with the master bus that feeds the encoder.
//
// Everything here drives the real Web Audio graph in packages/media-engine —
// there is no simulated state. If a fader moves, the audio changes.
// ─────────────────────────────────────────────────────────────────────────────

interface Strip {
  id: string
  label: string
  gain: number
  muted: boolean
  soloed: boolean
  pan: number
  eq: { low: number; mid: number; high: number }
  /**
   * Per-channel delay, in milliseconds. A camera arriving over NDI or SDI
   * lands later than the desk feed, so the voice runs ahead of the mouth.
   * The engine has always had this (AudioMixer state); only this local
   * interface omitted it, which type-checking has now caught.
   */
  delayMs: number
  /** AUTO: unmute only while this channel's source is on programme. */
  followVideo: boolean
}

const dbLabel = (gain: number) =>
  gain <= 0.001 ? '-∞' : `${(20 * Math.log10(gain)).toFixed(1)}`

/**
 * One hidden player per bus, holding the bus's own stream.
 *
 * A bus that cannot leave the machine is only a meter. Routing it to a
 * device is what makes it a stage wedge, an overflow room or a translator's
 * feed — and setSinkId on the element is what chooses which socket it
 * leaves by. Module level, not state: these must survive a re-render, and
 * attaching a stream to a fresh element each time would gap the audio.
 */
const busPlayers = new Map<string, HTMLAudioElement>()

function routeBusToDevice(id: string, stream: MediaStream | null, deviceId: string): void {
  let el = busPlayers.get(id)
  if (!el) {
    el = new Audio()
    el.autoplay = true
    busPlayers.set(id, el)
  }
  if (el.srcObject !== stream) el.srcObject = stream
  // Chromium will not start a stream element without a gesture; every caller
  // here is inside a click, so this resolves.
  void el.play().catch(() => { /* no gesture yet */ })
  const withSink = el as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }
  if (typeof withSink.setSinkId === 'function') void withSink.setSinkId(deviceId).catch(() => {})
}

function stopBusRoute(id: string): void {
  const el = busPlayers.get(id)
  if (!el) return
  el.pause()
  el.srcObject = null
  busPlayers.delete(id)
}

export function AudioMixerPage() {
  const sources = useMediaEngine(s => s.sources)
  const programId = useMediaEngine(s => s.programId)
  const [fxFor, setFxFor] = useState<string | null>(null)
  const [strips, setStrips] = useState<Strip[]>([])
  const [masterGain, setMasterGain] = useState(1)
  const [monitor, setMonitor] = useState(false)
  const [monitorError, setMonitorError] = useState<string | null>(null)
  const [monSrc, setMonSrc] = useState<'programme' | 'safe'>('safe')
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([])
  const [outputId, setOutputId] = useState(() => {
    try { return localStorage.getItem('gc-monitor-output') ?? '' } catch { return '' }
  })

  // Output devices, and a re-read when one is plugged in or pulled out. A
  // headset unplugged mid-service silently moves the system default, which
  // is one of the ways monitoring comes to sound broken.
  useEffect(() => {
    const read = () => {
      void navigator.mediaDevices?.enumerateDevices?.()
        .then(ds => setOutputs(ds.filter(d => d.kind === 'audiooutput')))
        .catch(() => {})
    }
    read()
    navigator.mediaDevices?.addEventListener?.('devicechange', read)
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', read)
  }, [])

  const [buses, setBuses] = useState<AuxBusState[]>([])
  const [showBuses, setShowBuses] = useState(false)
  /** Which output device each bus is being sent to. '' means nowhere. */
  const { streamBusId, recordBusId, setStreamBus, setRecordBus } = useAudioRoutingStore()
  const [busOut, setBusOut] = useState<Record<string, string>>({})
  const syncBuses = () => setBuses(getAudioMixer()?.getAuxBuses() ?? [])
  const [levels, setLevels] = useState<Record<string, number>>({})
  const [running, setRunning] = useState(false)
  const rafRef = useRef(0)

  // Re-apply the saved choice once the desk exists, or the first monitor of
  // a session plays out of whatever Windows last decided.
  //
  // Must sit below 'running'. A dependency array is render-time code, so
  // naming a const declared further down throws before the page can paint
  // — which is what took this whole screen out, boundary message and all.
  useEffect(() => {
    if (!outputId) return
    void getAudioMixer()?.setOutputDevice(outputId)
  }, [outputId, running])

  const chooseOutput = (id: string) => {
    setOutputId(id)
    try { localStorage.setItem('gc-monitor-output', id) } catch { /* not worth failing over */ }
    void getAudioMixer()?.setOutputDevice(id)
  }

  // Register every source that carries audio, then mirror the engine's state.
  useEffect(() => {
    const mixer = getAudioMixer()
    if (!mixer) return

    for (const source of sources) {
      const stream = getStream(source.id)
      if (stream && !mixer.hasChannel(source.id)) {
        mixer.addChannel(source.id, source.label, stream)
      }
    }
    setStrips(mixer.getChannels().map(c => ({ ...c })))
    setRunning(mixer.running)
  }, [sources])

  // The desk is rebuilt when the context restarts, so the bus list has to be
  // re-read rather than held from first render.
  useEffect(() => { syncBuses() }, [running, sources])

  // Meter poll. rAF rather than an interval so it pauses when the page is not
  // visible instead of burning cycles behind another view.
  useEffect(() => {
    const tick = () => {
      const mixer = getAudioMixer()
      if (mixer) {
        // Peak rather than RMS: on a live desk the operator is watching for
        // the transient that clips, which RMS smooths away.
        const next: Record<string, number> = {}
        // l.peak is dBFS, not a linear amplitude. Passing it as linear is
        // what made every meter read empty.
        for (const [id, l] of Object.entries(mixer.readLevels())) next[id] = l.peak
        next.__master = mixer.readMasterLevels().peak
        // Busses meter from their own analyser, after the bus fader, so the
        // number is what leaves the bus rather than what was sent to it.
        for (const b of mixer.getAuxBuses()) next['aux:' + b.id] = mixer.readAuxLevel(b.id)
        setLevels(next)
      }
      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafRef.current)
  }, [])

  const update = (id: string, patch: Partial<Strip>) =>
    setStrips(s => s.map(x => (x.id === id ? { ...x, ...patch } : x)))

  const mixer = getAudioMixer()

  /**
   * An AudioContext created before any user gesture starts suspended, and a
   * suspended context produces silence and dead meters — which looks exactly
   * like a broken mixer. Every control resumes it first; the browser only
   * honours that inside a real gesture, so it cannot be done on mount.
   */
  const ensureRunning = () => {
    const m = getAudioMixer()
    if (!m || m.running) return
    void Promise.resolve(m.resume()).then(() => setRunning(true)).catch(() => {})
  }

  const setGain = (id: string, gain: number) => { ensureRunning(); mixer?.setGain(id, gain); update(id, { gain }) }
  const setPan  = (id: string, pan: number)  => { ensureRunning(); mixer?.setPan(id, pan);  update(id, { pan }) }
  const setEq   = (id: string, band: 'low' | 'mid' | 'high', db: number) => {
    ensureRunning()
    mixer?.setEq(id, band, db)
    setStrips(s => s.map(x => (x.id === id ? { ...x, eq: { ...x.eq, [band]: db } } : x)))
  }
  const toggleMute = (id: string, muted: boolean) => { ensureRunning(); mixer?.setMuted(id, muted); update(id, { muted }) }
  const toggleSolo = (id: string, soloed: boolean) => { ensureRunning(); mixer?.setSoloed(id, soloed); update(id, { soloed }) }
  const setDelay = (id: string, delayMs: number) => { ensureRunning(); mixer?.setDelay(id, delayMs); update(id, { delayMs }) }
  const toggleFollow = (id: string, followVideo: boolean) => { ensureRunning(); mixer?.setFollowVideo(id, followVideo); update(id, { followVideo }) }
  const resetStrip = (id: string) => {
    mixer?.resetChannel(id)
    update(id, { pan: 0, eq: { low: 0, mid: 0, high: 0 } })
  }

  // Monitoring, the output device and the speakers/headphones choice belong
  // to the desk, not to any one channel. They were nested in the master
  // strip, which only renders once a source exists — so an operator could
  // not choose where the monitor plays until something was already on air,
  // which is exactly when you do not want to be hunting for it. Held as
  // JSX rather than a nested component so it keeps this closure and does
  // not remount on every render.
  const monitorControls = (
    <>
            {/* Monitoring. Until this exists the operator hears nothing
                at all — not the programme, and not a remote caller, who
                is only ever a channel on this desk. */}
            <button
              onClick={() => {
                ensureRunning()
                // Read the desk at click time, not the one captured when
                // this rendered. On the first render after a reload it
                // does not exist yet, and the optimistic label would have
                // said Monitoring while nothing had been connected —
                // indistinguishable, from the operator's chair, from
                // monitoring that is simply silent.
                const m = getAudioMixer()
                if (!m) { setMonitorError('The audio desk has not started — move a fader first'); return }
                m.setMonitor(!m.monitoring)
                setMonitor(m.monitoring)
                setMonitorError(m.monitoring && !m.running
                  ? 'Monitoring is on but the desk is not running yet'
                  : null)
              }}
              title={monitor
                ? 'Monitoring on this machine'
                : 'Hear the mix on this machine, through speakers or headphones'}
              className={cn(
                'w-full mt-1 py-1 rounded text-[9px] font-bold uppercase tracking-wider transition-colors flex items-center justify-center gap-1',
                monitor
                  ? 'bg-amber-500/25 border border-amber-400/50 text-amber-200'
                  : 'bg-black/40 border border-white/10 text-white/45 hover:text-white/80 hover:border-white/25',
              )}
            >
              <Headphones size={9} />
              {monitor ? 'Monitoring' : 'Monitor'}
            </button>
            {monitorError && (
              <p className="text-[8px] leading-tight text-rose-300/90 text-center px-0.5">{monitorError}</p>
            )}

            {/* Speakers or headphones is a real choice, not a warning to
                be ignored. Only a mic in this room can feed back, so
                leaving the mics out makes laptop speakers safe — and
                hearing a caller on a laptop is the ordinary case, not
                the exception. */}
            <div className="w-full grid grid-cols-2 gap-0.5 mt-0.5">
              {(['safe', 'programme'] as const).map(k => (
                <button
                  key={k}
                  onClick={() => {
                    const m = getAudioMixer()
                    m?.setMonitorSource(k)
                    setMonSrc(m?.monitorSource ?? k)
                  }}
                  title={k === 'safe'
                    ? 'Everything except microphones in this room — safe on laptop speakers'
                    : 'The exact mix going out, microphones included — headphones only'}
                  className={cn(
                    'py-0.5 rounded text-[8px] font-bold uppercase tracking-wide transition-colors',
                    monSrc === k
                      ? 'bg-[rgb(var(--accent))]/80 text-white'
                      : 'bg-black/35 text-white/40 hover:text-white/75',
                  )}
                >
                  {k === 'safe' ? 'Speakers' : 'Phones'}
                </button>
              ))}
            </div>
            {monitor && !monitorError && (
              <p className="text-[8px] leading-tight text-center px-0.5 text-white/45">
                {monSrc === 'safe'
                  ? 'Mics left out — speakers will not feed back.'
                  : 'Full mix including mics. Headphones only.'}
              </p>
            )}

            {/* Which output the monitor uses. Named devices only appear
                once the browser has been granted a microphone, so the
                list can legitimately read 'Default' alone. */}
            <select
              value={outputId}
              onChange={e => chooseOutput(e.target.value)}
              title="Where the monitor plays. Does not affect what is broadcast."
              className="w-full mt-0.5 h-[20px] rounded bg-black/40 border border-white/10 text-[8.5px] text-white/70 px-1 outline-none focus:border-[rgb(var(--accent))]"
            >
              <option value="">System default</option>
              {outputs.filter(d => d.deviceId && d.deviceId !== 'default').map(d => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || 'Output ' + d.deviceId.slice(0, 6)}
                </option>
              ))}
            </select>
    </>
  )

  return (
    <div className="w-full h-full overflow-y-auto p-6 text-white/90">
      <div className="max-w-6xl mx-auto space-y-5">

        <div className="flex items-end justify-between gap-6">
          <div>
            <h1 className="text-xl font-bold text-white/90">Audio Mixer</h1>
            <p className="text-[13px] text-white/45 mt-1 max-w-xl leading-relaxed">
              Per-channel EQ, pan and level feeding the master bus that goes to the
              encoder. Changes are live — this is the real audio graph, not a preview.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => { ensureRunning(); setShowBuses(o => !o); syncBuses() }}
              title="Aux sends and bus outputs — a second mix built from the same channels"
              className={cn('px-3 py-1.5 rounded-lg text-[11px] font-bold uppercase tracking-wider transition-colors border',
                showBuses
                  ? 'bg-[rgb(var(--accent))]/85 border-transparent text-white'
                  : 'bg-white/[0.05] border-white/10 text-white/55 hover:text-white/85')}
            >Buses</button>
          </div>

          {!running && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/25 shrink-0">
              <AlertTriangle size={13} className="text-amber-400" />
              <span className="text-[11.5px] text-amber-300">
                Audio is suspended until you interact — click any fader.
              </span>
            </div>
          )}
        </div>

        <>
          {/* FX drawer. EQ, pan and solo moved off the strip to keep it
              readable at a glance, but they stay one click away and the
              strip's FX button lights when any of them is doing something. */}
          {fxFor && (() => {
            const strip = strips.find(x => x.id === fxFor)
            if (!strip) return null
            return (
              <div className="mb-2 rounded-lg bg-chrome border border-purple-500/25 px-3 py-2.5 flex items-center gap-5 flex-wrap">
                <div className="min-w-[110px]">
                  <div className="text-[11px] font-semibold text-white/85 truncate">{strip.label}</div>
                  <div className="text-[9px] text-white/35 uppercase tracking-wider">Channel FX</div>
                </div>

                {([
                  ['low',  'Low',  '#38bdf8'],
                  ['mid',  'Mid',  '#a855f7'],
                  ['high', 'Hi',   '#f472b6'],
                ] as const).map(([band, label, color]) => (
                  <Knob
                    key={band} label={label} value={strip.eq[band]}
                    min={-12} max={12} defaultValue={0} size={36} color={color} bipolar
                    display={strip.eq[band] === 0 ? '0' : `${strip.eq[band] > 0 ? '+' : ''}${strip.eq[band].toFixed(0)}`}
                    onChange={v => setEq(strip.id, band, Math.round(v * 2) / 2)}
                  />
                ))}

                <Knob
                  label="Pan" value={strip.pan}
                  min={-1} max={1} defaultValue={0} size={36} color="#22d3ee" bipolar
                  display={strip.pan === 0 ? 'C' : strip.pan < 0 ? `L${Math.round(-strip.pan * 100)}` : `R${Math.round(strip.pan * 100)}`}
                  onChange={v => setPan(strip.id, v)}
                />

                <button
                  onClick={() => toggleSolo(strip.id, !strip.soloed)}
                  title="Solo — hear this channel alone"
                  className={cn('px-3 py-1.5 rounded-md text-[10px] font-bold transition-colors',
                    strip.soloed ? 'bg-yellow-500 text-black' : 'bg-white/[0.06] text-white/60 hover:bg-white/[0.12]')}
                ><Headphones size={11} className="inline mr-1 -mt-px" />SOLO</button>

                <button
                  onClick={() => resetStrip(strip.id)}
                  title="Flatten EQ and centre pan"
                  className="px-3 py-1.5 rounded-md bg-white/[0.06] text-white/55 hover:bg-white/[0.12] text-[10px] font-bold transition-colors"
                ><RotateCcw size={11} className="inline mr-1 -mt-px" />RESET</button>

                <button
                  onClick={() => setFxFor(null)}
                  className="ml-auto text-[10px] text-white/40 hover:text-white/75 px-2"
                >Close</button>
              </div>
            )
          })()}

          {/* Aux sends and bus outputs.
              A bus is a second mix off the same channels. Pre-fader is what
              a stage monitor needs — pulling a mic down on air must not take
              it out of the performer's wedge. Post-fader follows the
              programme, which is what an overflow room or a separate
              recording wants. */}
          {showBuses && (
            <div className="rounded-xl bg-chrome border border-white/[0.09] p-3 space-y-3">
              <div className="flex items-center gap-3">
                <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-white/55">
                  Aux buses
                </span>
                <span className="text-[10px] text-white/30">
                  A second mix off the same channels — monitors, an overflow room, a separate recording
                </span>
                <button
                  onClick={() => { ensureRunning(); getAudioMixer()?.addAuxBus(); syncBuses() }}
                  className="ml-auto px-2.5 py-1 rounded-md bg-white/[0.07] hover:bg-white/[0.13] text-[10px] font-semibold text-white/75"
                >+ Add bus</button>
              </div>

              {buses.length === 0 ? (
                <p className="text-[11px] text-white/35 py-3 text-center">
                  No buses yet. Add one, then set how much of each channel it takes.
                </p>
              ) : (
                <>
                  {/* Bus masters. */}
                  <div className="flex gap-2 overflow-x-auto pb-1">
                    {buses.map(b => (
                      <div key={b.id}
                        className="shrink-0 w-[104px] rounded-lg bg-well border border-white/[0.08] p-2 flex flex-col items-center gap-1">
                        <input
                          value={b.label}
                          onChange={e => { getAudioMixer()?.renameAuxBus(b.id, e.target.value); syncBuses() }}
                          title="Name this bus for what it feeds"
                          className="w-full bg-transparent text-[10px] font-semibold text-white/85 text-center outline-none focus:bg-black/30 rounded"
                        />
                        <button
                          onClick={() => { ensureRunning(); getAudioMixer()?.setAuxPrefader(b.id, !b.prefader); syncBuses() }}
                          title={b.prefader
                            ? 'Pre-fader — the programme fader does not move this bus'
                            : 'Post-fader — this bus follows the programme fader'}
                          className={cn('w-full py-0.5 rounded text-[8px] font-bold uppercase tracking-wide transition-colors',
                            b.prefader
                              ? 'bg-sky-500/25 text-sky-200 border border-sky-400/40'
                              : 'bg-black/35 text-white/45 border border-white/10')}
                        >{b.prefader ? 'Pre' : 'Post'}</button>

                        <div className="w-full h-px bg-amber-500/30 my-0.5" />

                        <div className="flex items-start gap-1">
                          <Fader
                            gain={b.gain}
                            height={104}
                            scale={false}
                            onChange={v => { ensureRunning(); getAudioMixer()?.setAuxGain(b.id, v); syncBuses() }}
                          />
                          <Meter db={levels['aux:' + b.id] ?? -60} height={104} width={7} />
                        </div>

                        <span className="text-[10px] font-mono tabular-nums text-white/70">
                          {dbLabel(b.gain)}
                        </span>

                        {/* Where this bus physically goes. The programme is
                            untouched by this: a bus is a separate mix, so
                            sending one to a wedge cannot alter what the
                            audience hears. */}
                        <select
                          value={busOut[b.id] ?? ''}
                          onChange={e => {
                            ensureRunning()
                            const device = e.target.value
                            setBusOut(o => ({ ...o, [b.id]: device }))
                            if (!device) stopBusRoute(b.id)
                            else routeBusToDevice(b.id, getAudioMixer()?.auxStream(b.id) ?? null, device)
                          }}
                          title="Send this bus to an output — a wedge, an overflow room, an interface"
                          className="w-full h-[19px] rounded bg-black/40 border border-white/10 text-[8px] text-white/70 px-1 outline-none focus:border-[rgb(var(--accent))]"
                        >
                          <option value="">Not routed</option>
                          {outputs.filter(d => d.deviceId).map(d => (
                            <option key={d.deviceId} value={d.deviceId}>
                              {d.label || 'Output ' + d.deviceId.slice(0, 6)}
                            </option>
                          ))}
                        </select>

                        {/* Feed this bus to the broadcast or the archive
                            instead of the master. Separate choices: wanting a
                            clean recording is not wanting a clean stream. */}
                        <div className="flex w-full gap-1">
                          <button
                            onClick={() => setStreamBus(streamBusId === b.id ? null : b.id)}
                            title={streamBusId === b.id
                              ? 'The stream carries this bus. Click to go back to the master.'
                              : 'Send this bus to the stream instead of the master'}
                            className={cn('flex-1 py-1 rounded text-[8px] font-bold transition-colors',
                              streamBusId === b.id
                                ? 'bg-rose-500/80 text-white'
                                : 'bg-white/[0.05] text-white/35 hover:text-white/65')}
                          >
                            STREAM
                          </button>
                          <button
                            onClick={() => setRecordBus(recordBusId === b.id ? null : b.id)}
                            title={recordBusId === b.id
                              ? 'The recording carries this bus. Click to go back to the master.'
                              : 'Send this bus to the recording instead of the master'}
                            className={cn('flex-1 py-1 rounded text-[8px] font-bold transition-colors',
                              recordBusId === b.id
                                ? 'bg-amber-500/80 text-black'
                                : 'bg-white/[0.05] text-white/35 hover:text-white/65')}
                          >
                            REC
                          </button>
                        </div>

                        <div className="flex w-full gap-1">
                          <button
                            onClick={() => { ensureRunning(); getAudioMixer()?.setAuxMuted(b.id, !b.muted); syncBuses() }}
                            className={cn('flex-1 py-1 rounded text-[8px] font-bold transition-colors',
                              b.muted ? 'bg-red-600/80 text-white' : 'bg-emerald-500/15 text-emerald-300')}
                          >{b.muted ? 'MUTED' : 'ON'}</button>
                          <button
                            onClick={() => {
                              stopBusRoute(b.id)
                              setBusOut(o => { const n = { ...o }; delete n[b.id]; return n })
                              getAudioMixer()?.removeAuxBus(b.id)
                              syncBuses()
                            }}
                            title="Remove this bus. Send levels are kept, in case this was a slip."
                            className="px-1.5 py-1 rounded text-[8px] font-bold bg-white/[0.06] text-white/40 hover:text-rose-300"
                          >×</button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Sends. One row per channel, one knob per bus. */}
                  {strips.length === 0 ? (
                    <p className="text-[10.5px] text-white/30 pt-1">
                      Sends appear here once a channel exists.
                    </p>
                  ) : (
                    <div className="rounded-lg bg-well border border-white/[0.07] overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-white/[0.07]">
                            <th className="px-2.5 py-1.5 text-[9px] font-bold uppercase tracking-wider text-white/40">
                              Channel
                            </th>
                            {buses.map(b => (
                              <th key={b.id} className="px-2 py-1.5 text-[9px] font-bold uppercase tracking-wider text-white/40 text-center">
                                {b.label}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {strips.map(strip => (
                            <tr key={strip.id} className="border-b border-white/[0.04] last:border-0">
                              <td className="px-2.5 py-1.5 text-[10.5px] text-white/75 truncate max-w-[150px]">
                                {strip.label}
                              </td>
                              {buses.map(b => (
                                <td key={b.id} className="px-2 py-1.5 text-center">
                                  <Knob
                                    value={mixer?.getSend(strip.id, b.id) ?? 0}
                                    min={0} max={2} defaultValue={0}
                                    size={30} color="#38bdf8"
                                    display={(mixer?.getSend(strip.id, b.id) ?? 0) < 0.001
                                      ? 'off' : dbLabel(mixer?.getSend(strip.id, b.id) ?? 0)}
                                    onChange={v => {
                                      ensureRunning()
                                      getAudioMixer()?.setSend(strip.id, b.id, v)
                                      update(strip.id, {})
                                    }}
                                  />
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* The rack sits in a panel with rails, the way a hardware desk
              does. It is not decoration: it bounds the channels against the
              page so a long rack still reads as one instrument, and it gives
              the section its name the way the metalwork would. */}
          <div
            className="rounded-xl border border-white/[0.07] border-x-[3px] border-x-[#b9ad92]/25 p-3 pb-2"
            style={{ background: 'linear-gradient(180deg,rgba(14,14,18,.92),rgba(22,22,28,.92))' }}
          >
          <div className="flex gap-2 overflow-x-auto pb-2">
            {/* A desk with no inputs is still a desk. Empty slots keep the
                geometry and the master in place from the moment GloryCast
                opens, instead of a placeholder card that has to be replaced
                by a different layout the moment a source arrives. They are
                plainly inert — no knob, no fader, nothing to click — so the
                rack is never mistaken for channels that are not responding. */}
            {strips.length === 0 && Array.from({ length: 8 }, (_, i) => (
              <div key={'slot' + i}
                aria-hidden
                className="shrink-0 w-[118px] rounded-lg bg-chrome/40 border border-dashed border-white/[0.07] flex flex-col items-center justify-center py-6 select-none">
                <Mic size={18} className="text-white/[0.09]" />
                <span className="mt-2 text-[9px] uppercase tracking-wider text-white/[0.18]">
                  Empty
                </span>
              </div>
            ))}
            {strips.map(strip => (
              <div key={strip.id}
                className="shrink-0 w-[118px] rounded-lg bg-chrome border border-white/[0.09] flex flex-col">

                {/* Name plate. */}
                <div title={strip.label}
                  className="px-2 py-1.5 border-b border-white/[0.08] bg-well rounded-t-lg">
                  <div className="text-[10.5px] font-semibold text-white/85 truncate leading-tight text-center">
                    {strip.label}
                  </div>
                </div>

                <div className="px-2 py-2 flex flex-col items-center gap-1.5">
                  {/* Delay. A camera down an NDI or SDI path lands later than
                      the desk feed, and the voice runs ahead of the mouth. */}
                  <Knob
                    value={strip.delayMs}
                    min={0} max={200} defaultValue={0}
                    size={46} color="#cbd5e1"
                    onChange={v => setDelay(strip.id, Math.round(v))}
                  />
                  <div className="flex items-baseline gap-1 -mt-0.5">
                    <span className="text-[12px] font-mono tabular-nums text-white/85">
                      {Math.round(strip.delayMs)}
                    </span>
                    <span className="text-[7.5px] text-white/35">ms</span>
                  </div>

                  {/* Hardware desks rule off the switching from the
                      faders, so the eye drops straight to the level. */}
                  <div className="w-full h-px bg-amber-500/35 mt-0.5" />

                  {/* Fader on a printed scale, with the meter beside it —
                      the pair an operator actually reads. */}
                  <div className="flex items-start gap-1 pt-1">
                    <Fader
                      gain={strip.gain}
                      onChange={g => setGain(strip.id, g)}
                      height={186}
                    />
                    <Meter db={levels[strip.id] ?? -60} height={186} width={7} />
                  </div>

                  {/* The number under the fader is the level, not the knob. */}
                  <div className="w-full mt-1 py-1 rounded bg-black/45 border border-white/[0.07] text-center">
                    <span className="text-[11px] font-mono tabular-nums text-white/80">
                      {dbLabel(strip.gain)}
                    </span>
                  </div>
                </div>

                {/* ON is the channel's own switch; mute is the same state put
                    the way a desk puts it, so a lit strip means audible. */}
                <div className="flex border-t border-white/[0.08] mt-auto">
                  <button
                    onClick={() => toggleMute(strip.id, !strip.muted)}
                    title="ON — channel open to the bus"
                    className={cn('flex-1 py-1.5 text-[9px] font-bold rounded-bl-lg transition-colors',
                      strip.muted
                        ? 'text-white/30 hover:text-white/55 hover:bg-white/[0.06]'
                        : 'text-emerald-300 bg-emerald-500/15')}
                  >ON</button>
                  <button
                    onClick={() => toggleFollow(strip.id, !strip.followVideo)}
                    title="AUTO — heard only while this source is on programme"
                    className={cn('flex-1 py-1.5 text-[9px] font-bold border-x border-white/[0.08] transition-colors',
                      strip.followVideo
                        ? (strip.id === programId ? 'text-green-300 bg-green-500/25' : 'text-green-400/70 bg-green-500/10')
                        : 'text-white/30 hover:text-white/55 hover:bg-white/[0.06]')}
                  >AUTO</button>
                  <button
                    onClick={() => setFxFor(fxFor === strip.id ? null : strip.id)}
                    title="EQ, pan and solo for this channel"
                    className={cn('flex-1 py-1.5 text-[9px] font-bold rounded-br-lg transition-colors',
                      fxFor === strip.id
                        ? 'text-purple-200 bg-purple-500/25'
                        : strip.soloed || strip.pan !== 0 || strip.eq.low || strip.eq.mid || strip.eq.high
                          ? 'text-purple-300/80 bg-purple-500/10'
                          : 'text-white/30 hover:text-white/55 hover:bg-white/[0.06]')}
                  >FX</button>
                </div>
              </div>
            ))}

            {/* Master. Same shape as a channel so the caps line up and the
                bus can be read against the inputs at a glance — but no delay
                knob and no AUTO, neither of which means anything on a bus. */}
            <div className="shrink-0 w-[118px] rounded-lg bg-purple-600/[0.07] border border-purple-500/30 flex flex-col">
              <div className="px-2 py-1.5 border-b border-purple-500/20 bg-purple-500/10 rounded-t-lg">
                <div className="text-[10.5px] font-semibold text-purple-200 text-center leading-tight">Master</div>
              </div>

              <div className="px-2 py-2 flex flex-col items-center gap-1.5">
                {/* Where a channel carries its delay knob, the bus says what
                    is protecting it. */}
                <div className="h-[46px] flex items-center">
                  <span className="text-[8px] text-purple-300/55 text-center leading-snug px-1">
                    Limiter on this bus — a sudden peak cannot clip the stream.
                  </span>
                </div>
                <div className="h-[16px]" />

                <div className="flex items-start gap-1 pt-1">
                  <Fader
                    tone="red"
                    gain={masterGain}
                    onChange={g => { ensureRunning(); mixer?.setMasterGain(g); setMasterGain(g) }}
                    height={186}
                  />
                  {/* Stereo on the master: a channel that has gone one-sided
                      is only visible against the other leg. */}
                  <Meter db={levels.__master ?? -60} height={186} width={7} stereo />
                </div>

                <div className="w-full mt-1 py-1 rounded bg-black/45 border border-purple-500/20 text-center">
                  <span className="text-[11px] font-mono tabular-nums text-purple-200/90">
                    {dbLabel(masterGain)}
                  </span>
                </div>

                {monitorControls}
              </div>

              <div className="border-t border-purple-500/20 mt-auto">
                <div className="py-1.5 text-[9px] font-bold text-center text-purple-200/70">
                  TO ENCODER
                </div>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-3 pt-1.5 mt-1 border-t border-white/[0.05]">
            <span className="text-[9px] font-bold uppercase tracking-[0.18em] text-white/30">
              Audio Mixer
            </span>
            <span className="text-[9px] text-white/20">
              {strips.length === 0
                ? 'No inputs yet — channels appear here as sources are added'
                : strips.length + (strips.length === 1 ? ' channel' : ' channels') + ' → master → encoder'}
            </span>
          </div>
          </div>
          </>
      </div>
    </div>
  )
}
