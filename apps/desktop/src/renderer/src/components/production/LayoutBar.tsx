/**
 * Choosing what programme looks like when more than one source is on it.
 *
 * The shape is picked from a row of little diagrams - the diagram is the
 * layout drawn at thumbnail size, so what you click is what you get, with no
 * names to learn. Sources go into boxes by dragging them from the rack, the
 * same gesture that puts one on a monitor, or by clicking a box and choosing.
 */
import { useState } from 'react'
import { LayoutGrid, X } from 'lucide-react'
import { useLayoutStore, LAYOUTS, layoutDef, type LayoutId } from '../../stores/layoutStore'
import { useMediaEngine } from '../../hooks/useMediaEngine'
import { isSourceDrag, readSourceDrag } from '../../lib/dragSource'
import { cn } from '../../lib/utils'

/** The layout drawn small, so the row reads as pictures rather than words. */
function Diagram({ id, active }: { id: LayoutId; active: boolean }): JSX.Element {
  const def = layoutDef(id)
  return (
    <div className={cn('relative h-9 w-16 shrink-0 overflow-hidden rounded border',
                       active ? 'border-[rgb(var(--accent))] bg-black/50' : 'border-white/15 bg-black/30')}>
      {def.slots.map((s, i) => (
        <div key={i} className={cn('absolute rounded-[1px]',
                                   active ? 'bg-[rgb(var(--accent))]/70' : 'bg-white/30')}
             style={{ left: `${s.x * 100}%`, top: `${s.y * 100}%`,
                      width: `${s.width * 100}%`, height: `${s.height * 100}%` }} />
      ))}
    </div>
  )
}

export default function LayoutBar(): JSX.Element {
  const layout = useLayoutStore(s => s.layout)
  const slots = useLayoutStore(s => s.slots)
  const setLayout = useLayoutStore(s => s.setLayout)
  const assign = useLayoutStore(s => s.assign)
  const clearAll = useLayoutStore(s => s.clearAll)
  const sources = useMediaEngine(s => s.sources)
  const [over, setOver] = useState<number | null>(null)
  const [pick, setPick] = useState<number | null>(null)

  const def = layoutDef(layout)
  const live = layout !== 'solo'
  const filled = slots.filter(Boolean).length

  return (
    <div className="card-premium px-3 py-2.5">
      <div className="flex items-center gap-3">
        <div className="flex shrink-0 items-center gap-1.5 text-white/60">
          <LayoutGrid size={13} />
          <span className="text-[10px] font-bold uppercase tracking-wider">Layout</span>
        </div>

        <div className="flex flex-1 items-center gap-1.5 overflow-x-auto pb-0.5">
          {LAYOUTS.map(l => (
            <button key={l.id} onClick={() => setLayout(l.id)} title={`${l.label} — ${l.note}`}
                    className="group flex shrink-0 flex-col items-center gap-1">
              <Diagram id={l.id} active={layout === l.id} />
              <span className={cn('text-[8.5px] font-medium whitespace-nowrap',
                                  layout === l.id ? 'text-white/85' : 'text-white/40')}>
                {l.label}
              </span>
            </button>
          ))}
        </div>

        {live && (
          <button onClick={clearAll} title="Empty every box, keeping the shape"
                  className="shrink-0 rounded px-2 py-1 text-[10px] font-semibold uppercase tracking-wide
                             text-white/50 hover:bg-white/10 hover:text-white/80">
            Clear
          </button>
        )}
      </div>

      {live && (
        <div className="mt-2.5 border-t border-white/10 pt-2.5">
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-[10px] text-white/45">
              {filled} of {def.slots.length} filled
            </span>
            <div className="flex flex-1 flex-wrap gap-1.5">
              {def.slots.map((_, i) => {
                const sid = slots[i] ?? null
                const src = sources.find(x => x.id === sid)
                return (
                  <div key={i}
                       onDragOver={e => { if (isSourceDrag(e)) { e.preventDefault(); setOver(i) } }}
                       onDragLeave={() => setOver(o => (o === i ? null : o))}
                       onDrop={e => {
                         e.preventDefault(); setOver(null)
                         const id = readSourceDrag(e)
                         if (id) assign(i, id)
                       }}
                       onClick={() => setPick(p => (p === i ? null : i))}
                       title={src ? `Box ${i + 1}: ${src.label} — click to change` : `Box ${i + 1} is empty — drag a source here, or click`}
                       className={cn('flex h-7 min-w-[96px] cursor-pointer items-center gap-1.5 rounded border px-2 transition-colors',
                                     over === i ? 'border-[rgb(var(--accent))] bg-[rgb(var(--accent))]/15'
                                     : src ? 'border-white/20 bg-white/[0.06]'
                                           : 'border-dashed border-white/15 bg-black/20')}>
                    <span className="text-[9px] font-bold text-white/35">{i + 1}</span>
                    <span className={cn('flex-1 truncate text-[10px]',
                                        src ? 'text-white/80' : 'text-white/30')}>
                      {src?.label ?? 'Empty'}
                    </span>
                    {src && (
                      <button onClick={e => { e.stopPropagation(); assign(i, null) }} title="Empty this box"
                              className="text-white/35 hover:text-white/80">
                        <X size={10} />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          </div>

          {pick !== null && (
            <div className="mt-2 flex flex-wrap gap-1.5 rounded border border-white/10 bg-black/30 p-2">
              <span className="w-full text-[9.5px] text-white/40">
                Box {pick + 1} — choose a source
              </span>
              {sources.length === 0 && (
                <span className="text-[10px] text-white/35">No sources yet.</span>
              )}
              {sources.map(x => (
                <button key={x.id}
                        onClick={() => { assign(pick, x.id); setPick(null) }}
                        className="rounded border border-white/15 bg-white/[0.05] px-2 py-1
                                   text-[10px] text-white/75 hover:border-white/30 hover:bg-white/10">
                  {x.label}
                </button>
              ))}
            </div>
          )}

          <p className="mt-2 text-[9.5px] text-white/35">
            {def.note}. Programme shows the layout; preview keeps the single shot you are lining up,
            so TAKE still cuts from one to the other. A source that is keyed stays keyed in its box.
          </p>
        </div>
      )}
    </div>
  )
}
