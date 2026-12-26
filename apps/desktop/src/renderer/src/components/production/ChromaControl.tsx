import { Wand2 } from 'lucide-react'
import { useMediaEngine } from '../../hooks/useMediaEngine'
import { DEFAULT_CHROMA } from '@glorycast/media-engine'
import { cn } from '../../lib/utils'

/**
 * Chroma key for one source.
 *
 * Three presets rather than one, because "green screen" is not a single
 * colour. Cloth and paint are made to #00B140; LED panels and virtual
 * backgrounds put out pure #00FF00, which is far enough away in Cb/Cr that
 * a key set for one genuinely will not lift the other. Offering both is
 * the difference between the feature working and the operator concluding
 * it is broken.
 *
 * Sample picks the key colour out of the picture itself, from the top-left
 * corner, where a screen almost always is and a subject almost never is.
 * It is the one control that fixes a bad key without the operator having
 * to understand any of the above.
 */

const KEY_PRESETS = [
  { label: 'Cloth',   hex: '#00B140', rgb: { r: 0,    g: 0.694, b: 0.251 } },
  { label: 'LED',     hex: '#00FF00', rgb: { r: 0,    g: 1,     b: 0 } },
  { label: 'Blue',    hex: '#0047BB', rgb: { r: 0,    g: 0.278, b: 0.733 } },
]

const hex = (c: { r: number; g: number; b: number }) =>
  '#' + [c.r, c.g, c.b].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('')

export function ChromaControl({ sourceId }: { sourceId: string }) {
  const source = useMediaEngine(s => s.sources.find(x => x.id === sourceId))
  const setChroma = useMediaEngine(s => s.setSourceChroma)
  if (!source) return null

  const ck = { ...DEFAULT_CHROMA, ...source.chroma }
  const current = hex(ck.color)

  /** Average the top-left corner of the live picture and key on that. */
  function sample() {
    const el = document.querySelector<HTMLVideoElement>(`video[data-source="${sourceId}"]`)
      ?? document.querySelector<HTMLVideoElement>('video')
    if (!el || !el.videoWidth) return
    const c = document.createElement('canvas')
    const w = Math.max(8, Math.round(el.videoWidth * 0.12))
    const h = Math.max(8, Math.round(el.videoHeight * 0.12))
    c.width = w; c.height = h
    const g = c.getContext('2d')
    if (!g) return
    g.drawImage(el, 0, 0, w, h, 0, 0, w, h)
    const d = g.getImageData(0, 0, w, h).data
    let r = 0, gr = 0, b = 0
    for (let i = 0; i < d.length; i += 4) { r += d[i]; gr += d[i + 1]; b += d[i + 2] }
    const n = d.length / 4
    setChroma(sourceId, {
      enabled: true,
      color: { r: r / n / 255, g: gr / n / 255, b: b / n / 255 },
    })
  }

  return (
    <div className="space-y-2">
      <label className="flex items-center gap-2 cursor-pointer">
        <input
          type="checkbox"
          checked={ck.enabled}
          onChange={e => setChroma(sourceId, { enabled: e.target.checked })}
          className="accent-purple-500"
        />
        <span className="text-[11px] font-medium text-white/85">Remove background</span>
      </label>

      {ck.enabled && (
        <>
          <div className="flex items-center gap-1">
            {KEY_PRESETS.map(p => (
              <button
                key={p.hex}
                onClick={() => setChroma(sourceId, { color: p.rgb })}
                title={`${p.label} · ${p.hex}`}
                className={cn(
                  'flex-1 flex items-center justify-center gap-1 px-1 py-1 rounded border transition-colors',
                  current.toLowerCase() === p.hex.toLowerCase()
                    ? 'border-purple-400/70 bg-purple-600/15'
                    : 'border-white/12 hover:border-white/25',
                )}
              >
                <span className="w-2.5 h-2.5 rounded-sm border border-white/20" style={{ background: p.hex }} />
                <span className="text-[9px] text-white/70">{p.label}</span>
              </button>
            ))}
            <button
              onClick={sample}
              title="Take the key colour from the top-left of the picture"
              className="flex items-center gap-1 px-1.5 py-1 rounded border border-white/12 hover:border-white/25 text-[9px] text-white/70 transition-colors"
            >
              <Wand2 size={9} /> Sample
            </button>
          </div>

          <Slider label="Amount" value={ck.similarity} min={0.02} max={0.6}
                  hint="Higher removes more of the screen, and eventually the subject"
                  onChange={v => setChroma(sourceId, { similarity: v })} />
          <Slider label="Edge" value={ck.smoothness} min={0.005} max={0.3}
                  hint="Softens the cut. This is what saves hair"
                  onChange={v => setChroma(sourceId, { smoothness: v })} />
          <Slider label="Spill" value={ck.spill} min={0} max={1}
                  hint="Pulls the screen's colour back out of edges it bounced onto"
                  onChange={v => setChroma(sourceId, { spill: v })} />

          <p className="text-[9px] leading-snug text-white/35">
            Anything the colour of the screen goes, clothing included. If the key
            looks wrong, press Sample while the screen fills the top-left.
          </p>
        </>
      )}
    </div>
  )
}

function Slider({ label, value, min, max, hint, onChange }: {
  label: string; value: number; min: number; max: number; hint: string
  onChange: (v: number) => void
}) {
  return (
    <label className="block" title={hint}>
      <span className="flex items-baseline gap-2">
        <span className="text-[9.5px] text-white/55 w-10 shrink-0">{label}</span>
        <input
          type="range" min={min} max={max} step={(max - min) / 100} value={value}
          onChange={e => onChange(Number(e.target.value))}
          className="flex-1 accent-purple-500"
        />
        <span className="text-[9px] tabular-nums text-white/40 w-7 text-right">
          {Math.round(((value - min) / (max - min)) * 100)}
        </span>
      </span>
    </label>
  )
}
