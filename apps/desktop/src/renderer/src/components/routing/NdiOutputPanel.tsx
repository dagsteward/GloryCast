/**
 * Sending the programme out as an NDI source.
 *
 * The reason an operator reaches for this is almost always Zoom, Teams or
 * Meet, so the panel says so plainly rather than assuming NDI is the point.
 */
import { useEffect, useState } from 'react'
import { Radio, AlertCircle, ExternalLink, Users, Volume2, Smartphone,
         Loader2, CheckCircle2, AlertTriangle } from 'lucide-react'
import { cn } from '../../lib/utils'
import { useNdiOutput, NDI_SIZES, VERTICAL_RATES, type NdiSize } from '../../hooks/useNdiOutput'
import { useVerticalStore } from '../../stores/verticalStore'

export function NdiOutputPanel() {
  const {
    enabled, name, size, fps, error, runtimeMissing, connections, framesSent,
    audioRunning, audioError, audioSamples, audioRate,
    setName, setSize, setFps, enable, disable, refresh,
    verticalEnabled, verticalName, verticalFps, verticalError,
    verticalFramesSent, verticalConnections,
    setVerticalName, setVerticalFps, enableVertical, disableVertical,
  } = useNdiOutput()

  // Checked when the panel opens, and again when sending is turned on - that
  // is the moment an operator goes and looks in Zoom's camera list.
  const [vi, setVi] = useState<{ stage: 'missing' | 'idle' | 'ready'; installed: boolean; cameraName: string | null; download: string; hint: string } | null>(null)
  useEffect(() => {
    let alive = true
    void window.glorycast?.virtualInput?.detect?.().then(r => { if (alive) setVi(r) })
    return () => { alive = false }
  }, [enabled])


  // The vertical feed's own shape, not a second choice of one. Offering a
  // separate size here would only let the operator pick one that does not
  // match what is being composed, and a 9:16 feed squeezed into 16:9 is the
  // exact failure the dual-format pipeline exists to prevent.
  const vert = useVerticalStore()

  // Only while sending, and not often: the connection count takes a lock on
  // the NDI side, so asking for it constantly is not free.
  useEffect(() => {
    if (!enabled && !verticalEnabled) return
    void refresh()
    const t = setInterval(() => { void refresh() }, 2000)
    return () => clearInterval(t)
  }, [enabled, verticalEnabled, refresh])

  // The vertical feed can be switched off while its sender is running, which
  // would leave a source on the network quietly publishing nothing.
  useEffect(() => {
    if (verticalEnabled && !vert.enabled) void disableVertical()
  }, [verticalEnabled, vert.enabled, disableVertical])

  const dims = NDI_SIZES[size]

  return (
    <section className="card-premium p-3">
      <div className="flex items-start justify-between gap-3 mb-2">
        <div>
          <h2 className="text-[9.5px] font-bold uppercase tracking-wider text-white/40">
            Send to Zoom, Teams or Meet
          </h2>
          <p className="text-[10.5px] text-white/45 mt-1 leading-snug max-w-lg">
            GloryCast publishes the programme as an NDI source. NDI&rsquo;s free
            Virtual Input then offers it to any conferencing app as an
            ordinary webcam &mdash; pick <span className="text-white/70">NDI Video</span> in
            the camera list.
          </p>
        </div>

        <button
          onClick={() => { void (enabled ? disable() : enable()) }}
          className={cn(
            'shrink-0 px-3 py-1.5 rounded-md text-[11px] font-semibold border transition-colors',
            enabled
              ? 'bg-teal-600/20 border-teal-500/40 text-teal-200 hover:bg-teal-600/30'
              : 'bg-white/[0.04] border-white/12 text-white/70 hover:bg-white/[0.08]',
          )}
        >
          {enabled ? 'Sending' : 'Start sending'}
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/[0.07] px-2.5 py-2 mb-2">
          <AlertCircle size={13} className="text-amber-300 shrink-0 mt-0.5" />
          <div className="text-[10.5px] leading-snug">
            <p className="text-amber-100/90">{error}</p>
            {runtimeMissing && (
              <a
                href="https://ndi.video/tools/"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 mt-1 text-amber-200 hover:text-amber-100 underline"
              >
                Get NDI Tools &mdash; free <ExternalLink size={9} />
              </a>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-[1fr_auto] gap-3 items-start">
        <label className="block">
          <span className="text-[9px] font-bold uppercase tracking-wider text-white/35">
            Name on the network
          </span>
          <input
            value={name}
            onChange={e => setName(e.target.value)}
            disabled={enabled}
            className={cn(
              'mt-1 w-full rounded-md bg-black/30 border border-white/[0.08] px-2 py-1.5',
              'text-[11.5px] text-white/85 outline-none focus:border-teal-500/40',
              enabled && 'opacity-50 cursor-not-allowed',
            )}
          />
        </label>

        <div>
          <span className="text-[9px] font-bold uppercase tracking-wider text-white/35">
            Size
          </span>
          <div className="mt-1 flex gap-1">
            {(Object.keys(NDI_SIZES) as NdiSize[]).map(k => (
              <button
                key={k}
                onClick={() => setSize(k)}
                title={NDI_SIZES[k].cost}
                className={cn(
                  'px-2 py-1.5 rounded-md text-[10.5px] font-semibold border transition-colors',
                  size === k
                    ? 'bg-teal-600/20 border-teal-500/40 text-teal-200'
                    : 'bg-white/[0.03] border-white/[0.08] text-white/55 hover:bg-white/[0.07]',
                )}
              >
                {NDI_SIZES[k].label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Frame rate is a real choice, not a constant: 4K cannot hold 30 on
          this class of machine, and saying so is better than missing half
          the frames quietly. */}
      <div className="mt-2">
        <span className="text-[9px] font-bold uppercase tracking-wider text-white/35">
          Frame rate
        </span>
        <div className="mt-1 flex gap-1">
          {[15, 25, 30, 60].filter(r => r <= dims.maxFps).map(r => (
            <button
              key={r}
              onClick={() => setFps(r)}
              className={cn(
                'px-2 py-1 rounded-md text-[10.5px] font-semibold border transition-colors',
                fps === r
                  ? 'bg-teal-600/20 border-teal-500/40 text-teal-200'
                  : 'bg-white/[0.03] border-white/[0.08] text-white/55 hover:bg-white/[0.07]',
              )}
            >
              {r}fps
            </button>
          ))}
          <span className="self-center ml-1 text-[9.5px] text-white/30">
            {dims.label} tops out at {dims.maxFps}fps here
          </span>
        </div>
      </div>

      {/* The honest part. A readback is paid for out of programme's own
          budget, and an operator choosing 4K deserves to know that before a
          service rather than after one. */}
      <p className={cn('text-[9.5px] mt-2 leading-snug',
        dims.tone === 'heavy' ? 'text-amber-300/70'
          : dims.tone === 'fine' ? 'text-white/40' : 'text-white/30')}>
        <span className="text-white/55">{dims.label} at {fps}fps</span> costs {dims.cost}. {dims.who}
      </p>

      {enabled && (
        <div className="flex items-center gap-4 mt-2 pt-2 border-t border-white/[0.06]">
          <span className="flex items-center gap-1.5 text-[10px] text-white/55">
            <Radio size={11} className="text-teal-300" />
            {framesSent.toLocaleString()} frames sent
          </span>
          <span
            className="flex items-center gap-1.5 text-[10px] text-white/55"
            title={audioError ?? undefined}
          >
            <Volume2 size={11} className={audioRunning ? 'text-teal-300' : 'text-amber-300'} />
            {audioRunning
              ? (audioSamples > 0
                  // Samples mean nothing to an operator; seconds of sound do.
                  ? `${Math.floor(audioSamples / (audioRate || 48000)).toLocaleString()}s of audio`
                  : 'audio starting')
              : 'video only — no audio'}
          </span>
          <span className="flex items-center gap-1.5 text-[10px] text-white/55">
            <Users size={11} className={connections > 0 ? 'text-teal-300' : 'text-white/25'} />
            {connections === 0
              ? 'nobody watching yet'
              : `${connections} receiver${connections === 1 ? '' : 's'}`}
          </span>
        </div>
      )}

      {/* The half of the chain that is not ours.
          Sending works and the panel says "Sending", but a conferencing app
          does not look for NDI sources - it looks for cameras. Without
          Virtual Input in between there is nothing in Zoom's list, and the
          operator fairly concludes the feature is broken. It is not; a piece
          is missing, so the app says which, and whether it is here. */}
      <div className={cn('mt-3 flex items-start gap-2 rounded-md border px-2.5 py-2',
                         vi === null ? 'border-white/10 bg-black/20'
                         : vi.stage === 'ready' ? 'border-teal-400/25 bg-teal-400/[0.06]'
                                               : 'border-amber-400/25 bg-amber-400/[0.06]')}>
        {vi === null
          ? <Loader2 size={12} className="mt-0.5 shrink-0 animate-spin text-white/35" />
          : vi.stage === 'ready'
            ? <CheckCircle2 size={12} className="mt-0.5 shrink-0 text-teal-300" />
            : <AlertTriangle size={12} className="mt-0.5 shrink-0 text-amber-300" />}
        <div className="min-w-0 flex-1">
          <p className="text-[10.5px] leading-relaxed text-white/70">
            {vi === null ? 'Checking what this machine can offer to Zoom…' : vi.hint}
          </p>
          {vi && vi.stage === 'missing' && (
            <button
              onClick={() => { void window.glorycast?.shell?.openExternal?.(vi.download) }}
              className="mt-1.5 rounded border border-amber-400/30 bg-amber-400/10 px-2 py-0.5
                         text-[10px] font-semibold text-amber-200 hover:bg-amber-400/20"
            >
              Get NDI Tools — free
            </button>
          )}
        </div>
      </div>


      {/* The vertical feed as its own source. Second, and visibly secondary:
          most operators want the wide one, and a panel that gives equal
          weight to both makes the common case harder to find. */}
      <div className="mt-3 pt-3 border-t border-white/[0.06]">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide
                           text-white/70 uppercase">
              <Smartphone size={12} className={verticalEnabled ? 'text-teal-300' : 'text-white/35'} />
              Also send the vertical feed
            </h3>
            <p className="text-[11px] text-white/40 mt-1 leading-relaxed">
              {vert.enabled
                ? <>A second NDI source at {vert.shape.width}&nbsp;&times;&nbsp;{vert.shape.height},
                    framed for a phone. It takes the vertical feed's own shape, so what goes out
                    is what you composed, not a crop of the wide one.</>
                : <>The vertical feed is off. Turn it on in Production and this can publish it
                    as a second NDI source alongside the programme.</>}
            </p>
          </div>
          <button
            type="button"
            disabled={!vert.enabled}
            onClick={() => { void (verticalEnabled ? disableVertical() : enableVertical()) }}
            className={cn(
              'shrink-0 px-3 py-1.5 rounded-md text-[11px] font-semibold transition-colors',
              !vert.enabled
                ? 'bg-white/[0.04] text-white/25 cursor-not-allowed'
                : verticalEnabled
                  ? 'bg-teal-400/15 text-teal-200 hover:bg-teal-400/25'
                  : 'bg-white/[0.06] text-white/70 hover:bg-white/[0.1]',
            )}
          >
            {verticalEnabled ? 'Sending' : 'Start sending'}
          </button>
        </div>

        {vert.enabled && (
          <div className="flex flex-wrap items-end gap-4 mt-3">
            <label className="flex-1 min-w-[180px]">
              <span className="block text-[10px] uppercase tracking-wide text-white/35 mb-1">
                Name on the network
              </span>
              <input
                value={verticalName}
                onChange={e => setVerticalName(e.target.value)}
                disabled={verticalEnabled}
                className="w-full px-2.5 py-1.5 rounded-md bg-black/30 border border-white/[0.08]
                           text-[12px] text-white/85 disabled:text-white/40
                           focus:outline-none focus:border-teal-400/40"
              />
            </label>
            <div>
              <span className="block text-[10px] uppercase tracking-wide text-white/35 mb-1">
                Frame rate
              </span>
              <div className="flex gap-1">
                {VERTICAL_RATES.map(r => (
                  <button
                    key={r.fps}
                    type="button"
                    onClick={() => setVerticalFps(r.fps)}
                    title={r.note}
                    className={cn(
                      'px-2 py-1.5 rounded-md text-[11px] transition-colors',
                      verticalFps === r.fps
                        ? r.safe
                          ? 'bg-teal-400/15 text-teal-200'
                          : 'bg-amber-400/15 text-amber-200'
                        : 'bg-white/[0.04] text-white/50 hover:bg-white/[0.08]',
                    )}
                  >
                    {r.fps}fps
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {vert.enabled && (() => {
          const rate = VERTICAL_RATES.find(r => r.fps === verticalFps)
          if (!rate) return null
          return (
            <p className={cn('text-[11px] mt-2 leading-relaxed',
              rate.safe ? 'text-white/35' : 'text-amber-300/80')}>
              {!rate.safe && <AlertCircle size={11} className="inline mr-1 -mt-px" />}
              <span className="text-white/55">{verticalFps}fps</span> {rate.note}.
              {' '}A second 1080&nbsp;&times;&nbsp;1920 picture has to be composed separately
              from the programme, which is why it costs more than its size suggests.
            </p>
          )
        })()}

        {verticalError && (
          <p className="flex items-start gap-1.5 mt-2 text-[11px] text-amber-300/90">
            <AlertCircle size={12} className="mt-px shrink-0" />
            {verticalError}
          </p>
        )}

        {verticalEnabled && (
          <div className="flex items-center gap-4 mt-2 pt-2 border-t border-white/[0.06]">
            <span className="flex items-center gap-1.5 text-[10px] text-white/55">
              <Radio size={11} className="text-teal-300" />
              {verticalFramesSent.toLocaleString()} frames sent
            </span>
            <span className="flex items-center gap-1.5 text-[10px] text-white/55">
              <Users size={11} className={verticalConnections > 0 ? 'text-teal-300' : 'text-white/25'} />
              {verticalConnections === 0
                ? 'nobody watching yet'
                : `${verticalConnections} receiver${verticalConnections === 1 ? '' : 's'}`}
            </span>
            {/* Said plainly, because a receiver expecting sound on this one
                and finding none would reasonably call it broken. */}
            <span className="text-[10px] text-white/30">
              audio travels on the programme source
            </span>
          </div>
        )}
      </div>
    </section>
  )
}
