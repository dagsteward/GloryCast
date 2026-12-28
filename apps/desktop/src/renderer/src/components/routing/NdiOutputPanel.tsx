/**
 * Sending the programme out as an NDI source.
 *
 * The reason an operator reaches for this is almost always Zoom, Teams or
 * Meet, so the panel says so plainly rather than assuming NDI is the point.
 */
import { useEffect } from 'react'
import { Radio, AlertCircle, ExternalLink, Users, Volume2 } from 'lucide-react'
import { cn } from '../../lib/utils'
import { useNdiOutput, NDI_SIZES, type NdiSize } from '../../hooks/useNdiOutput'

export function NdiOutputPanel() {
  const {
    enabled, name, size, fps, error, runtimeMissing, connections, framesSent,
    audioRunning, audioError, audioSamples, audioRate,
    setName, setSize, setFps, enable, disable, refresh,
  } = useNdiOutput()

  // Only while sending, and not often: the connection count takes a lock on
  // the NDI side, so asking for it constantly is not free.
  useEffect(() => {
    if (!enabled) return
    void refresh()
    const t = setInterval(() => { void refresh() }, 2000)
    return () => clearInterval(t)
  }, [enabled, refresh])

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
    </section>
  )
}
