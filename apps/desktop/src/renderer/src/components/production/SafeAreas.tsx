import { create } from 'zustand'

/**
 * Safe areas and framing grids over a monitor.
 *
 * Deliberately a DOM overlay and NOT a compositor layer. Everything a
 * compositor layer draws goes out on the stream; a guide that reached the
 * audience would be the worst possible bug for a feature whose whole job is
 * to stop you putting something wrong on air.
 *
 * The percentages are the broadcast convention: action safe at 93% and
 * title safe at 90% of the frame (EBU R 95), which is what a TV set or a
 * platform's own chrome can clip.
 */

export type GuideMode = 'off' | 'safe' | 'thirds' | 'both'

interface GuideState {
  mode: GuideMode
  setMode: (m: GuideMode) => void
}

const KEY = 'gc-guides'

export const useGuideStore = create<GuideState>(set => ({
  mode: ((): GuideMode => {
    const v = localStorage.getItem(KEY)
    return v === 'safe' || v === 'thirds' || v === 'both' ? v : 'off'
  })(),
  setMode: (mode) => {
    set({ mode })
    try { localStorage.setItem(KEY, mode) } catch { /* quota must not stop a show */ }
  },
}))

export function SafeAreas({ mode }: { mode: GuideMode }) {
  if (mode === 'off') return null
  const safe = mode === 'safe' || mode === 'both'
  const thirds = mode === 'thirds' || mode === 'both'

  return (
    // pointer-events-none throughout: a guide must never swallow a click on
    // the monitor underneath it.
    <div className="absolute inset-0 pointer-events-none z-10">
      {thirds && (
        <>
          {[33.333, 66.667].map(p => (
            <div key={`v${p}`} className="absolute top-0 bottom-0 w-px bg-white/25"
                 style={{ left: `${p}%` }} />
          ))}
          {[33.333, 66.667].map(p => (
            <div key={`h${p}`} className="absolute left-0 right-0 h-px bg-white/25"
                 style={{ top: `${p}%` }} />
          ))}
        </>
      )}

      {safe && (
        <>
          {/* Action safe — 93%. */}
          <div className="absolute border border-white/40" style={inset(3.5)} />
          {/* Title safe — 90%. Dashed so the two are told apart at a glance
              on a small monitor, where two thin solid lines merge. */}
          <div className="absolute border border-dashed border-amber-300/70" style={inset(5)} />
          <span className="absolute text-[8px] font-bold tracking-wider text-amber-300/70"
                style={{ left: '5.6%', top: '5.6%' }}>TITLE</span>
        </>
      )}
    </div>
  )
}

function inset(pct: number) {
  return { left: `${pct}%`, right: `${pct}%`, top: `${pct}%`, bottom: `${pct}%` }
}

/** Cycles the guides. One control rather than four checkboxes. */
export function GuideToggle() {
  const { mode, setMode } = useGuideStore()
  const next: Record<GuideMode, GuideMode> = {
    off: 'safe', safe: 'thirds', thirds: 'both', both: 'off',
  }
  const label: Record<GuideMode, string> = {
    off: 'GUIDES', safe: 'SAFE', thirds: 'THIRDS', both: 'SAFE+THIRDS',
  }
  return (
    <button
      onClick={() => setMode(next[mode])}
      title="Safe areas and framing grid — shown on the monitors only, never on air"
      className={
        'px-2 py-0.5 rounded text-[9.5px] font-bold transition-colors ' +
        (mode === 'off'
          ? 'bg-white/5 text-white/40 hover:bg-white/10'
          : 'bg-amber-400/15 text-amber-300 hover:bg-amber-400/25')
      }
    >
      {label[mode]}
    </button>
  )
}
