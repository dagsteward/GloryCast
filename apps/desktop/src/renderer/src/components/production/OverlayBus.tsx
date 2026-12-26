import { useState } from 'react'
import { Layers, X, MoreVertical } from 'lucide-react'
import { useOverlayStore, type OverlayLayout } from '../../stores/overlayStore'
import { useMediaEngine } from '../../hooks/useMediaEngine'
import { cn } from '../../lib/utils'

/**
 * The overlay bus, as four numbered buttons.
 *
 * Numbered rather than named because the number is the answer to the only
 * question that matters mid-show: which one covers which. 1 is laid down
 * first and sits furthest back, 4 ends up on top.
 *
 * Clicking punches a channel on or off. Assigning a source does not put it
 * on air — same separation as preview and programme, and for the same
 * reason: choosing is not the same as showing.
 */

const LAYOUTS: { id: OverlayLayout; label: string }[] = [
  { id: 'full',  label: 'Full frame' },
  { id: 'tl',    label: 'Top left' },
  { id: 'tr',    label: 'Top right' },
  { id: 'bl',    label: 'Bottom left' },
  { id: 'br',    label: 'Bottom right' },
  { id: 'left',  label: 'Left half' },
  { id: 'right', label: 'Right half' },
  { id: 'lower', label: 'Lower band' },
]

