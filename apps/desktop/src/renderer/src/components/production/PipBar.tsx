import { PictureInPicture2, X } from 'lucide-react'
import { useMediaEngine } from '../../hooks/useMediaEngine'
import { usePipStore, type PipCorner } from '../../stores/pipStore'
import { cn } from '../../lib/utils'

/**
 * Picture in picture.
 *
 * Unlike the safe-area guides this IS composited, so it reaches the stream
 * — which is the point. It shows on preview as well as programme, because
 * an inset that first appears when you take the shot is an inset nobody
 * had a chance to check.
 */

const CORNERS: { id: PipCorner; label: string }[] = [
  { id: 'tl', label: '◰' }, { id: 'tr', label: '◳' },
  { id: 'bl', label: '◱' }, { id: 'br', label: '◲' },
]

export function PipBar() {
  const { sourceId, corner, size, radius, setSource, setCorner, setSize, setRadius, clear } = usePipStore()
  const sources = useMediaEngine(s => s.sources)
  const programId = useMediaEngine(s => s.programId)

  // A source cannot be inset over itself; offering it invites a take that
  // silently drops the inset.
  const choices = sources.filter(s => s.hasVideo !== false && s.id !== programId)
  const on = Boolean(sourceId)

  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      <span className="flex items-center gap-1 text-[10px] font-bold text-white/45 shrink-0">
        <PictureInPicture2 size={11} />
        PIP
      </span>

      <select
        value={sourceId ?? ''}
        onChange={e => setSource(e.target.value || null)}
        className="h-[26px] rounded bg-well border border-white/10 text-[10.5px] text-white/80 px-1.5 max-w-[150px] outline-none focus:border-[rgb(var(--accent))]"
      >
        <option value="">Off</option>
        {choices.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
      </select>

      {on && (
        <>
          <span className="flex items-center gap-0.5">
            {CORNERS.map(c => (
              <button
                key={c.id}
                onClick={() => setCorner(c.id)}
                title={`Inset in the ${{ tl: 'top left', tr: 'top right', bl: 'bottom left', br: 'bottom right' }[c.id]}`}
                className={cn('w-[22px] h-[22px] rounded text-[11px] leading-none transition-colors',
                  corner === c.id
                    ? 'bg-[rgb(var(--accent))] text-white'
                    : 'bg-white/5 text-white/45 hover:bg-white/15')}
              >{c.label}</button>
            ))}
          </span>

          <label className="flex items-center gap-1" title="Inset size, as a share of the frame">
            <span className="text-[9px] text-white/35">SIZE</span>
            <input
              type="range" min={0.15} max={0.5} step={0.01} value={size}
              onChange={e => setSize(+e.target.value)}
              className="w-[70px] h-1 accent-[rgb(var(--accent))]"
            />
            <span className="text-[9.5px] font-mono tabular-nums text-white/45 w-7">
              {Math.round(size * 100)}%
            </span>
          </label>

          <label className="flex items-center gap-1" title="Rounded corners on the inset">
            <span className="text-[9px] text-white/35">RADIUS</span>
            <input
              type="range" min={0} max={0.5} step={0.01} value={radius}
              onChange={e => setRadius(+e.target.value)}
              className="w-[56px] h-1 accent-[rgb(var(--accent))]"
            />
          </label>

          <button
            onClick={clear}
            title="Remove the inset"
            className="p-1 rounded bg-white/5 text-white/45 hover:bg-red-500/25 hover:text-red-300 transition-colors"
          ><X size={11} /></button>
        </>
      )}

      {!on && choices.length === 0 && (
        <span className="text-[9.5px] text-white/25">Add a second source to inset one over programme.</span>
      )}
    </div>
  )
}
