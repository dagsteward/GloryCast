import { Network, Radio, Eye, Layers, AlertCircle } from 'lucide-react'
import { useMediaEngine } from '../hooks/useMediaEngine'
import { useAppStore } from '../stores/appStore'
import { useOverlayStore } from '../stores/overlayStore'
import { cn } from '../lib/utils'
import { NdiOutputPanel } from '../components/routing/NdiOutputPanel'

/**
 * Routing — every source against every bus it can reach.
 *
 * The switcher answers "what is on air now". This answers "where does each
 * source go", which is the question you have while building a show rather
 * than running one, and the one a wall of tiles cannot show: with a dozen
 * sources you cannot see at a glance that camera 3 is on air AND sitting in
 * overlay 2, which is how a shot ends up composited over itself.
 *
 * Every cell is live. Nothing here is a view of the routing — it is the
 * routing, driving the same state the switcher does, so the two can never
 * disagree.
 */

interface Bus {
  id: string
  label: string
  short: string
  icon: typeof Radio
  tone: string
}

const BUSES: Bus[] = [
  { id: 'pgm', label: 'Program',   short: 'PGM', icon: Radio,  tone: 'bg-red-600 border-red-500' },
  { id: 'pvw', label: 'Preview',   short: 'PVW', icon: Eye,    tone: 'bg-emerald-600 border-emerald-500' },
  { id: 'ov0', label: 'Overlay 1', short: 'OV1', icon: Layers, tone: 'bg-purple-600 border-purple-500' },
  { id: 'ov1', label: 'Overlay 2', short: 'OV2', icon: Layers, tone: 'bg-purple-600 border-purple-500' },
  { id: 'ov2', label: 'Overlay 3', short: 'OV3', icon: Layers, tone: 'bg-purple-600 border-purple-500' },
  { id: 'ov3', label: 'Overlay 4', short: 'OV4', icon: Layers, tone: 'bg-purple-600 border-purple-500' },
]

