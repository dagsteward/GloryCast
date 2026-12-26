import { useEffect, useState } from 'react'
import {
  CalendarRange, Play, SkipForward, Square, Plus, Trash2,
  ChevronUp, ChevronDown, RotateCcw,
} from 'lucide-react'
import { useRunStore, clock, type Segment } from '../stores/runStore'
import { useMediaEngine } from '../hooks/useMediaEngine'
import { useAppStore } from '../stores/appStore'
import { cn } from '../lib/utils'

/**
 * Run of show.
 *
 * The one number nobody has during a live event is how far over they are,
 * and it is the number every decision depends on: whether to cut an item,
 * whether to stretch the music, whether the stream ends before the next
 * booking. A switcher cannot tell you — it has no idea what was planned.
 *
 * Taking a segment arms its source to Preview rather than cutting it to
 * air. The schedule says what should happen next; the operator still
 * decides when, because a plan does not know that the speaker is mid
 * sentence.
 */
export function EventsPage() {
  const { segments, current, startedAt, showStartedAt,
          add, update, remove, move, go, next, end, resetRun } = useRunStore()
  const sources    = useMediaEngine(s => s.sources)
  const setPreview = useAppStore(s => s.setPreviewSource)

  // One second is the right resolution for a show clock and the cheapest
  // thing that keeps it honest.
  const [, tick] = useState(0)
  useEffect(() => {
    if (startedAt === null) return
    const t = setInterval(() => tick(n => n + 1), 1000)
    return () => clearInterval(t)
  }, [startedAt])

  const liveSeg   = current !== null ? segments[current] : undefined
  const elapsed   = startedAt ? (Date.now() - startedAt) / 1000 : 0
  const remaining = liveSeg && liveSeg.planned > 0 ? liveSeg.planned - elapsed : null
  const showTime  = showStartedAt ? (Date.now() - showStartedAt) / 1000 : 0

  const planned = segments.reduce((n, s) => n + s.planned, 0)
  // Measure against the plan using what each segment really took where it
  // is known, and the plan where it is not.
  //
  // The live segment counts for at least its planned length, not its
  // elapsed time. Counting elapsed made the show read five minutes UNDER
  // the moment it started — the first segment had run two seconds of its
  // planned five minutes, and the arithmetic treated the other four
  // minutes fifty-eight as time saved. Nothing is saved until a segment
  // ends early, so a segment still running cannot be ahead; it can only
  // be behind, once it passes its plan.
  const projected = segments.reduce((n, s, i) =>
    n + (s.actual ?? (i === current ? Math.max(elapsed, s.planned) : s.planned)), 0)
  const drift = projected - planned

  function take(index: number) {
    go(index)
    const src = segments[index]?.sourceId
    if (src) setPreview(src)
  }

  return (
    <div className="h-full overflow-y-auto bg-app">
      <div className="max-w-4xl mx-auto px-6 py-6 space-y-4">
        <header className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-teal-600/15 border border-teal-500/25 flex items-center justify-center shrink-0">
            <CalendarRange size={17} className="text-teal-300" />
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-lg font-semibold text-white/90">Run of show</h1>
            <p className="text-[11.5px] text-white/45 mt-0.5 max-w-xl leading-snug">
              What happens, in what order, for how long — and how far the show
              has drifted from it.
            </p>
          </div>
        </header>

        {/* The clocks. Big, because they are read at a glance mid-show. */}
        <div className="grid grid-cols-3 gap-3">
          <Stat label="On air" value={liveSeg ? clock(elapsed) : '—'}
                sub={liveSeg?.title ?? 'Nothing taken yet'} />
          <Stat
            label="Left in segment"
            value={remaining === null ? '—' : clock(remaining)}
            sub={remaining === null ? 'Open-ended' : remaining < 0 ? 'Over' : 'Remaining'}
            tone={remaining !== null && remaining < 0 ? 'bad'
                : remaining !== null && remaining < 30 ? 'warn' : undefined}
          />
          <Stat
            label="Show"
            value={showStartedAt ? clock(showTime) : '—'}
            sub={`${clock(planned)} planned · ${drift >= 0 ? '+' : ''}${clock(drift)}`}
            tone={drift > 60 ? 'bad' : drift > 0 ? 'warn' : undefined}
          />
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => current === null ? take(0) : next()}
            disabled={current !== null && current >= segments.length - 1}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-30 disabled:hover:bg-emerald-600 text-[11px] font-semibold text-white transition-colors"
          >
            {current === null ? <><Play size={12} /> Start show</> : <><SkipForward size={12} /> Next segment</>}
          </button>
          {current !== null && (
            <button onClick={end}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white/[0.06] hover:bg-white/[0.1] text-[11px] text-white/70 transition-colors">
              <Square size={11} /> End
            </button>
          )}
          <span className="flex-1" />
          <button onClick={resetRun} title="Clear recorded times and start the plan again"
            className="flex items-center gap-1.5 px-2 py-1.5 rounded-md hover:bg-white/[0.06] text-[10.5px] text-white/45 transition-colors">
            <RotateCcw size={11} /> Reset times
          </button>
        </div>

        <div className="space-y-1.5">
          {segments.map((seg, i) => (
            <Row
              key={seg.id} seg={seg} index={i}
              live={i === current}
              done={seg.actual !== null}
              sources={sources}
              onTake={() => take(i)}
              onUpdate={p => update(seg.id, p)}
              onRemove={() => remove(seg.id)}
              onMove={by => move(seg.id, by)}
              canUp={i > 0} canDown={i < segments.length - 1}
            />
          ))}
        </div>

        <button onClick={() => add()}
          className="w-full flex items-center justify-center gap-1.5 py-2 rounded-md border border-dashed border-white/12 hover:border-white/25 hover:bg-white/[0.03] text-[11px] text-white/45 transition-colors">
          <Plus size={12} /> Add segment
        </button>

        <p className="text-[9.5px] text-white/30 leading-snug">
          Taking a segment arms its source to Preview; the switcher's Take still
          decides when it reaches air. Running two venues at once, each with its
          own programme, needs a second compositor and is not built.
        </p>
      </div>
    </div>
  )
}

