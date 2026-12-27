import { useEffect, useRef, useState } from 'react'
import { Wand2, Sparkles, ImageIcon, Ban, Droplets, Clapperboard } from 'lucide-react'
import { removalAvailable } from '../../lib/backgroundRemover'
import { NO_BACKGROUND } from '../../lib/virtualBackground'
import { BACKDROPS, drawBackdrop, type BackdropId } from '../../lib/studioBackdrops'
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

/**
 * A backdrop tile that draws the actual backdrop.
 *
 * A coloured square would tell an operator nothing: these are gradients and
 * lit shapes, and the only honest preview is the thing itself. Drawn small,
 * from the same function that paints it full size, so what is chosen is
 * what appears.
 */
function BackdropTile({ id, label, hint, active, onClick }: {
  id: BackdropId; label: string; hint: string; active: boolean; onClick: () => void
}) {
  const ref = useRef<HTMLCanvasElement | null>(null)
  useEffect(() => {
    const cv = ref.current
    if (!cv) return
    // Device pixels, or the gradients band on a scaled display.
    const dpr = window.devicePixelRatio || 1
    cv.width = Math.round(cv.clientWidth * dpr)
    cv.height = Math.round(cv.clientHeight * dpr)
    const ctx = cv.getContext('2d')
    if (ctx) drawBackdrop(ctx, id, cv.width, cv.height)
  }, [id])

  return (
    <button
      onClick={onClick}
      title={hint}
      className={cn(
        'relative rounded-md overflow-hidden border transition-all',
        active ? 'border-purple-400/70 ring-1 ring-purple-400/40' : 'border-white/[0.08] hover:border-white/20',
      )}
    >
      <canvas ref={ref} className="block w-full h-10" />
      <span className="absolute inset-x-0 bottom-0 px-1 py-0.5 text-[8px] font-medium text-white/85 bg-black/55 text-center">
        {label}
      </span>
    </button>
  )
}