export function RoutingPage() {
  const sources       = useMediaEngine(s => s.sources)
  const programSource = useAppStore(s => s.programSource)
  const previewSource = useAppStore(s => s.previewSource)
  const setPreview    = useAppStore(s => s.setPreviewSource)
  const destinations  = useAppStore(s => s.destinations)
  const isStreaming   = useAppStore(s => s.isStreaming)
  const channels      = useOverlayStore(s => s.channels)
  const assign        = useOverlayStore(s => s.assign)

  const routed = (sourceId: string, bus: string) => {
    if (bus === 'pgm') return programSource === sourceId
    if (bus === 'pvw') return previewSource === sourceId
    const i = Number(bus.slice(2))
    return channels[i]?.sourceId === sourceId
  }

  function route(sourceId: string, bus: string) {
    if (bus === 'pgm') {
      // Cutting straight to air from a grid is how someone puts the wrong
      // shot out, so Program routes through Preview instead. The switcher's
      // Take is still the only thing that changes what is broadcasting.
      setPreview(sourceId)
      return
    }
    if (bus === 'pvw') { setPreview(sourceId); return }
    const i = Number(bus.slice(2))
    assign(i, channels[i]?.sourceId === sourceId ? null : sourceId)
  }

  const live = sources.filter(s => s.hasVideo)

  return (
    <div className="h-full overflow-y-auto bg-app">
      <div className="max-w-5xl mx-auto px-6 py-6 space-y-5">
        <header className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-teal-600/15 border border-teal-500/25 flex items-center justify-center shrink-0">
            <Network size={17} className="text-teal-300" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-white/90">Routing</h1>
            <p className="text-[11.5px] text-white/45 mt-0.5 max-w-xl leading-snug">
              Every source against every bus it can reach. Cells are live — this
              is the routing itself, not a picture of it.
            </p>
          </div>
        </header>

        {live.length === 0 ? (
          <div className="card-premium p-8 text-center">
            <AlertCircle size={22} className="text-white/25 mx-auto mb-2" />
            <p className="text-[12px] text-white/55">No sources with a picture yet.</p>
            <p className="text-[10.5px] text-white/35 mt-1">
              Add a camera, capture or network source in Production and it appears here.
            </p>
          </div>
        ) : (
          <div className="card-premium overflow-hidden">
            <table className="w-full">
              <thead>
                <tr className="border-b border-white/[0.07]">
                  <th className="text-left px-3 py-2 text-[9.5px] font-bold uppercase tracking-wider text-white/40">
                    Source
                  </th>
                  {BUSES.map(b => (
                    <th key={b.id} className="px-1 py-2 w-16" title={b.label}>
                      <span className="flex flex-col items-center gap-0.5">
                        <b.icon size={10} className="text-white/35" />
                        <span className="text-[8.5px] font-bold tracking-wide text-white/45">{b.short}</span>
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {live.map(s => {
                  const onAir = programSource === s.id
                  const overlaid = channels.some((c) => c.sourceId === s.id && c.visible)
                  return (
                    <tr key={s.id} className="border-b border-white/[0.04] last:border-0 hover:bg-white/[0.02]">
                      <td className="px-3 py-1.5">
                        <span className="flex items-center gap-2 min-w-0">
                          <span className={cn('w-1.5 h-1.5 rounded-full shrink-0',
                            onAir ? 'bg-red-500' : 'bg-white/15')} />
                          <span className="text-[11px] text-white/80 truncate">{s.label}</span>
                          <span className="text-[8.5px] uppercase tracking-wide text-white/25 shrink-0">
                            {s.type}
                          </span>
                          {/* The thing a tile wall cannot tell you. */}
                          {onAir && overlaid && (
                            <span
                              className="text-[8px] px-1 py-px rounded bg-amber-600/25 text-amber-300 shrink-0"
                              title="On air and also in a live overlay — this shot is composited over itself"
                            >
                              OVER ITSELF
                            </span>
                          )}
                        </span>
                      </td>
                      {BUSES.map(b => {
                        const on = routed(s.id, b.id)
                        const isPgm = b.id === 'pgm'
                        return (
                          <td key={b.id} className="px-1 py-1.5 text-center">
                            <button
                              onClick={() => route(s.id, b.id)}
                              disabled={isPgm}
                              title={isPgm
                                ? on ? `${s.label} is on air` : 'Program only changes on Take — route to Preview instead'
                                : on ? `Clear ${s.label} from ${b.label}` : `Route ${s.label} to ${b.label}`}
                              className={cn(
                                'w-8 h-6 rounded border mx-auto block transition-colors',
                                on ? b.tone
                                   : isPgm ? 'border-white/[0.06] bg-white/[0.01] cursor-default'
                                           : 'border-white/[0.09] bg-white/[0.02] hover:border-white/25 hover:bg-white/[0.06]',
                              )}
                            >
                              {on && <span className="text-[8px] font-bold text-white">●</span>}
                            </button>
                          </td>
                        )
                      })}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        <NdiOutputPanel />

        {/* Stream destinations are outputs of the programme, not places a
            source can be routed independently — one compositor, one picture.
            Shown so the chain is complete, and read-only so it does not
            pretend otherwise. */}
        <section className="card-premium p-3">
          <h2 className="text-[9.5px] font-bold uppercase tracking-wider text-white/40 mb-2">
            Where the programme goes
          </h2>
          <div className="flex flex-wrap gap-1.5">
            {destinations.map(d => (
              <span
                key={d.id}
                className={cn(
                  'flex items-center gap-1.5 px-2 py-1 rounded-md border text-[10px]',
                  d.enabled && isStreaming
                    ? 'border-red-500/40 bg-red-600/10 text-white/80'
                    : d.enabled
                      ? 'border-white/12 bg-white/[0.03] text-white/60'
                      : 'border-white/[0.06] bg-white/[0.01] text-white/30',
                )}
              >
                <span className={cn('w-1.5 h-1.5 rounded-full',
                  d.enabled && isStreaming ? 'bg-red-500 live-dot' : d.enabled ? 'bg-white/30' : 'bg-white/10')} />
                {d.name}
              </span>
            ))}
          </div>
          <p className="text-[9.5px] text-white/30 mt-2 leading-snug">
            Each enabled destination carries the programme. Sending different
            pictures to different destinations at once needs a second
            programme, which the engine does not yet render — the one
            exception is the vertical feed, which is the same show reframed
            and goes out beside it.
          </p>
        </section>
      </div>
    </div>
  )
}