function Stat({ label, value, sub, tone }: {
  label: string; value: string; sub: string; tone?: 'warn' | 'bad'
}) {
  return (
    <div className={cn('card-premium px-3 py-2',
      tone === 'bad' ? 'border-red-500/40' : tone === 'warn' ? 'border-amber-500/35' : '')}>
      <p className="text-[9px] font-bold uppercase tracking-wider text-white/35">{label}</p>
      <p className={cn('text-xl font-semibold tabular-nums mt-0.5',
        tone === 'bad' ? 'text-red-400' : tone === 'warn' ? 'text-amber-300' : 'text-white/90')}>
        {value}
      </p>
      <p className="text-[9.5px] text-white/35 truncate">{sub}</p>
    </div>
  )
}

function Row({ seg, index, live, done, sources, onTake, onUpdate, onRemove, onMove, canUp, canDown }: {
  seg: Segment; index: number; live: boolean; done: boolean
  sources: { id: string; label: string; hasVideo?: boolean }[]
  onTake: () => void
  onUpdate: (p: Partial<Segment>) => void
  onRemove: () => void
  onMove: (by: number) => void
  canUp: boolean; canDown: boolean
}) {
  const over = done && seg.actual !== null && seg.planned > 0 && seg.actual > seg.planned
  return (
    <div className={cn(
      'card-premium px-2.5 py-2 flex items-center gap-2 group',
      live ? 'border-red-500/50 bg-red-600/[0.06]' : done ? 'opacity-70' : '',
    )}>
      <span className={cn('w-5 text-[10px] font-bold tabular-nums text-center shrink-0',
        live ? 'text-red-400' : 'text-white/25')}>
        {live ? '●' : index + 1}
      </span>

      <input
        value={seg.title}
        onChange={e => onUpdate({ title: e.target.value })}
        className="flex-1 min-w-0 bg-transparent text-[11.5px] text-white/85 outline-none focus:bg-white/[0.04] rounded px-1 py-0.5"
      />

      <select
        value={seg.sourceId ?? ''}
        onChange={e => onUpdate({ sourceId: e.target.value || null })}
        title="Source armed to Preview when this segment is taken"
        className="bg-white/[0.04] border border-white/[0.09] rounded px-1 py-0.5 text-[10px] text-white/65 outline-none max-w-[7.5rem]"
      >
        <option value="">No source</option>
        {sources.filter(s => s.hasVideo).map(s => (
          <option key={s.id} value={s.id}>{s.label}</option>
        ))}
      </select>

      <label className="flex items-center gap-1 shrink-0" title="Planned minutes — 0 is open-ended">
        <input
          type="number" min={0} max={600}
          value={Math.round(seg.planned / 60)}
          onChange={e => onUpdate({ planned: Math.max(0, Number(e.target.value)) * 60 })}
          className="w-10 bg-white/[0.04] border border-white/[0.09] rounded px-1 py-0.5 text-[10px] tabular-nums text-white/70 outline-none"
        />
        <span className="text-[9px] text-white/30">min</span>
      </label>

      {/* What it actually took, kept beside what was planned rather than
          replacing it: the gap is the useful part. */}
      <span className={cn('w-12 text-[9.5px] tabular-nums text-right shrink-0',
        over ? 'text-amber-300' : 'text-white/30')}>
        {seg.actual !== null ? clock(seg.actual) : ''}
      </span>

      <span className="flex items-center gap-0.5 shrink-0">
        <button onClick={onTake} title="Take this segment"
          className="w-6 h-6 rounded flex items-center justify-center text-white/35 hover:text-emerald-300 hover:bg-white/[0.06] transition-colors">
          <Play size={11} />
        </button>
        <button onClick={() => onMove(-1)} disabled={!canUp} title="Move up"
          className="w-5 h-6 rounded flex items-center justify-center text-white/25 hover:text-white/70 disabled:opacity-20 opacity-0 group-hover:opacity-100 transition-opacity">
          <ChevronUp size={11} />
        </button>
        <button onClick={() => onMove(1)} disabled={!canDown} title="Move down"
          className="w-5 h-6 rounded flex items-center justify-center text-white/25 hover:text-white/70 disabled:opacity-20 opacity-0 group-hover:opacity-100 transition-opacity">
          <ChevronDown size={11} />
        </button>
        <button onClick={onRemove} title="Remove segment"
          className="w-5 h-6 rounded flex items-center justify-center text-white/25 hover:text-red-400 opacity-0 group-hover:opacity-100 transition-opacity">
          <Trash2 size={11} />
        </button>
      </span>
    </div>
  )
}