export function ChromaControl({ sourceId }: { sourceId: string }) {
  const source = useMediaEngine(s => s.sources.find(x => x.id === sourceId))
  const setChroma = useMediaEngine(s => s.setSourceChroma)
  const setRemoval = useMediaEngine(s => s.setSourceRemoval)
  const setBackground = useMediaEngine(s => s.setSourceBackground)
  const fileRef = useRef<HTMLInputElement>(null)
  const [canRemove, setCanRemove] = useState<boolean | null>(null)
  useEffect(() => { void removalAvailable().then(setCanRemove) }, [])
  if (!source) return null

  const ck = { ...DEFAULT_CHROMA, ...source.chroma }
  const current = hex(ck.color)
  const bg = source.background ?? NO_BACKGROUND
  const removing = Boolean(source.removeBackground)
  const anyKey = ck.enabled || removing

  /**
   * Set a background, turning a key on first when none is.
   *
   * A background with nothing cut out draws behind a full, opaque frame — so
   * it is invisible, and the operator fairly concludes the feature is broken.
   * Auto is preferred because it needs no green screen; where the model is
   * unavailable the chroma key goes on instead, which at least does something
   * visible that can then be adjusted.
   */
  function chooseBackground(next: Parameters<typeof setBackground>[1]): void {
    if (!anyKey) {
      if (canRemove === false) {
        // Turning the key on at its default colour keys on green, and in a
        // room with no green screen that removes nothing — so the backdrop
        // went behind a picture with no hole in it and the click looked
        // ignored. Sampling the shot keys on whatever is actually behind the
        // subject, which is wrong often enough to need adjusting but is
        // always visibly something.
        sample()
      } else {
        setRemoval(sourceId, true)
      }
    }
    setBackground(sourceId, next)
  }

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
      {/* Two ways to the same place, named by what the room looks like
          rather than by the technique, because that is what the operator
          knows: there is a screen behind them, or there is not. */}
      <div className="grid grid-cols-3 gap-1">
        <MethodButton
          label="Off" icon={Ban} active={!anyKey}
          onClick={() => { setChroma(sourceId, { enabled: false }); setRemoval(sourceId, false) }}
        />
        <MethodButton
          label="Screen" icon={Wand2} active={ck.enabled}
          title="Chroma key — a green or blue screen behind the subject"
          onClick={() => { setRemoval(sourceId, false); setChroma(sourceId, { enabled: true }) }}
        />
        <MethodButton
          label="Auto" icon={Sparkles} active={removing} disabled={canRemove === false}
          title={canRemove === false
            ? 'The segmentation model could not be loaded'
            : 'No screen needed — a model decides what is the subject'}
          onClick={() => { setChroma(sourceId, { enabled: false }); setRemoval(sourceId, true) }}
        />
      </div>

      {removing && (
        <p className="text-[9px] leading-snug text-white/35">
          No screen needed. Edges are softer than a keyed screen and it costs
          some GPU, so prefer Screen when you have one.
        </p>
      )}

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

      {/* Always shown, even with no key on yet.
          This section used to be hidden behind `anyKey`, which was logical —
          with nothing cut out there is no "behind" — but it meant studio
          backdrops were invisible until you had already found and switched on
          a key you had no reason to want yet. Nobody found them. Now picking
          a background turns the key on for you (see `chooseBackground`), so
          "put me on a studio set" is one click from the source tile. */}
      {(
        <div className="pt-2 border-t border-white/[0.07] space-y-1.5">
          <p className="text-[9px] font-bold uppercase tracking-wider text-white/40">
            Behind the subject
          </p>
          {!anyKey && (
            <p className="text-[9px] leading-snug text-white/45">
              Picking one switches the subject out of the real room for you.
            </p>
          )}
          <div className="grid grid-cols-5 gap-1">
            <BgButton label="None"  icon={Ban}      active={bg.kind === 'none'}
              onClick={() => setBackground(sourceId, NO_BACKGROUND)} />
            <BgButton label="Blur"  icon={Droplets} active={bg.kind === 'blur'}
              title="A blurred copy of the real room"
              onClick={() => chooseBackground({ kind: 'blur' })} />
            <BgButton label="Colour" icon={Wand2}   active={bg.kind === 'colour'}
              onClick={() => chooseBackground({ kind: 'colour', colour: bg.colour ?? '#101014' })} />
            <BgButton label="Image" icon={ImageIcon} active={bg.kind === 'image'}
              onClick={() => fileRef.current?.click()} />
            <BgButton label="Studio" icon={Clapperboard} active={bg.kind === 'studio'}
              title="A drawn studio set, sharp at any output size"
              onClick={() => chooseBackground({ kind: 'studio', preset: bg.preset ?? 'cyclorama' })} />
          </div>

          {bg.kind === 'studio' && (
            <div className="grid grid-cols-3 gap-1 pt-0.5">
              {BACKDROPS.map(b => (
                <BackdropTile
                  key={b.id}
                  id={b.id}
                  label={b.label}
                  hint={b.hint}
                  active={(bg.preset ?? 'cyclorama') === b.id}
                  onClick={() => setBackground(sourceId, { kind: 'studio', preset: b.id })}
                />
              ))}
            </div>
          )}

          {bg.kind === 'colour' && (
            <input
              type="color" value={bg.colour ?? '#101014'}
              onChange={e => setBackground(sourceId, { kind: 'colour', colour: e.target.value })}
              className="w-full h-6 bg-transparent cursor-pointer"
            />
          )}

          <input
            ref={fileRef} type="file" accept="image/*" className="hidden"
            onChange={e => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (!f) return
              // Held as a data URL rather than a path, so the background
              // survives a reload and a packaged build where the file may
              // sit outside anything the renderer is allowed to read.
              const reader = new FileReader()
              reader.onload = () => chooseBackground({ kind: 'image', dataUrl: String(reader.result) })
              reader.readAsDataURL(f)
            }}
          />

          {bg.kind === 'image' && bg.dataUrl && (
            <img src={bg.dataUrl} alt="" className="w-full h-12 object-cover rounded border border-white/10" />
          )}
        </div>
      )}
    </div>
  )
}

function MethodButton({ label, icon: Icon, active, onClick, title, disabled }: {
  label: string; icon: typeof Wand2; active: boolean; onClick: () => void
  title?: string; disabled?: boolean
}) {
  return (
    <button
      onClick={onClick} disabled={disabled} title={title}
      className={cn(
        'flex flex-col items-center gap-0.5 py-1.5 rounded border transition-colors',
        disabled ? 'border-white/[0.06] text-white/20 cursor-not-allowed'
          : active ? 'border-purple-400/70 bg-purple-600/20 text-white/90'
          : 'border-white/12 text-white/55 hover:border-white/25 hover:text-white/80',
      )}
    >
      <Icon size={11} />
      <span className="text-[9px] font-medium">{label}</span>
    </button>
  )
}

function BgButton({ label, icon: Icon, active, onClick, title }: {
  label: string; icon: typeof Wand2; active: boolean; onClick: () => void; title?: string
}) {
  return (
    <button
      onClick={onClick} title={title}
      className={cn(
        'flex flex-col items-center gap-0.5 py-1 rounded border transition-colors',
        active ? 'border-purple-400/70 bg-purple-600/15 text-white/90'
               : 'border-white/10 text-white/50 hover:border-white/25 hover:text-white/80',
      )}
    >
      <Icon size={10} />
      <span className="text-[8.5px]">{label}</span>
    </button>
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