export function OverlayBus() {
  const [editing, setEditing] = useState<number | null>(null)

  const channels   = useOverlayStore(s => s.channels)
  const assign     = useOverlayStore(s => s.assign)
  const toggle     = useOverlayStore(s => s.toggle)
  const setLayout  = useOverlayStore(s => s.setLayout)
  const setSize    = useOverlayStore(s => s.setSize)
  const clear      = useOverlayStore(s => s.clear)
  const allOff     = useOverlayStore(s => s.allOff)

  const sources = useMediaEngine(s => s.sources.filter(x => x.hasVideo))
  const anyLive = channels.some(c => c.visible)

  const nameOf = (id: string | null) =>
    id ? (sources.find(s => s.id === id)?.label ?? 'Missing source') : null

  return (
    <div className="flex items-center gap-2 px-3 py-2 relative">
      <div className="flex flex-col items-center shrink-0 w-10">
        <Layers size={11} className="text-white/40" />
        <span className="text-[8px] font-bold tracking-wider text-white/40 mt-0.5">OVERLAY</span>
      </div>

      <div className="flex items-center gap-1.5 flex-1 min-w-0">
        {channels.map((c, i) => {
          const name = nameOf(c.sourceId)
          return (
            <div key={i} className="relative flex-1 min-w-0">
              <button
                onClick={() => (c.sourceId ? toggle(i) : setEditing(editing === i ? null : i))}
                onContextMenu={e => { e.preventDefault(); setEditing(editing === i ? null : i) }}
                title={c.sourceId
                  ? `${name} · ${LAYOUTS.find(l => l.id === c.layout)?.label} — click to ${c.visible ? 'take off air' : 'put on air'}`
                  : 'Empty — click to assign a source'}
                className={cn(
                  'w-full h-9 pl-2 pr-6 rounded-md border text-left transition-colors overflow-hidden',
                  c.visible
                    ? 'bg-red-600/85 border-red-400/60 text-white'
                    : c.sourceId
                      ? 'bg-white/[0.06] border-white/12 text-white/80 hover:bg-white/[0.11]'
                      : 'bg-transparent border-dashed border-white/12 text-white/35 hover:border-white/25',
                )}
              >
                <span className="flex items-center gap-1.5">
                  <span className={cn('text-[11px] font-bold tabular-nums',
                    c.visible ? 'text-white' : 'text-white/55')}>{i + 1}</span>
                  <span className="text-[9.5px] truncate">{name ?? 'Empty'}</span>
                </span>
                {c.sourceId && (
                  <span className={cn('block text-[8px] uppercase tracking-wide truncate',
                    c.visible ? 'text-white/75' : 'text-white/35')}>
                    {c.visible ? 'ON AIR' : LAYOUTS.find(l => l.id === c.layout)?.label}
                  </span>
                )}
              </button>

              {/* Always visible, not only on hover. Position, size and source
                  lived on right-click, which nobody finds: every channel read
                  as a fixed picture-in-picture because the corner inset is the
                  default and there was nothing on screen suggesting otherwise. */}
              <button
                onClick={e => { e.stopPropagation(); setEditing(editing === i ? null : i) }}
                title={`Overlay ${i + 1} settings — source, position, size`}
                className={cn(
                  'absolute top-0 right-0 h-9 w-5 flex items-center justify-center rounded-r-md transition-colors',
                  c.visible
                    ? 'text-white/70 hover:text-white hover:bg-black/20'
                    : 'text-white/30 hover:text-white/80 hover:bg-white/[0.08]',
                )}
              >
                <MoreVertical size={11} />
              </button>

              {editing === i && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setEditing(null)} />
                  <div className="absolute left-0 bottom-11 z-40 w-56 rounded-lg bg-chrome border border-white/10 shadow-2xl p-2">
                    <p className="px-1 pb-1 text-[9px] font-bold uppercase tracking-wider text-white/40">
                      Overlay {i + 1} source
                    </p>
                    <div className="max-h-36 overflow-y-auto space-y-0.5">
                      {sources.length === 0 ? (
                        <p className="px-1.5 py-2 text-[10px] text-white/40 leading-relaxed">
                          No sources with a picture yet. Add one from Add Source.
                        </p>
                      ) : sources.map(s => (
                        <button
                          key={s.id}
                          onClick={() => { assign(i, s.id); setEditing(null) }}
                          className={cn(
                            'w-full text-left px-2 py-1 rounded text-[10.5px] truncate transition-colors',
                            s.id === c.sourceId
                              ? 'bg-purple-600/25 text-purple-200'
                              : 'text-white/75 hover:bg-white/[0.07]',
                          )}
                        >{s.label}</button>
                      ))}
                    </div>

                    <p className="px-1 pt-2 pb-1 text-[9px] font-bold uppercase tracking-wider text-white/40">
                      Position
                    </p>
                    <div className="grid grid-cols-2 gap-0.5">
                      {LAYOUTS.map(l => (
                        <button
                          key={l.id}
                          onClick={() => setLayout(i, l.id)}
                          className={cn(
                            'px-1.5 py-1 rounded text-[9.5px] text-left transition-colors',
                            l.id === c.layout
                              ? 'bg-purple-600/25 text-purple-200'
                              : 'text-white/65 hover:bg-white/[0.07]',
                          )}
                        >{l.label}</button>
                      ))}
                    </div>

                    {['tl','tr','bl','br'].includes(c.layout) && (
                      <div className="pt-2">
                        <label className="flex items-center gap-2 px-1">
                          <span className="text-[9.5px] text-white/50 shrink-0">Size</span>
                          <input
                            type="range" min={0.1} max={0.6} step={0.01} value={c.size}
                            onChange={e => setSize(i, Number(e.target.value))}
                            className="flex-1 accent-purple-500"
                          />
                          <span className="text-[9px] tabular-nums text-white/45 w-7 text-right">
                            {Math.round(c.size * 100)}%
                          </span>
                        </label>
                      </div>
                    )}

                    {c.sourceId && (
                      <button
                        onClick={() => { clear(i); setEditing(null) }}
                        className="mt-2 w-full flex items-center justify-center gap-1 px-2 py-1 rounded text-[10px] text-white/55 hover:bg-white/[0.07] hover:text-white/80 transition-colors"
                      >
                        <X size={9} /> Clear overlay {i + 1}
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          )
        })}
      </div>

      <button
        onClick={allOff}
        disabled={!anyLive}
        title="Take every overlay off air"
        className={cn(
          'shrink-0 px-2 py-1.5 rounded-md text-[10px] font-semibold tracking-wide transition-colors',
          anyLive
            ? 'bg-white/[0.08] text-white/85 hover:bg-white/[0.15]'
            : 'text-white/25 cursor-not-allowed',
        )}
      >ALL OFF</button>
    </div>
  )
}
