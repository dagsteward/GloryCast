import { useEffect, useRef, useState } from 'react'
import { Mic, RotateCcw, Volume2, VolumeX, Headphones, AlertTriangle } from 'lucide-react'
import { getAudioMixer } from '../hooks/useAudioMixer'
import { useMediaEngine, getStream } from '../hooks/useMediaEngine'
import { cn } from '../lib/utils'
import { Knob } from '../components/audio/Knob'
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
}

const dbLabel = (gain: number) =>
  gain <= 0.001 ? '-∞' : `${(20 * Math.log10(gain)).toFixed(1)}`

export function AudioMixerPage() {
  const sources = useMediaEngine(s => s.sources)
  const programId = useMediaEngine(s => s.programId)
  const [strips, setStrips] = useState<Strip[]>([])
  const [masterGain, setMasterGain] = useState(1)
  const [levels, setLevels] = useState<Record<string, number>>({})
  const [running, setRunning] = useState(false)
  const rafRef = useRef(0)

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
  const toggleFollow = (id: string, followVideo: boolean) => { ensureRunning(); mixer?.setFollowVideo(id, followVideo); update(id, { followVideo }) }
  const resetStrip = (id: string) => {
    mixer?.resetChannel(id)
    update(id, { pan: 0, eq: { low: 0, mid: 0, high: 0 } })
  }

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
          {!running && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/25 shrink-0">
              <AlertTriangle size={13} className="text-amber-400" />
              <span className="text-[11.5px] text-amber-300">
                Audio is suspended until you interact — click any fader.
              </span>
            </div>
          )}
        </div>

        {strips.length === 0 ? (
          <div className="rounded-xl bg-chrome border border-white/[0.06] p-10 text-center">
            <Mic size={26} className="mx-auto mb-3 text-white/20" />
            <p className="text-[13px] text-white/45">No audio sources yet.</p>
            <p className="text-[12px] text-white/30 mt-1">
              Add a camera or microphone on the Production page and its channel appears here.
            </p>
          </div>
        ) : (
          <div className="flex gap-2 overflow-x-auto pb-2">
            {strips.map(strip => (
              <div key={strip.id}
                className="shrink-0 w-[132px] rounded-xl bg-chrome border border-white/[0.07] p-2.5 flex flex-col gap-2.5">

                <div className="min-w-0 pb-2 border-b border-white/[0.06]">
                  <div title={strip.label} className="text-[11.5px] font-semibold text-white/90 truncate leading-tight">
                    {strip.label}
                  </div>
                  <div className="text-[9px] text-white/35 uppercase tracking-wider mt-0.5">Input</div>
                </div>

                {/* EQ — fixed bands, not parametric. A volunteer needs "less
                    boom, more clarity", not a frequency and a Q. */}
                <div className="flex justify-between">
                  {([
                    ['low',  'Low',  '#38bdf8'],
                    ['mid',  'Mid',  '#a855f7'],
                    ['high', 'Hi',   '#f472b6'],
                  ] as const).map(([band, label, color]) => (
                    <Knob
                      key={band}
                      label={label}
                      value={strip.eq[band]}
                      min={-12} max={12} defaultValue={0}
                      size={34} color={color} bipolar
                      display={strip.eq[band] === 0 ? '0' : `${strip.eq[band] > 0 ? '+' : ''}${strip.eq[band].toFixed(0)}`}
                      onChange={v => setEq(strip.id, band, Math.round(v * 2) / 2)}
                    />
                  ))}
                </div>

                <div className="flex justify-center">
                  <Knob
                    label="Pan"
                    value={strip.pan}
                    min={-1} max={1} defaultValue={0}
                    size={38} color="#22d3ee" bipolar
                    display={strip.pan === 0 ? 'C'
                      : strip.pan < 0 ? `L${Math.round(-strip.pan * 100)}`
                      : `R${Math.round(strip.pan * 100)}`}
                    onChange={v => setPan(strip.id, v)}
                  />
                </div>

                <div className="flex items-end justify-center gap-1.5 pt-1">
                  <input
                    type="range" min={0} max={2} step={0.01} value={strip.gain}
                    onChange={e => setGain(strip.id, +e.target.value)}
                    style={{ writingMode: 'vertical-lr', direction: 'rtl', width: '16px', height: '150px' }}
                    className="accent-emerald-500"
                    aria-label={`${strip.label} level`}
                  />
                  <Meter db={levels[strip.id] ?? -60} height={150} width={9} scale />
                </div>

                <div className="text-center text-[10px] font-mono tabular-nums text-white/60">
                  {dbLabel(strip.gain)} dB
                </div>

                <div className="flex items-center gap-1">
                  <button
                    onClick={() => toggleMute(strip.id, !strip.muted)}
                    title="Mute"
                    className={cn('flex-1 py-1.5 rounded-md text-[10px] font-bold transition-colors',
                      strip.muted ? 'bg-red-600 text-white' : 'bg-white/[0.06] text-white/60 hover:bg-white/[0.12]')}
                  >{strip.muted ? <VolumeX size={11} className="mx-auto" /> : <Volume2 size={11} className="mx-auto" />}</button>
                  <button
                    onClick={() => toggleSolo(strip.id, !strip.soloed)}
                    title="Solo"
                    className={cn('flex-1 py-1.5 rounded-md text-[10px] font-bold transition-colors',
                      strip.soloed ? 'bg-yellow-500 text-black' : 'bg-white/[0.06] text-white/60 hover:bg-white/[0.12]')}
                  ><Headphones size={11} className="mx-auto" /></button>
                  <button
                    onClick={() => toggleFollow(strip.id, !strip.followVideo)}
                    title="AUTO — heard only while this source is on programme"
                    className={cn('flex-1 py-1.5 rounded-md text-[9px] font-bold transition-colors',
                      strip.followVideo
                        ? (strip.id === programId ? 'bg-green-500 text-black' : 'bg-green-500/25 text-green-300')
                        : 'bg-white/[0.06] text-white/60 hover:bg-white/[0.12]')}
                  >AUTO</button>
                  <button
                    onClick={() => resetStrip(strip.id)}
                    title="Flatten EQ and centre pan"
                    className="flex-1 py-1.5 rounded-md bg-white/[0.06] text-white/50 hover:bg-white/[0.12] transition-colors"
                  ><RotateCcw size={11} className="mx-auto" /></button>
                </div>
              </div>
            ))}

            {/* Master */}
            <div className="shrink-0 w-[132px] rounded-xl bg-purple-600/10 border border-purple-500/30 p-2.5 flex flex-col gap-2.5">
              <div className="pb-2 border-b border-purple-500/15">
                <div className="text-[11.5px] font-semibold text-purple-200 leading-tight">Master</div>
                <div className="text-[9px] text-purple-300/55 uppercase tracking-wider mt-0.5">To encoder</div>
              </div>

              <p className="text-[9px] text-white/30 leading-relaxed">
                A limiter sits on this bus so a sudden peak cannot clip the stream.
              </p>

              <div className="flex items-end justify-center gap-1.5 mt-auto pt-1">
                <input
                  type="range" min={0} max={2} step={0.01} value={masterGain}
                  onChange={e => { ensureRunning(); const v = +e.target.value; mixer?.setMasterGain(v); setMasterGain(v) }}
                  style={{ writingMode: 'vertical-lr', direction: 'rtl', width: '16px', height: '150px' }}
                  className="accent-purple-500"
                  aria-label="Master level"
                />
                {/* Stereo on the master: a channel that has gone one-sided is
                    only visible against the other leg. */}
                <Meter db={levels.__master ?? -60} height={150} width={9} scale stereo />
              </div>

              <div className="text-center text-[10px] font-mono tabular-nums text-purple-200/80">
                {dbLabel(masterGain)} dB
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
