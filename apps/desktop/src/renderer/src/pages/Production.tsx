import { createPortal } from 'react-dom'
import { useState, useEffect, useRef, useCallback } from 'react'
import { gradeStream } from '../lib/streamHealth'
import { PRIMARY_OUTPUT } from '@glorycast/media-engine'
import { VerticalMonitor, ClipButton, VerticalToggle } from '../components/production/VerticalMonitor'
import { monitorFrame } from '../lib/monitorFrame'
import { SafeAreas, GuideToggle, useGuideStore } from '../components/production/SafeAreas'
import { ReplayBar } from '../components/production/Replay'
import { PipBar } from '../components/production/PipBar'
import { useVerticalStore, VERTICAL_FEED } from '../stores/verticalStore'
import {
  Cpu, Wifi, Globe,
  Video, Film, BookOpen, Sparkles, Image as ImageIcon,
  Play, Radio, MonitorSmartphone, Plus,
  LayoutGrid, List, Eye, ThumbsUp, Clock, Mic, Brain, 
  RotateCw, Pause, Circle, Link2, ChevronLeft,
  Camera, Monitor, Palette, Timer as TimerIcon, X, Trash2, Maximize2, Wand2, PhoneCall, Lock, Presentation, AlertTriangle, ChevronRight, ZoomIn,
} from 'lucide-react'
import {
  useCompositor, useProgramCanvas, usePreviewCanvas,
  type CompositorController,
} from '../hooks/useCompositor'
import { useMediaEngine, getStream, type SourceType, type NetworkProtocol, type SourceFit, NO_TRANSFORM} from '../hooks/useMediaEngine'
import { getAudioMixer } from '../hooks/useAudioMixer'
import { syncMixerChannels } from '../lib/mixerSync'
import { useServiceStore } from '../stores/serviceStore'
import { AsrEngineBadge } from '../components/ai/AsrEngineBadge'
import { useAppStore } from '../stores/appStore'
import { useStreamController } from '../hooks/useStreamController'
import { loadTranslation, getVerseText, searchBibleMerged, BUNDLED_TRANSLATIONS } from '../lib/bibleData'
import { TransitionBar } from '../components/production/TransitionBar'
import LayoutBar from '../components/production/LayoutBar'
import { useLayoutStore, layoutDef } from '../stores/layoutStore'
import { SceneStrip } from '../components/production/SceneStrip'
import {
  beginSourceDrag, isSourceDrag, readSourceDrag, isFileDrag, mediaFilesFrom,
} from '../lib/dragSource'
import { cn } from '../lib/utils'
import { GfxRow } from '../components/production/GfxRow'
import { OverlayBus } from '../components/production/OverlayBus'
import { ChromaControl } from '../components/production/ChromaControl'
import SourcePanel from '../components/production/SourcePanel'
import { useRecorder } from '../hooks/useRecorder'
import { CallPanel } from '../components/production/CallPanel'
import { useGraphicsStore } from '../stores/graphicsStore'
import { useFormatStore } from '../stores/formatStore'
import { FormatPicker } from '../components/production/FormatPicker'
import { FramingPicker } from '../components/production/FramingPicker'

/**
 * Ceiling on monitor height. The switcher's lower half — sources, the mixer,
 * streaming — has to stay reachable, and the layout clips instead of
 * scrolling, so a monitor that grew with its column would push all of it off
 * the bottom the moment the format went vertical. The picture is pillarboxed
 * within this instead.
 */
const MONITOR_MAX_H = '42vh'
import { Knob } from '../components/audio/Knob'
import { Fader } from '../components/audio/Fader'
import { Meter } from '../components/audio/Meter'
import { refuseSource, refuseNdi } from '../lib/limits'

// Canonical 66-book names for reference lookup (matches bundled Bible keys).
const BIBLE_BOOKS = [
  'Genesis','Exodus','Leviticus','Numbers','Deuteronomy','Joshua','Judges','Ruth',
  '1 Samuel','2 Samuel','1 Kings','2 Kings','1 Chronicles','2 Chronicles','Ezra',
  'Nehemiah','Esther','Job','Psalms','Proverbs','Ecclesiastes','Song of Solomon',
  'Isaiah','Jeremiah','Lamentations','Ezekiel','Daniel','Hosea','Joel','Amos','Obadiah',
  'Jonah','Micah','Nahum','Habakkuk','Zephaniah','Haggai','Zechariah','Malachi',
  'Matthew','Mark','Luke','John','Acts','Romans','1 Corinthians','2 Corinthians',
  'Galatians','Ephesians','Philippians','Colossians','1 Thessalonians','2 Thessalonians',
  '1 Timothy','2 Timothy','Titus','Philemon','Hebrews','James','1 Peter','2 Peter',
  '1 John','2 John','3 John','Jude','Revelation',
]

/** Parse "John 3:16" / "Psalm 23:1" → {book,chapter,verse}, or null. */
function parseReference(q: string): { book: string; chapter: number; verse: number } | null {
  const m = q.match(/^\s*([1-3]?\s?[A-Za-z][A-Za-z ]*?)\s+(\d{1,3}):(\d{1,3})\s*$/)
  if (!m) return null
  const raw = m[1].replace(/\s+/g, ' ').trim().toLowerCase()
  const book =
    BIBLE_BOOKS.find(b => b.toLowerCase() === raw) ||
    BIBLE_BOOKS.find(b => b.toLowerCase().startsWith(raw)) ||
    (raw === 'psalm' ? 'Psalms' : null)
  if (!book) return null
  return { book, chapter: +m[2], verse: +m[3] }
}

// ═══════════════════════════════════════════════════════════════════════════
// Production — full-screen cinematic broadcast control room (GloryCast)
// Wired to the real media engine: live video, working switcher, mixer, timer.
// ═══════════════════════════════════════════════════════════════════════════

function fmtClock(s: number) {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
}
const fmtMS = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`

// Gradient fallbacks for sources that have no live MediaStream yet.
const FALLBACK_GRADIENTS: Record<string, string> = {
  camera: 'from-blue-900 via-cyan-800 to-slate-900',
  screen: 'from-slate-800 via-gray-900 to-black',
  media:  'from-purple-900 via-indigo-800 to-fuchsia-900',
  ndi:    'from-emerald-900 via-teal-800 to-slate-900',
  network:'from-emerald-900 via-teal-800 to-slate-900',
  default:'from-violet-900 via-purple-800 to-indigo-900',
}

// ── Live video element bound to a media-engine stream ──────────────────────

function SourceVideo({ id, type, label, className }: { id: string | null; type?: SourceType; label?: string; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null)
  // re-run when the sources list changes (a stream may attach after mount)
  const sources = useMediaEngine(s => s.sources)
  useEffect(() => {
    const v = ref.current
    if (!v) return
    const stream = getStream(id)
    if (stream) {
      if (v.srcObject !== stream) { v.srcObject = stream; v.play().catch(() => {}) }
    } else {
      v.srcObject = null
    }
  }, [id, sources])

  const hasStream = !!getStream(id)
  return (
    <div className={cn('relative overflow-hidden bg-black', className)}>
      <video ref={ref} className={cn('w-full h-full object-cover', !hasStream && 'hidden')} muted playsInline autoPlay />
      {!hasStream && (
        <div className={cn('absolute inset-0 bg-gradient-to-br flex items-center justify-center', FALLBACK_GRADIENTS[type ?? 'default'] ?? FALLBACK_GRADIENTS.default)}>
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_30%,rgba(255,255,255,0.1),transparent_60%)]" />
          {label && <span className="relative text-[11px] text-white/65">{label}</span>}
        </div>
      )}
    </div>
  )
}

export function ProductionPage() {
  // Files dragged in from outside, and what we did with them.
  const [fileOver, setFileOver] = useState(false)
  const [dropNote, setDropNote] = useState<string | null>(null)
  const addMediaFile = useMediaEngine(s => s.addMediaFile)
  // The AI copilot is mounted exactly once, in MainLayout — it owns the mic,
  // the AudioContext, and (for Whisper) the model process. Calling it again
  // here would open a second concurrent audio capture and a second Whisper
  // pipeline every time this page is visited, doubling detections and
  // resource use for no benefit; this page reads its output from
  // serviceStore like everywhere else.

  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setElapsed(e => e + 1), 1000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    // Enumerate the machine's real cameras/mics up front, and turn on the
    // always-listening AI Copilot so scripture detection works here. No demo
    // sources are seeded — the producer adds their real inputs via Add Source.
    useMediaEngine.getState().enumerateDevices()
    useServiceStore.getState().setAiListening(true)
  }, [])

  // Producer-controlled projection. Nothing is shown until the producer pushes
  // a verse to the live program output or the in-house stage display — no
  // static lower-third. `liveGraphic` = on-air lower third; `stageGraphic` =
  // confidence / stage-display feed.
  const [liveGraphic, setLiveGraphic] = useState<Graphic | null>(null)
  const [stageGraphic, setStageGraphic] = useState<Graphic | null>(null)
  const [streaming, setStreaming] = useState(false)

  // The stage-display window is a separate Electron renderer process with no
  // shared JS state — this is the only path by which it learns what's
  // actually on stage. Runs on every change so a producer pushing/clearing a
  // verse updates the confidence monitor live, same as the in-app preview.
  useEffect(() => {
    window.glorycast?.stage.send({
      body: stageGraphic?.text ?? null,
      reference: stageGraphic?.ref ?? null,
      translation: stageGraphic?.translation ?? null,
      nextUp: null,
      notes: null,
    })
  }, [stageGraphic])

  // The GPU compositor produces the actual program frame. The live graphic is
  // passed in so scripture is composited into the output rather than being a
  // DOM overlay the stream would never see.
  const compositor = useCompositor(liveGraphic)

  return (
    // Chrome (brand rail, top bar, status bar) now lives in MainLayout so every
    // page shares it. This page renders only the control-room content.
    <div
      onDragOver={e => { if (isFileDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setFileOver(true) } }}
      onDragLeave={e => { if (e.currentTarget === e.target) setFileOver(false) }}
      onDrop={e => {
        if (!isFileDrag(e)) return
        e.preventDefault()
        setFileOver(false)
        // Only media we can actually open. A refused file says so rather
        // than appearing in the rack as a source that will never play.
        const files = mediaFilesFrom(e.dataTransfer.files)
        const ignored = e.dataTransfer.files.length - files.length
        for (const f of files) addMediaFile(f)
        setDropNote(
          files.length === 0
            ? 'Nothing added - drop a video, image or audio file'
            : `Added ${files.length} file${files.length > 1 ? 's' : ''}` +
              (ignored ? `, ignored ${ignored} that are not media` : ''))
        window.setTimeout(() => setDropNote(null), 3200)
      }}
      className="relative w-full h-full overflow-y-auto p-3 space-y-3 text-white/90 select-none">
      {fileOver && (
        <div className="fixed inset-0 z-50 pointer-events-none flex items-center justify-center bg-black/55">
          <div className="px-5 py-4 rounded-xl border-2 border-dashed border-[rgb(var(--accent))] bg-chrome text-center">
            <p className="text-[13px] font-semibold">Drop to add as a source</p>
            <p className="mt-0.5 text-[11px] text-white/55">Video, image or audio</p>
          </div>
        </div>
      )}
      {dropNote && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-3 py-2 rounded-lg bg-chrome border border-white/15 text-[11.5px]">
          {dropNote}
        </div>
      )}
      <TopDeck
        elapsed={elapsed} streaming={streaming} compositor={compositor}
        liveGraphic={liveGraphic} setLiveGraphic={setLiveGraphic}
        stageGraphic={stageGraphic} setStageGraphic={setStageGraphic}
      />
      <BottomDeck streaming={streaming} setStreaming={setStreaming} />
    </div>
  )
}

export interface Graphic { ref: string; text: string; translation?: string }


/**
 * Shows FFmpeg's own last words once a start has taken suspiciously long.
 *
 * Silent for the first few seconds, because a normal connection takes a
 * moment and an operator does not need log output for that.
 */
function StuckDiagnostics({ active }: { active: boolean }) {
  const [lines, setLines] = useState<string[]>([])

  useEffect(() => {
    if (!active) { setLines([]); return }
    let cancelled = false
    const tick = async () => {
      const got = await window.glorycast?.encoder?.diagnostics?.().catch(() => null)
      if (!cancelled && got?.lines?.length) setLines(got.lines.slice(-6))
    }
    const first = setTimeout(tick, 8000)
    const repeat = setInterval(tick, 5000)
    return () => { cancelled = true; clearTimeout(first); clearInterval(repeat) }
  }, [active])

  if (!active || lines.length === 0) return null

  return (
    <div className="mt-1.5 rounded-lg border border-amber-500/30 bg-amber-500/[0.06] p-2">
      <p className="text-[10px] font-semibold text-amber-300/90 mb-1">
        Still connecting — this is what the encoder reports
      </p>
      <pre className="text-[9.5px] leading-snug text-white/60 whitespace-pre-wrap break-words max-h-24 overflow-y-auto font-mono">
        {lines.join('\n')}
      </pre>
    </div>
  )
}

function Panel({ title, right, children, className }: {
  title?: string; right?: React.ReactNode; children: React.ReactNode; className?: string
}) {
  return (
    <section className={cn('rounded-xl bg-chrome border border-white/[0.06] flex flex-col min-h-0', className)}>
      {title && (
        <div className="flex items-center justify-between px-3 h-9 shrink-0 border-b border-white/[0.05]">
          <h3 className="text-[12px] font-semibold tracking-wide text-white/75 uppercase">{title}</h3>
          {right}
        </div>
      )}
      <div className="flex-1 min-h-0">{children}</div>
    </section>
  )
}

// ── Top deck ───────────────────────────────────────────────────────────────

function TopDeck({ elapsed, streaming, compositor, liveGraphic, setLiveGraphic, stageGraphic, setStageGraphic }: {
  elapsed: number
  streaming: boolean
  compositor: CompositorController
  liveGraphic: Graphic | null
  setLiveGraphic: (v: Graphic | null) => void
  stageGraphic: Graphic | null
  setStageGraphic: (v: Graphic | null) => void
}) {
  const verticalOn = useVerticalStore(s => s.enabled)
  return (
    <div className="grid grid-cols-12 gap-3">
      <div className="col-span-7 space-y-3">
        {/* All three feeds in one row. The vertical one belongs beside the
            others, not below: it is judged by comparison with the wide
            picture, and stacking it pushed the sources and mixer off the
            bottom of a 1000px screen, which clips rather than scrolls. */}
        <div className="flex flex-wrap gap-3 items-start">
          {/* Program and Preview take equal share and may not be squeezed
              below a width where the picture is still worth looking at.
              A fixed 210px rail for the vertical feed could not shrink, so
              in a 335px column it took 210 and left these two 53px each —
              the pair the operator actually cuts on, reduced to slivers.
              Both now carry a floor, and the vertical wraps to its own line
              when all three will not fit rather than starving them. */}
          <div className="flex-1 basis-[260px] min-w-[200px]">
            <ProgramMonitor elapsed={elapsed} streaming={streaming} graphic={liveGraphic} clearGraphic={() => setLiveGraphic(null)} />
          </div>
          <div className="flex-1 basis-[260px] min-w-[200px]">
            <PreviewMonitor />
          </div>
          {verticalOn && (
            // Shrinkable, not fixed, and narrow enough to sit alongside on a
            // wide screen while still readable when it wraps beneath.
            <div className="basis-[170px] grow-0 shrink min-w-[132px] max-w-[210px]">
              <VerticalMonitor streaming={streaming} />
            </div>
          )}
        </div>
        <TransitionBar compositor={compositor} />
        <LayoutBar />
        {/* Sources sit directly under the switcher because preview says
            "select a source below" and means it. They used to be last, under
            the replay, graphics and overlay rows - about eight hundred pixels
            down and off the screen, so the instruction pointed at nothing. */}
        <SourcesPanel />
        {/* The run sheet follows the sources: a scene recalls a whole
            arrangement of them, so it reads as the shortcut to what is
            directly above rather than a separate idea. */}
        <SceneStrip />
        {/* Directly under the graphics row, because both are fired against
            what is already on air, and a producer scanning for "what is
            over the shot right now" should find them in one place. */}
        <Panel className="bg-chrome"><OverlayBus /></Panel>
        {/* Between the monitors and the sources: a graphic is fired against
            what is on air, so it belongs beside the thing being watched. */}
        <GfxRow />
        <div className="rounded-xl border border-white/10 bg-chrome px-3 py-2 flex flex-wrap items-center gap-x-5 gap-y-1.5">
          <ReplayBar streaming={streaming} />
          <PipBar />
          <ClipButton feed={PRIMARY_OUTPUT} label="wide" live={streaming} />
          {verticalOn && <ClipButton feed={VERTICAL_FEED} label="vertical" live={streaming} />}
          {!verticalOn && <VerticalToggle />}
          <p className="text-[9.5px] text-white/30 leading-snug basis-full">
            Clips save what already happened, from a rolling buffer of the last
            few minutes. No re-encode, so it will not disturb the stream.
          </p>
        </div>
      </div>
      <div className="col-span-2"><AiAssistant onLive={setLiveGraphic} onStage={setStageGraphic} liveRef={liveGraphic?.ref} stageRef={stageGraphic?.ref} /></div>
      <div className="col-span-3 flex flex-col gap-3 min-h-0">
        {/* Guests belong beside the stage rail rather than in Add Source:
            a call is opened once for a show, while sources come and go. */}
        <CallPanel />
        <div className="flex-1 min-h-0">
          <StagePanel graphic={stageGraphic} clearGraphic={() => setStageGraphic(null)} />
        </div>
      </div>
    </div>
  )
}

function ProgramMonitor({ elapsed, streaming, graphic, clearGraphic }: {
  elapsed: number; streaming: boolean; graphic: Graphic | null; clearGraphic: () => void
}) {
  // Programme is not empty when a layout has boxes filled, even though no
  // single source is "on programme".
  const laidOut = useLayoutStore(st => st.layout !== 'solo' && st.slots.some(Boolean))
  const layoutName = useLayoutStore(st => layoutDef(st.layout).label)
  // Highlighted while a source is held over this monitor.
  const [over, setOver] = useState(false)
  const assignToProgram = useMediaEngine(st => st.assignToProgram)
  const outputRatio = useFormatStore(s => s.format.ratio)
  const programId = useMediaEngine(s => s.programId)
  const sources   = useMediaEngine(s => s.sources)
  const prog = sources.find(s => s.id === programId)

  const guides = useGuideStore(s => s.mode)
  const hostRef = useRef<HTMLDivElement>(null)
  useProgramCanvas(hostRef)

  return (
    <div
      onDragOver={e => { if (isSourceDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setOver(true) } }}
      onDragLeave={() => setOver(false)}
      onDrop={e => {
        if (!isSourceDrag(e)) return
        e.preventDefault()
        const id = readSourceDrag(e)
        // Dropping on programme is a cut to air. No confirmation: the
        // operator aimed at the output monitor, which is the whole gesture.
        if (id) assignToProgram(id)
        setOver(false)
      }}
      className={cn('relative rounded-xl overflow-hidden border bg-black flex flex-col frame-program',
        streaming && 'ring-1 ring-red-500/40',
        over && 'ring-2 ring-red-400')}>
      {over && (
        <div className="absolute inset-0 z-20 pointer-events-none flex items-center justify-center bg-red-500/15">
          <span className="px-2 py-1 rounded bg-red-500 text-white text-[10px] font-bold tracking-wide">
            CUT TO AIR
          </span>
        </div>
      )}
      <div className="flex items-center justify-between px-3 h-8 bg-chrome border-b border-white/[0.05]">
        <span className="flex items-center gap-2 text-[12px] font-bold">
          <span className={cn('w-2 h-2 rounded-full', streaming ? 'live-dot bg-red-500' : 'bg-white/30')} />
          <span className={streaming ? 'text-red-400' : 'text-white/60'}>PROGRAM</span>
          <span className="text-white/45 font-medium">{streaming ? '(LIVE)' : '(STANDBY)'}</span>
        </span>
        <span className="flex items-center gap-2">
          <GuideToggle />
          <span className="text-[11px] text-white/40 font-mono truncate max-w-[110px]">{prog?.label ?? (laidOut ? layoutName : 'No Program')}</span>
        </span>
      </div>
      {/* The composited program frame. This canvas IS the output — what the
          congregation and the stream see — so any graphic must be a compositor
          layer, never a DOM overlay sitting on top of it. */}
      <div
        className="relative bg-black group mx-auto"
        style={monitorFrame(outputRatio, MONITOR_MAX_H)}
      >
        <div ref={hostRef} className="absolute inset-0" />
        <SafeAreas mode={guides} />

        {/* A layout puts sources on programme without any one of them being
            "the" programme source, so the placeholder has to answer "is the
            frame empty", not "is programId set" - it was sitting over a
            perfectly full frame and reading as a fault. */}
        {!programId && !laidOut && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="text-[11px] text-white/30">No Program</span>
          </div>
        )}

        {graphic && (
          <button
            onClick={clearGraphic}
            title="Clear live graphic"
            className="absolute top-2 right-2 w-6 h-6 rounded-md bg-black/60 backdrop-blur flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
          >
            <X size={13} className="text-white/80" />
          </button>
        )}
      </div>
      <div className="flex items-center gap-4 px-3 h-9 bg-chrome text-[11px]">
        {streaming
          ? <span className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-red-600 text-white font-bold"><Circle size={7} className="fill-white" /> LIVE</span>
          : <span className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-white/10 text-white/50 font-bold">OFF AIR</span>}
        <span className="flex items-center gap-1 text-white/65"><Eye size={12} /> {streaming ? '—' : '0'}</span>
        <span className="flex items-center gap-1 text-white/65"><ThumbsUp size={12} /> {streaming ? '—' : '0'}</span>
        <span className="flex items-center gap-1 text-white/65 ml-auto font-mono"><Clock size={12} /> {streaming ? fmtClock(elapsed) : '00:00:00'}</span>
      </div>
    </div>
  )
}



function PreviewMonitor() {
  const [over, setOver] = useState(false)
  const assignToPreview = useMediaEngine(st => st.assignToPreview)
  const outputRatio = useFormatStore(s => s.format.ratio)
  const previewId = useMediaEngine(s => s.previewId)
  const sources   = useMediaEngine(s => s.sources)
  const prev = sources.find(s => s.id === previewId)


  const guides = useGuideStore(s => s.mode)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  usePreviewCanvas(canvasRef)

  // ── Reposition the live graphic by dragging it on preview ───────────────
  // The producer works here, not on the Graphics page, and preview is the
  // right surface for it: the graphic can be moved before the shot it
  // belongs to reaches air.
  const liveGfx = useGraphicsStore(s => s.live)
  const nudgeGfx = useGraphicsStore(s => s.nudgeLive)
  const gfxDrag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)
  const [draggingGfx, setDraggingGfx] = useState(false)

  const gfxDown = (e: React.PointerEvent) => {
    if (!liveGfx) return
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    gfxDrag.current = {
      x: e.clientX, y: e.clientY,
      ox: liveGfx.offsetX ?? 0, oy: liveGfx.offsetY ?? 0,
    }
    setDraggingGfx(true)
  }

  const gfxMove = (e: React.PointerEvent) => {
    const d = gfxDrag.current
    if (!d) return
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    // Fractions of the frame, clamped so a graphic cannot be dragged off
    // screen and lost.
    nudgeGfx(
      Math.max(-1, Math.min(1, d.ox + (e.clientX - d.x) / r.width)),
      Math.max(-1, Math.min(1, d.oy + (e.clientY - d.y) / r.height)),
    )
  }

  const gfxUp = () => { gfxDrag.current = null; setDraggingGfx(false) }

  // ── Move and resize the source itself ──────────────────────────────────
  // The case this exists for is a phone clip on a wide programme, or a wide
  // camera on the vertical feed: the shapes do not match and no single fit
  // is right for every shot. Deliberately a mode rather than always-on,
  // because dragging would otherwise be ambiguous whenever a graphic is up.
  const setTransform   = useMediaEngine(s => s.setSourceTransform)
  const resetTransform = useMediaEngine(s => s.resetSourceTransform)
  const [placing, setPlacing] = useState(false)
  const tf = prev?.transform ?? NO_TRANSFORM
  const srcDrag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)

  const srcDown = (e: React.PointerEvent) => {
    if (!previewId) return
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    srcDrag.current = { x: e.clientX, y: e.clientY, ox: tf.x, oy: tf.y }
  }
  const srcMove = (e: React.PointerEvent) => {
    const d = srcDrag.current
    if (!d || !previewId) return
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setTransform(previewId, {
      x: d.ox + (e.clientX - d.x) / r.width,
      y: d.oy + (e.clientY - d.y) / r.height,
    })
  }
  const srcUp = () => { srcDrag.current = null }
  const srcWheel = (e: React.WheelEvent) => {
    if (!previewId) return
    // Read the live value rather than the render's copy: a spin of the wheel
    // fires many events before React re-renders, and off the stale closure
    // every one of them computed from the same starting scale, so a fast
    // spin moved it one notch.
    const live = useMediaEngine.getState().sources.find(x => x.id === previewId)?.transform ?? NO_TRANSFORM
    // Proportional, so one notch feels the same at every size.
    setTransform(previewId, { scale: live.scale * (e.deltaY < 0 ? 1.06 : 1 / 1.06) })
  }


  return (
    <div
      onDragOver={e => { if (isSourceDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setOver(true) } }}
      onDragLeave={() => setOver(false)}
      onDrop={e => {
        if (!isSourceDrag(e)) return
        e.preventDefault()
        const id = readSourceDrag(e)
        if (id) assignToPreview(id)
        setOver(false)
      }}
      className={cn('relative rounded-xl overflow-hidden border bg-black flex flex-col frame-preview',
        over && 'ring-2 ring-emerald-400')}>
      {over && (
        <div className="absolute inset-0 z-20 pointer-events-none flex items-center justify-center bg-emerald-500/15">
          <span className="px-2 py-1 rounded bg-emerald-500 text-white text-[10px] font-bold tracking-wide">
            LINE UP ON PREVIEW
          </span>
        </div>
      )}
      <div className="flex items-center justify-between px-3 h-8 bg-chrome border-b border-white/[0.05]">
        <span className="text-[12px] font-bold text-emerald-300/90">PREVIEW</span>
        <div className="flex items-center gap-1.5">
          {previewId && (
            <button
              onClick={() => setPlacing(v => !v)}
              title="Move and resize this source in the frame — drag to move, scroll to resize"
              className={cn('text-[9px] px-1.5 py-0.5 rounded font-bold transition-colors',
                placing ? 'bg-emerald-500 text-white' : 'bg-white/5 text-white/45 hover:bg-white/10')}
            >
              PLACE
            </button>
          )}
          <span className="text-[11px] text-white/40 font-mono truncate max-w-[90px]">{prev?.label ?? '—'}</span>
        </div>
      </div>
      {/* Composed preview — the same render path as program, so what you see
          here is exactly what a TAKE will put on air. */}
      <div
        onPointerDown={placing ? srcDown : gfxDown}
        onPointerMove={placing ? srcMove : gfxMove}
        onPointerUp={placing ? srcUp : gfxUp}
        onPointerCancel={placing ? srcUp : gfxUp}
        onWheel={placing ? srcWheel : undefined}
        onDoubleClick={() => placing
          ? previewId && resetTransform(previewId)
          : liveGfx && nudgeGfx(0, 0)}
        style={monitorFrame(outputRatio, MONITOR_MAX_H)}
        className={cn('relative bg-black touch-none mx-auto',
          (placing ? previewId : liveGfx) && 'cursor-move')}
      >
        <canvas ref={canvasRef} className="w-full h-full object-cover" />
        {/* Guides belong on preview most of all: this is where a shot is
            framed before anyone decides to put it on air. */}
        <SafeAreas mode={guides} />
        {!previewId && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="text-[11px] text-white/30">Select a source below</span>
          </div>
        )}
        {placing && previewId && (
          <span
            title="Drag to move · scroll to resize · double-click resets"
            className="absolute bottom-1 right-1.5 text-[9px] text-emerald-300 pointer-events-none font-mono whitespace-nowrap bg-black/55 px-1 rounded"
          >
            {Math.round(tf.scale * 100)}% · drag · scroll
          </span>
        )}
        {!placing && liveGfx && (
          <span className={cn('absolute bottom-1 right-1.5 text-[9px] pointer-events-none transition-colors',
            draggingGfx ? 'text-purple-300' : 'text-white/35')}>
            {(liveGfx.offsetX || liveGfx.offsetY)
              ? 'Double-click to reset the graphic'
              : 'Drag to move the graphic'}
          </span>
        )}
      </div>

    </div>
  )
}

// ── Sources panel (real, switchable) ───────────────────────────────────────

// Every type, which has to mean every type: a source missing from this list
// is filtered out of ALL SOURCES as well, so it exists, meters, and appears
// in the multiview while being impossible to put on air. That is what
// happened to callers — 'guest' was absent, so a caller could be seen and
// heard and never taken to programme.
// Every source type there is. A type missing here is invisible on the default
// tab however well the rest of it works, which is exactly what happened to
// browser sources: they were added to the menu and to NDI / NETWORK, but not
// to this list, so they appeared everywhere except where people look first.
// Every type a card can be shown for. A type missing from this list is
// invisible: the source exists, works, and streams, but no card is ever
// drawn for it, because the rack filters by category and ALL SOURCES is a
// category like any other. Add a source type here when you add one.
const ALL_TYPES: SourceType[] = ['camera', 'screen', 'media', 'pattern', 'image', 'color',
  'timer', 'clock', 'ndi', 'network', 'browser', 'guest', 'microphone', 'presentation']
/**
 * Colour sources.
 *
 * The menu used to create one hard-coded slate and nothing else, though the
 * engine has always taken any colour. Two kinds are wanted and they are not
 * the same job: a flat background to sit behind a title or fill a gap, and a
 * chroma backing to key a presenter onto.
 *
 * The chroma values are the broadcast standards rather than pure #00FF00 —
 * digital green is brighter than any real cloth, spills hard onto hair and
 * shoulders, and keys worse against a camera's own noise. #00B140 is the
 * green every screen and paint is actually made to.
 */
const CHROMA_COLORS: { hex: string; label: string; hint: string }[] = [
  { hex: '#00B140', label: 'Green screen', hint: 'Broadcast chroma green' },
  { hex: '#0047BB', label: 'Blue screen',  hint: 'For green costume or foliage' },
]

const BACKGROUND_COLORS: { hex: string; label: string }[] = [
  { hex: '#000000', label: 'Black' },
  { hex: '#FFFFFF', label: 'White' },
  { hex: '#0F172A', label: 'Midnight' },
  { hex: '#1E293B', label: 'Slate' },
  { hex: '#18181B', label: 'Charcoal' },
  { hex: '#44403C', label: 'Warm grey' },
  { hex: '#1D4ED8', label: 'Royal blue' },
  { hex: '#0F766E', label: 'Teal' },
  { hex: '#047857', label: 'Emerald' },
  { hex: '#6D28D9', label: 'Purple' },
  { hex: '#BE185D', label: 'Magenta' },
  { hex: '#B91C1C', label: 'Crimson' },
  { hex: '#D97706', label: 'Amber' },
  { hex: '#FACC15', label: 'Gold' },
]

const CATEGORIES: { label: string; types: SourceType[] }[] = [
  { label: 'ALL SOURCES',     types: ALL_TYPES },
  { label: 'VIDEO',           types: ['camera', 'screen', 'pattern'] },
  { label: 'MEDIA',           types: ['media', 'image', 'color', 'presentation'] },
  { label: 'NDI / NETWORK',   types: ['ndi', 'network', 'browser'] },
  { label: 'CALLS',           types: ['guest'] },
  { label: 'VIRTUAL',         types: ['color', 'timer', 'clock', 'pattern', 'image'] },
]

const SOURCE_ICON: Record<string, typeof Camera> = {
  camera: Camera, screen: Monitor, media: Film, image: ImageIcon,
  color: Palette, timer: TimerIcon, clock: Clock, pattern: Cpu, ndi: Link2, network: Wifi,
  microphone: Mic, guest: PhoneCall, browser: Globe,
}

/**
 * Adding a web page as a source.
 *
 * Size and frame rate are on the form rather than buried in settings
 * because they are the whole cost of the feature: the bitmap crossing from
 * the offscreen window is what a browser source spends, and it scales with
 * area. An operator putting a small alert box on at 15fps should not pay
 * for a full-frame 60fps page they never asked for.
 */
function BrowserConnectForm({ onCancel, onConnect, video = false }: {
  /** An online video to play, rather than a page to show. */
  video?: boolean
  onCancel: () => void
  onConnect: (url: string, label: string, w: number, h: number, fps: number) => Promise<string | null>
}) {
  const [url, setUrl]   = useState('')
  const [name, setName] = useState('')
  const [size, setSize] = useState(video ? '1920x1080' : '1280x720')
  const [fps, setFps]   = useState(30)
  const [busy, setBusy] = useState(false)
  const [err, setErr]   = useState<string | null>(null)

  const go = async () => {
    if (!url.trim() || busy) return
    setBusy(true); setErr(null)
    const [w, h] = size.split('x').map(Number)
    const failure = await onConnect(/^[a-z]+:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`, name, w, h, fps)
    setBusy(false)
    if (failure) setErr(failure)
  }

  return (
    <div className="p-2 space-y-2">
      <BackRow onClick={onCancel} />
      <input
        autoFocus
        value={url}
        onChange={e => setUrl(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') void go() }}
        placeholder={video ? 'Paste a YouTube, Vimeo or video link' : 'https://...'}
        className="w-full px-2 py-1.5 rounded-md bg-white/[0.04] border border-white/[0.08] text-[11px] text-white/90 placeholder:text-white/25 outline-none focus:border-purple-400/40"
      />
      <input
        value={name}
        onChange={e => setName(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') void go() }}
        placeholder="Name (optional)"
        className="w-full px-2 py-1.5 rounded-md bg-white/[0.04] border border-white/[0.08] text-[11px] text-white/90 placeholder:text-white/25 outline-none focus:border-purple-400/40"
      />
      <div className="flex gap-1.5">
        <select
          value={size}
          onChange={e => setSize(e.target.value)}
          className="flex-1 px-1.5 py-1.5 rounded-md bg-white/[0.04] border border-white/[0.08] text-[10px] text-white/80 outline-none"
        >
          <option value="800x450">800 x 450</option>
          <option value="1280x720">1280 x 720</option>
          <option value="1920x1080">1920 x 1080</option>
        </select>
        <select
          value={fps}
          onChange={e => setFps(Number(e.target.value))}
          className="w-20 px-1.5 py-1.5 rounded-md bg-white/[0.04] border border-white/[0.08] text-[10px] text-white/80 outline-none"
        >
          <option value={15}>15 fps</option>
          <option value={30}>30 fps</option>
          <option value={60}>60 fps</option>
        </select>
      </div>
      <p className="text-[9px] leading-snug text-white/35">
        {video
          ? 'Starts paused, with its own play and volume controls. Make sure you have the right to broadcast it.'
          : '1280 x 720 at 30 fps suits most overlays. Larger and faster asks more of this computer.'}
      </p>
      {err && <p className="text-[10px] text-red-400 leading-snug">{err}</p>}
      <button
        onClick={() => void go()}
        disabled={!url.trim() || busy}
        className="w-full py-1.5 rounded-md bg-purple-600/25 text-purple-200 text-[11px] font-medium hover:bg-purple-600/35 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
      >
        {busy ? 'Opening…' : video ? 'Add Video' : 'Add Browser Source'}
      </button>
    </div>
  )
}

function SourcesPanel() {
  // Which source card is in the air, and where it would land.
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const reorderSource = useMediaEngine(s => s.reorderSource)
  const sources   = useMediaEngine(s => s.sources)
  const previewId = useMediaEngine(s => s.previewId)
  const programId = useMediaEngine(s => s.programId)
  const assignToPreview = useMediaEngine(s => s.assignToPreview)
  const assignToProgram = useMediaEngine(s => s.assignToProgram)
  const removeSource    = useMediaEngine(s => s.removeSource)
  const setSourceFit    = useMediaEngine(s => s.setSourceFit)
  const [keyFor, setKeyFor] = useState<string | null>(null)
  const [browseId, setBrowseId] = useState<string | null>(null)
  const closePanel = useCallback(() => setBrowseId(null), [])
  /** A card on air whose bin has been pressed once. */
  const [binArmed, setBinArmed] = useState<string | null>(null)
  const [deckError, setDeckError] = useState<string | null>(null)
  const addPresentation = useMediaEngine(st => st.addPresentation)
  const showSlide = useMediaEngine(st => st.showSlide)

  /**
   * A deck as a source.
   *
   * PDF is offered first because it is the only format that can be drawn
   * without a copy of Office. PowerPoint files are accepted and converted,
   * where the machine has something that can convert them; where it has not,
   * the operator is told to export rather than handed a blank source.
   */
  async function addDeck(): Promise<void> {
    setDeckError(null)
    const file = await window.glorycast?.dialog?.openFile?.([
      { name: 'Presentations', extensions: ['pdf', 'pptx', 'ppt', 'odp'] },
      { name: 'PDF', extensions: ['pdf'] },
    ])
    const path = Array.isArray(file) ? file[0] : file
    if (!path || typeof path !== 'string') return
    const res = await addPresentation(path)
    if (!res.ok) setDeckError(res.error)
  }

  const [keyAt, setKeyAt] = useState<{ x: number; y: number } | null>(null)
  const toggleMediaPlayback = useMediaEngine(s => s.toggleMediaPlayback)
  const setMediaVolume  = useMediaEngine(s => s.setMediaVolume)
  const setMediaMuted   = useMediaEngine(s => s.setMediaMuted)

  const [tab, setTab] = useState(0)
  const [menuOpen, setMenuOpen] = useState(false)

  // Re-read on every render: the entitlement can arrive after the page has
  // mounted, and a menu that decided once would be wrong for that first
  // minute - in whichever direction costs the user more.
  const sourceLocked = refuseSource(sources.length)
  const ndiLocked    = refuseNdi() ?? sourceLocked
  // How the operator likes to see their sources is a preference, not session
  // state: it survives a restart, like the default fit does.
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() => {
    try { return localStorage.getItem('gc-source-view') === 'list' ? 'list' : 'grid' } catch { return 'grid' }
  })
  useEffect(() => {
    try { localStorage.setItem('gc-source-view', viewMode) } catch { /* private mode */ }
  }, [viewMode])
  const fileRef = useRef<HTMLInputElement>(null)
  const imageRef = useRef<HTMLInputElement>(null)

  const cat = CATEGORIES[tab]
  const list = sources.filter(s => cat.types.includes(s.type))

  // After adding, reveal it: jump to ALL, load it onto Preview, and reset the
  // Add Source menu back to its root so the next open doesn't resume mid-flow.
  const [menuView, setMenuView] = useState<'root' | 'camera' | 'mic' | 'network' | 'color' | 'browser' | 'webvideo'>('root')
  const [customColor, setCustomColor] = useState('#1e293b')
  const [networkProtocol, setNetworkProtocol] = useState<NetworkProtocol | null>(null)
  const reveal = (id: string | null) => {
    setMenuOpen(false)
    setMenuView('root')
    setNetworkProtocol(null)
    setTab(0)
    if (id) useMediaEngine.getState().assignToPreview(id)
  }
  // Escape closes what is open, the way every other menu in the app behaves
  // (FormatPicker and IdentityMenu both do this; Add Source never got one, and
  // nor did the background panel).
  //
  // Captured, and the event is consumed, because Escape is also the shortcut
  // that pulls a live graphic off air. Without this an operator dismissing a
  // menu would clear the lower third they had just put up — the menu has to
  // take the key before GfxRow sees it.
  //
  // Inside a submenu it steps back to the root rather than closing outright,
  // so a mis-click does not cost you the whole flow.
  useEffect(() => {
    if (!menuOpen && !keyFor) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      if (keyFor) { setKeyFor(null); return }
      if (menuView !== 'root') { setMenuView('root'); setNetworkProtocol(null); return }
      setMenuOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [menuOpen, menuView, keyFor])

  const [camError, setCamError] = useState<string | null>(null)
  const cameras = useMediaEngine(s => s.cameras)
  const mics = useMediaEngine(s => s.microphones)

  // Camera used to always grab whatever the OS calls "default" — with two or
  // three cameras plugged in (the normal case for a multi-camera service)
  // there was no way to reach camera 2 or 3 at all. This opens a picker over
  // the real enumerated device list instead.
  const openCameraPicker = async () => {
    setCamError(null)
    const me = useMediaEngine.getState()
    if (me.permissionState !== 'granted') {
      const ok = await me.requestPermission()
      if (!ok) { setCamError('Camera permission denied'); return }
    }
    await me.enumerateDevices()
    setMenuView('camera')
  }
  const pickCamera = async (deviceId: string, label: string) => {
    const id = await useMediaEngine.getState().addCamera(deviceId, label)
    if (!id) { setCamError('Could not start that camera — it may be in use by another app'); return }
    reveal(id)
  }

  // The mixer's whole reason to exist. Without a microphone source nothing
  // ever produces an audio track, so the Audio Mixer had no channels at all.
  const openMicPicker = async () => {
    setCamError(null)
    const me = useMediaEngine.getState()
    if (me.permissionState !== 'granted') {
      const ok = await me.requestPermission()
      if (!ok) { setCamError('Microphone permission denied'); return }
    }
    await me.enumerateDevices()
    setMenuView('mic')
  }
  const pickMic = async (deviceId: string, label: string) => {
    const id = await useMediaEngine.getState().addMicrophone(deviceId, label)
    if (!id) { setCamError('Could not open that microphone — it may be in use by another app'); return }
    // Audio-only: deliberately NOT sent to preview, which would put black on air.
    setMenuOpen(false); setMenuView('root'); setTab(0)
  }

  const addScreen = async () => {
    setCamError(null)
    const id = await useMediaEngine.getState().addScreenSource()
    // A null result from cancelling the OS share picker is an expected,
    // silent outcome — not an error worth interrupting the operator over.
    if (id) reveal(id)
  }
  const addColor  = () => setMenuView('color')
  const pickColor = (hex: string, label: string) =>
    reveal(useMediaEngine.getState().addColorSource(hex, label))
  const addClock  = () => reveal(useMediaEngine.getState().addClockSource())
  const addTimer  = () => reveal(useMediaEngine.getState().addCountdownSource(5, 'Countdown'))
  const addBars   = () => reveal(useMediaEngine.getState().addTestPattern())

  // NDI / Network had its own category tab and a fully working store method
  // (addNetworkSource) but no way to reach it from Add Source — the entire
  // category could show sources yet never gain one.
  /** Returns an error string to show on the form, or null when it worked. */
  const connectBrowser = async (url: string, label: string, w: number, h: number, fps: number, player = false) => {
    const res = await useMediaEngine.getState().addBrowserSource(url, label, w, h, fps, player)
    if (!res.ok) return res.error
    reveal(res.id)
    return null
  }

  const connectNetwork = (label: string, url: string) => {
    if (!networkProtocol) return
    const id = useMediaEngine.getState().addNetworkSource({
      protocol: networkProtocol,
      url: url.trim() || undefined,
      label: label.trim() || undefined,
    })
    reveal(id)
  }

  return (
    <Panel className="bg-chrome">
      <div className="flex items-center gap-1 px-3 h-10 border-b border-white/[0.05]">
        {/* Only the tab strip scrolls horizontally. It used to own overflow-x-auto
            directly on this row, but CSS forces overflow-y to clip too whenever
            overflow-x is non-visible — that silently clipped the absolutely
            positioned Add Source dropdown below, which sits in this same row.
            Scoping the scroll to just the tabs keeps the dropdown unclipped. */}
        <div className="flex items-center gap-1 overflow-x-auto min-w-0">
          {CATEGORIES.map((c, i) => (
            <button
              key={c.label}
              onClick={() => setTab(i)}
              className={cn(
                'px-2.5 py-1 rounded-md text-[10.5px] font-semibold tracking-wide whitespace-nowrap transition-colors',
                // white/40 on this panel's near-black background sits around a
                // 2.5:1 contrast ratio — well under WCAG AA's 4.5:1 floor for
                // normal text, which is exactly why these tabs (ALL SOURCES,
                // VIDEO, MEDIA…) were unreadable until clicked into their
                // higher-contrast active state.
                tab === i ? 'text-purple-300 bg-purple-600/15' : 'text-white/65 hover:text-white/90',
              )}
            >{c.label}</button>
          ))}
        </div>
        <div className="ml-auto relative flex items-center gap-2 shrink-0">
          {/* Beside Add Source because both answer "what am I making?", and
              because the shape has to be settled before sources are framed. */}
          <FormatPicker compact />
          {/* Framing sits next to shape because they are the same decision
              taken twice: what the frame is, then how a source meets it. */}
          <FramingPicker compact />
          <button onClick={() => setMenuOpen(o => !o)} className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-purple-600/80 hover:bg-purple-600 text-[11px] font-medium text-white">
            <Plus size={12} /> Add Source
          </button>
          {menuOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => reveal(null)} />
              <div className="absolute right-0 top-8 z-40 w-56 rounded-lg bg-chrome border border-white/10 shadow-2xl p-1.5">
                {menuView === 'root' && (
                  <div className="space-y-0.5">
                    <AddItem icon={Camera}  label="Camera"        onClick={openCameraPicker} locked={sourceLocked} />
                    <AddItem icon={Mic}     label="Microphone"    onClick={openMicPicker} locked={sourceLocked} />
                    <AddItem icon={Monitor} label="Screen Share"  onClick={addScreen} locked={sourceLocked} />
                    <AddItem icon={Link2}   label="NDI / Network" onClick={() => setMenuView('network')} locked={ndiLocked} />
                    <AddItem icon={Play}    label="YouTube / Web Video" onClick={() => setMenuView('webvideo')} locked={sourceLocked} />
                    <AddItem icon={Globe}   label="Browser Source" onClick={() => setMenuView('browser')} locked={sourceLocked} />
                    <AddItem icon={Film}    label="Media File"    onClick={() => fileRef.current?.click()} locked={sourceLocked} />
                    <AddItem icon={ImageIcon} label="Image"       onClick={() => imageRef.current?.click()} locked={sourceLocked} />
                    <AddItem icon={Presentation} label="Presentation" onClick={addDeck} locked={sourceLocked} />
                    <AddItem icon={Palette} label="Color"         onClick={addColor} locked={sourceLocked} />
                    <AddItem icon={TimerIcon} label="Countdown"   onClick={addTimer} locked={sourceLocked} />
                    <AddItem icon={Clock}   label="Clock"         onClick={addClock} locked={sourceLocked} />
                    <AddItem icon={Cpu}     label="Test Pattern"  onClick={addBars} locked={sourceLocked} />
                  </div>
                )}

                {menuView === 'camera' && (
                  <div className="p-0.5">
                    <BackRow onClick={() => setMenuView('root')} />
                    {cameras.length === 0 ? (
                      <p className="px-2 py-3 text-[10.5px] text-white/40 leading-relaxed">
                        No cameras detected. Check the camera is connected and not in use by another app.
                      </p>
                    ) : (
                      cameras.map(c => (
                        <button
                          key={c.deviceId}
                          onClick={() => pickCamera(c.deviceId, c.label || 'Camera')}
                          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-[11px] text-white/80 hover:bg-white/[0.06] text-left transition-colors"
                        >
                          <Camera size={12} className="text-purple-300 shrink-0" />
                          <span className="truncate">{c.label || 'Camera'}</span>
                        </button>
                      ))
                    )}
                  </div>
                )}

                {menuView === 'color' && (
                  <div className="p-0.5">
                    <BackRow onClick={() => setMenuView('root')} />

                    <p className="px-2 pt-1 pb-1 text-[9px] font-bold uppercase tracking-wider text-white/40">
                      Chroma key
                    </p>
                    {CHROMA_COLORS.map(c => (
                      <button
                        key={c.hex}
                        onClick={() => pickColor(c.hex, c.label)}
                        className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-white/[0.06] text-left transition-colors"
                      >
                        <span
                          className="w-4 h-4 rounded shrink-0 border border-white/20"
                          style={{ background: c.hex }}
                        />
                        <span className="min-w-0">
                          <span className="block text-[11px] text-white/85 truncate">{c.label}</span>
                          <span className="block text-[9px] text-white/40 truncate">{c.hint}</span>
                        </span>
                      </button>
                    ))}

                    <p className="px-2 pt-2 pb-1 text-[9px] font-bold uppercase tracking-wider text-white/40">
                      Background
                    </p>
                    <div className="grid grid-cols-7 gap-1 px-2 pb-1">
                      {BACKGROUND_COLORS.map(c => (
                        <button
                          key={c.hex}
                          onClick={() => pickColor(c.hex, c.label)}
                          title={`${c.label} \u00b7 ${c.hex}`}
                          className="aspect-square rounded border border-white/15 hover:border-white/50 hover:scale-110 transition-all"
                          style={{ background: c.hex }}
                        />
                      ))}
                    </div>

                    <div className="mt-1 pt-2 px-2 pb-1 border-t border-white/[0.07]">
                      {/* A flat colour is rarely what someone wants behind a
                          keyed presenter. The picture they have in mind is a
                          file on disk, so offer it in the same place rather
                          than sending them back to the root menu. */}
                      <button
                        onClick={() => imageRef.current?.click()}
                        className="w-full flex items-center gap-2 px-1 py-1.5 mb-1 rounded-md hover:bg-white/[0.06] text-left transition-colors"
                      >
                        <ImageIcon size={12} className="text-purple-300 shrink-0" />
                        <span className="min-w-0">
                          <span className="block text-[11px] text-white/85">Background image</span>
                          <span className="block text-[9px] text-white/40">
                            A still to sit behind a keyed shot
                          </span>
                        </span>
                      </button>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="color"
                          value={customColor}
                          onChange={e => setCustomColor(e.target.value)}
                          className="w-6 h-6 rounded cursor-pointer bg-transparent border border-white/20 p-0"
                        />
                        <span className="text-[10.5px] text-white/70">Custom</span>
                        <button
                          onClick={() => pickColor(customColor, `Color ${customColor.toUpperCase()}`)}
                          className="ml-auto px-2 py-1 rounded-md bg-white/[0.07] hover:bg-white/[0.14] text-[10px] font-medium text-white/85 transition-colors"
                        >
                          Add
                        </button>
                      </label>
                    </div>
                  </div>
                )}

                {menuView === 'mic' && (
                  <div className="p-0.5">
                    <BackRow onClick={() => setMenuView('root')} />
                    {mics.length === 0 ? (
                      <p className="px-2 py-3 text-[10.5px] text-white/40 leading-relaxed">
                        No microphones detected. Check the device is connected and not in use by another app.
                      </p>
                    ) : (
                      mics.map(m => (
                        <button
                          key={m.deviceId}
                          onClick={() => pickMic(m.deviceId, m.label?.split('(')[0].trim() || 'Microphone')}
                          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-[11px] text-white/80 hover:bg-white/[0.06] text-left transition-colors"
                        >
                          <Mic size={12} className="text-emerald-300 shrink-0" />
                          <span className="truncate">{m.label?.split('(')[0].trim() || 'Microphone'}</span>
                        </button>
                      ))
                    )}
                  </div>
                )}

                {menuView === 'network' && !networkProtocol && (
                  <div className="p-0.5">
                    <BackRow onClick={() => setMenuView('root')} />
                    {NETWORK_PROTOCOLS.map(p => (
                      <button
                        key={p}
                        onClick={() => setNetworkProtocol(p)}
                        className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-[11px] text-white/80 hover:bg-white/[0.06] text-left transition-colors"
                      >
                        <Link2 size={12} className="text-purple-300 shrink-0" />
                        {PROTOCOL_META[p].label}
                      </button>
                    ))}
                  </div>
                )}

                {menuView === 'webvideo' && (
                  <BrowserConnectForm
                    video
                    onCancel={() => setMenuView('root')}
                    onConnect={(u, l, w, h, f) => connectBrowser(u, l, w, h, f, true)}
                  />
                )}

                {menuView === 'browser' && (
                  <BrowserConnectForm
                    onCancel={() => setMenuView('root')}
                    onConnect={connectBrowser}
                  />
                )}

                {networkProtocol && (
                  <NetworkConnectForm
                    protocol={networkProtocol}
                    onCancel={() => setNetworkProtocol(null)}
                    onConnect={connectNetwork}
                  />
                )}
              </div>
            </>
          )}
          <button
            onClick={() => setViewMode('list')}
            title="List view — more sources at once, with their names"
            className={cn(
              'w-7 h-7 rounded-md flex items-center justify-center transition-colors',
              viewMode === 'list'
                ? 'bg-purple-600/20 text-purple-300'
                : 'bg-white/[0.04] text-white/40 hover:text-white/70',
            )}
          ><List size={13} /></button>
          <button
            onClick={() => setViewMode('grid')}
            title="Grid view — thumbnails"
            className={cn(
              'w-7 h-7 rounded-md flex items-center justify-center transition-colors',
              viewMode === 'grid'
                ? 'bg-purple-600/20 text-purple-300'
                : 'bg-white/[0.04] text-white/40 hover:text-white/70',
            )}
          ><LayoutGrid size={13} /></button>
        </div>
      </div>

      <input ref={fileRef} type="file" accept="video/*,audio/*" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) reveal(useMediaEngine.getState().addMediaFile(f)); e.target.value = '' }} />
      <input ref={imageRef} type="file" accept="image/*" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) reveal(useMediaEngine.getState().addImageSource(f)); e.target.value = '' }} />
      {camError && <div className="px-3 py-1 text-[10px] text-red-400 bg-red-500/10 border-b border-red-500/20">{camError}</div>}

      {list.length === 0 ? (
        <div className="p-8 text-center text-white/30">
          <Plus size={22} className="mx-auto mb-2 opacity-40" />
          <p className="text-[12px]">
            No {cat.label.toLowerCase()} yet — click{' '}
            <button onClick={() => setMenuOpen(true)} className="text-purple-300 font-medium hover:text-purple-200 underline underline-offset-2">
              Add Source
            </button>
          </p>
        </div>
      ) : (
        <div className={cn('p-2.5 grid gap-2', viewMode === 'list' ? 'grid-cols-1' : 'grid-cols-7')}>
          {list.map((s, idx) => {
            const onPgm = s.id === programId, onPvw = s.id === previewId
            const Icon = SOURCE_ICON[s.type] ?? Video
            return (
              <div
                key={s.id}
                draggable
                onDragStart={e => { beginSourceDrag(e, s.id); setDragId(s.id) }}
                onDragEnd={() => { setDragId(null); setDropAt(null) }}
                onDragOver={e => {
                  if (!isSourceDrag(e) || dragId === s.id) return
                  e.preventDefault(); e.dataTransfer.dropEffect = 'move'
                  setDropAt(idx)
                }}
                onDragLeave={() => setDropAt(a => (a === idx ? null : a))}
                onDrop={e => {
                  if (!isSourceDrag(e)) return
                  e.preventDefault(); e.stopPropagation()
                  const dropped = readSourceDrag(e)
                  if (dropped && dropped !== s.id) reorderSource(dropped, idx)
                  setDragId(null); setDropAt(null)
                }}
                onClick={() => { if (s.hasVideo !== false) assignToPreview(s.id) }}
                onDoubleClick={() => { if (s.hasVideo !== false) assignToProgram(s.id) }}
                title={s.hasVideo === false ? 'Audio only — mix it on the Audio Mixer page'
                  : 'Click → Preview · Double-click → Program · Drag onto a monitor, a scene, or another card'}
                className={cn(
                  'rounded-lg overflow-hidden border bg-black/40 group cursor-pointer transition-colors relative',
                  viewMode === 'list' && 'flex items-center gap-3 pr-3',
                  onPgm ? 'border-red-500' : onPvw ? 'border-emerald-500' : 'border-white/[0.07] hover:border-purple-500/40',
                  dragId === s.id && 'opacity-40',
                  dropAt === idx && dragId !== s.id && 'ring-2 ring-[rgb(var(--accent))]',
                )}
              >
                <SourceVideo
                  id={s.id}
                  type={s.type}
                  label={s.label}
                  className={cn('aspect-video', viewMode === 'list' && 'w-40 shrink-0 rounded-l-lg overflow-hidden')}
                />
                {viewMode === 'list' && (
                  <div className="min-w-0 flex-1">
                    <p className="text-[12px] text-white/85 truncate font-medium">{s.label}</p>
                    <p className="text-[10px] text-white/35 capitalize">
                      {s.type}{s.hasVideo === false ? ' · audio only' : ''}
                    </p>
                  </div>
                )}
                {onPgm && <span className="absolute top-1 right-1 px-1 py-px rounded bg-red-600 text-[7px] font-bold text-white">PGM</span>}
                {onPvw && <span className="absolute top-1 right-1 px-1 py-px rounded bg-emerald-600 text-[7px] font-bold text-white">PVW</span>}
                {/* Media transport. Imported clips now start paused and
                    silent, so the operator cues them rather than having audio
                    hit the room the instant a file is added. */}
                {s.type === 'media' && (
                  <div
                    onClick={e => e.stopPropagation()}
                    className="absolute bottom-7 inset-x-1 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity"
                  >
                    <button
                      onClick={() => toggleMediaPlayback(s.id)}
                      title={s.playing ? 'Pause' : 'Play'}
                      className="w-5 h-5 rounded bg-black/70 flex items-center justify-center shrink-0"
                    >
                      {s.playing
                        ? <Pause size={9} className="text-white/85" />
                        : <Play size={9} className="text-white/85" />}
                    </button>
                    <button
                      onClick={() => setMediaMuted(s.id, !s.muted)}
                      title={s.muted ? 'Unmute' : 'Mute'}
                      className="w-5 h-5 rounded bg-black/70 flex items-center justify-center shrink-0"
                    >
                      <span className={cn('text-[7px] font-bold', s.muted ? 'text-red-400' : 'text-white/85')}>
                        {s.muted ? 'M' : '♪'}
                      </span>
                    </button>
                    <input
                      type="range" min={0} max={1} step={0.05}
                      value={s.volume ?? 1}
                      onChange={e => setMediaVolume(s.id, +e.target.value)}
                      title="Clip volume"
                      className="flex-1 h-1 accent-emerald-500 min-w-0"
                    />
                  </div>
                )}
                {/* Fit control — on every source that carries a picture. It
                    was limited to images and media on the assumption that
                    cameras and network sources are already frame-shaped, which
                    is wrong: an NDI sender at 1280x700 is not 16:9, and neither
                    is every webcam. */}
                {s.hasVideo && (
                  <button
                    onClick={e => {
                      e.stopPropagation()
                      // 'blur' sits next to 'contain' because it is the same choice —
                      // keep the whole frame — with the dead space filled.
                      const order: SourceFit[] = ['contain', 'blur', 'cover', 'fill']
                      const next = order[(order.indexOf(s.fit ?? 'contain') + 1) % order.length]
                      setSourceFit(s.id, next)
                    }}
                    title={`Fit: ${s.fit ?? 'contain'} — click to change`}
                    className="absolute top-1 left-8 h-5 px-1 rounded bg-black/70 opacity-0 group-hover:opacity-100 flex items-center gap-0.5 transition-opacity"
                  >
                    <Maximize2 size={9} className="text-white" />
                    <span className="text-[8px] font-bold uppercase text-white">{s.fit ?? 'contain'}</span>
                  </button>
                )}
                {/* Key, beside Fit, because both answer "how does this shot
                    meet the frame" and both are reached mid-setup. A camera
                    source gets it; a colour or a clock has no background to
                    remove. */}
                {/* A deck is useless if you cannot change slide without leaving
                    the switcher, so the controls live on the card itself.
                    Repainting the canvas moves the stream, so the deck stays
                    on air through a slide change. */}
                {s.type === 'presentation' && (() => {
                  const sp = s.spec as { pages?: number; page?: number } | undefined
                  const pages = sp?.pages ?? 1
                  const page = sp?.page ?? 1
                  return (
                    <div onClick={e => e.stopPropagation()}
                         className="absolute bottom-7 left-1 right-1 flex items-center justify-center gap-1
                                    rounded bg-black/70 px-1 py-0.5">
                      <button onClick={() => showSlide(s.id, page - 1)} disabled={page <= 1}
                              title="Previous slide"
                              className="rounded px-1 text-white/70 hover:bg-white/15 disabled:opacity-25">
                        <ChevronLeft size={11} />
                      </button>
                      <span className="text-[9px] font-mono text-white/70 tabular-nums">
                        {page} / {pages}
                      </span>
                      <button onClick={() => showSlide(s.id, page + 1)} disabled={page >= pages}
                              title="Next slide"
                              className="rounded px-1 text-white/70 hover:bg-white/15 disabled:opacity-25">
                        <ChevronRight size={11} />
                      </button>
                    </div>
                  )
                })()}

                <button
                  onClick={e => { e.stopPropagation(); setBrowseId(s.id) }}
                  onDoubleClick={e => e.stopPropagation()}
                  title={s.type === 'browser'
                    ? 'Open large — click, scroll and type in the page, with all its controls'
                    : 'Open large, with all its controls'}
                  className="absolute top-1 left-1 h-5 w-6 rounded flex items-center justify-center
                             bg-black/70 text-white transition-colors hover:bg-purple-600"
                ><ZoomIn size={12} /></button>

                {/* 'image' belongs here as much as a camera does: a still of a
                    presenter on a backdrop, or a logo on a flat colour, is
                    exactly what an operator wants to cut out. It was left off
                    the list, so an image source had no key button at all -
                    not the chroma key, and not the automatic remover, even
                    though an image is a stream like any other here and both
                    work on it unchanged. */}
                {s.hasVideo && (s.type === 'camera' || s.type === 'ndi' ||
                                s.type === 'network' || s.type === 'media' ||
                                s.type === 'screen' || s.type === 'guest' ||
                                s.type === 'browser' || s.type === 'image' ||
                                s.type === 'pattern') && (
                  <button
                    onClick={e => {
                      e.stopPropagation()
                      if (keyFor === s.id) { setKeyFor(null); return }
                      // Measured from the trigger, because the panel is drawn
                      // at the top of the document rather than inside the tile.
                      const r = e.currentTarget.getBoundingClientRect()
                      setKeyAt({ x: r.left, y: r.bottom + 4 })
                      setKeyFor(s.id)
                    }}
                    title="Remove the background — a green screen, or no screen at all"
                    className={cn(
                      'absolute top-1 right-1 h-5 px-1.5 rounded flex items-center gap-1 transition-opacity',
                      // Always visible. A control that only appears once
                      // the pointer is already over the tile is one nobody
                      // finds by looking, and this is the whole entrance to
                      // keying and virtual backgrounds.
                      s.chroma?.enabled || s.removeBackground
                        ? 'bg-emerald-600/80 opacity-100'
                        : 'bg-black/60 opacity-80 hover:opacity-100',
                    )}
                  >
                    <Wand2 size={11} className="text-white" />
                    <span className="text-[9px] font-bold uppercase text-white tracking-wide">
                      {viewMode === 'list' ? 'Background' : 'BG'}
                    </span>
                  </button>
                )}
                {/* Rendered into the document body, not into the tile.
                    The tile is `overflow-hidden` so it can clip the thumbnail
                    to its rounded corners — which also clipped this panel away
                    completely. It opened just below the tile's bottom edge, so
                    every pixel of it fell outside the clip and nothing appeared
                    on screen at all. The studio backdrops were in the DOM the
                    whole time and simply could not be seen. A portal escapes
                    the clip; the position comes from the trigger's rect. */}
                {keyFor === s.id && keyAt && createPortal(
                  <>
                    <div className="fixed inset-0 z-[90]" onClick={() => setKeyFor(null)} />
                    <div
                      className="fixed z-[91] w-56 rounded-lg bg-chrome border border-white/10 shadow-2xl p-2"
                      style={{
                        left: Math.min(keyAt.x, window.innerWidth - 240),
                        // Flip above the trigger when there is no room below,
                        // so a tile near the bottom of the screen still works.
                        top: Math.min(keyAt.y, Math.max(8, window.innerHeight - 380)),
                        maxHeight: 'calc(100vh - 24px)',
                        overflowY: 'auto',
                      }}
                      onClick={e => e.stopPropagation()}
                    >
                      <ChromaControl sourceId={s.id} />
                    </div>
                  </>,
                  document.body,
                )}
                <div className="px-1.5 py-1 bg-chrome flex items-center gap-1">
                  <Icon size={9} className="text-white/40 shrink-0" />
                  <span className="flex-1 text-[9.5px] font-medium text-white/90 truncate">{s.label}</span>
                  {/* In the bar rather than on the picture, where each new
                      badge was one more thing that could land on top of it. */}
                  <button
                    onClick={e => {
                      e.stopPropagation()
                      // On air, one press would take the picture off the stream.
                      if (onPgm && binArmed !== s.id) { setBinArmed(s.id); return }
                      setBinArmed(null); removeSource(s.id)
                    }}
                    onDoubleClick={e => e.stopPropagation()}
                    onBlur={() => setBinArmed(null)}
                    title={onPgm ? 'On air — press twice to remove' : 'Remove this source'}
                    className={cn('h-5 shrink-0 rounded px-1 flex items-center gap-1 text-[9px] font-bold transition-colors',
                      binArmed === s.id ? 'bg-red-600 text-white' : 'text-white/80 hover:bg-red-600 hover:text-white')}
                  ><Trash2 size={11} />{binArmed === s.id && 'Sure?'}</button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* A deck that could not be opened says why, and stays until dismissed.
          The usual cause is a .pptx on a machine with no converter, which is
          a thing the operator can fix in a minute by exporting to PDF - but
          only if they are told. */}
      {deckError && (
        <div className="mt-2 flex items-start gap-2 rounded border border-amber-400/30
                        bg-amber-400/[0.08] px-2.5 py-2">
          <AlertTriangle size={12} className="mt-0.5 shrink-0 text-amber-300" />
          <p className="flex-1 text-[10.5px] leading-relaxed text-white/75">{deckError}</p>
          <button onClick={() => setDeckError(null)} className="text-white/40 hover:text-white/80">
            <X size={11} />
          </button>
        </div>
      )}

      {/* Drawn from the panel rather than the tile: a portal at the top of
          the document, so it is not clipped by the rack's own scrolling. */}
      {browseId && (() => {
        const b = list.find(x => x.id === browseId)
        return b ? <SourcePanel source={b} onClose={closePanel} /> : null
      })()}

    </Panel>
  )
}

function AddItem({ icon: Icon, label, onClick, locked }: {
  icon: typeof Camera; label: string; onClick: () => void
  /** The reason this is unavailable, or null. Shown rather than hidden: a
      feature you cannot see is a product that looks smaller than it is. */
  locked?: string | null
}) {
  if (locked) {
    return (
      <button
        type="button"
        title={locked}
        onClick={() => { window.location.hash = '#/settings' }}
        className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[12px] text-white/30 hover:bg-white/[0.04] cursor-pointer"
      >
        <Icon size={13} className="text-white/20" />
        <span className="truncate">{label}</span>
        <Lock size={10} className="ml-auto shrink-0 text-amber-300/70" />
      </button>
    )
  }
  return (
    <button onClick={onClick} className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[12px] text-white/70 hover:bg-white/[0.06] hover:text-white">
      <Icon size={13} className="text-purple-300" /> {label}
    </button>
  )
}

function BackRow({ onClick }: { onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex items-center gap-1 text-[9px] text-white/40 hover:text-white/70 mb-1.5 px-1.5 py-1 transition-colors">
      <ChevronLeft size={10} /> Back
    </button>
  )
}

// ── NDI / Network connect form ──────────────────────────────────────────────
// Every protocol GloryCast can ingest, with the same copy the (previously
// unwired) SourceGrid component used — protocol-specific hint and placeholder
// so an operator knows exactly what to paste.

interface NdiSender { name: string; host?: string; address?: string; port?: number }

const NETWORK_PROTOCOLS: NetworkProtocol[] = ['ndi', 'rtmp', 'srt', 'hls', 'whep']

const PROTOCOL_META: Record<NetworkProtocol, { label: string; hint: string; placeholder: string }> = {
  ndi:  { label: 'NDI Source',    hint: 'Receive an NDI stream from a PTZ camera, encoder, or another machine on the LAN.', placeholder: 'NDI source name  e.g. STUDIO-PC (Channel 1)' },
  rtmp: { label: 'Stream URL',    hint: 'Relay an RTMP / SRT / HLS feed. HLS (.m3u8) and progressive MP4/WebM play directly.', placeholder: 'https://… .m3u8  ·  rtmp://…  ·  srt://…' },
  srt:  { label: 'SRT Source',    hint: 'Low-latency SRT feed from a compatible encoder.', placeholder: 'srt://HOST:port' },
  hls:  { label: 'HLS Source',    hint: 'HTTP Live Streaming playlist.', placeholder: 'https://… .m3u8' },
  whep: { label: 'WebRTC Source', hint: 'Sub-second WebRTC (WHEP) ingest.', placeholder: 'https://HOST/whep' },
}

function NetworkConnectForm({
  protocol, onCancel, onConnect,
}: {
  protocol: NetworkProtocol
  onCancel: () => void
  onConnect: (label: string, url: string) => void
}) {
  const meta = PROTOCOL_META[protocol]
  const [label, setLabel] = useState('')
  const [url, setUrl] = useState('')
  const [found, setFound] = useState<NdiSender[] | null>(null)
  const [scanning, setScanning] = useState(false)
  const [runtime, setRuntime] = useState<{ available: boolean; error?: string | null } | null>(null)

  // NDI senders advertise over mDNS, so they can be FOUND without the NDI
  // SDK. Receiving the pictures is what needs the runtime, and that is a
  // separate thing to say rather than a source that joins the rail and
  // never shows an image.
  const scan = async () => {
    const api = window.glorycast?.ndi
    if (!api) { setFound([]); return }
    setScanning(true)
    try {
      // Ask whether frames can actually be pulled, not merely whether a
      // runtime sits in the default install path. Plenty of machines have one
      // only because vMix or OBS bundled it, and those work perfectly well.
      const [senders, rt] = await Promise.all([api.discover(2500), api.receiveAvailable()])
      setFound(senders)
      setRuntime(rt)
    } catch { setFound([]) } finally { setScanning(false) }
  }

  useEffect(() => { if (protocol === 'ndi') void scan() }, [protocol])

  return (
    <div className="p-1.5 space-y-2">
      <BackRow onClick={onCancel} />
      <div>
        <p className="text-[11px] font-semibold text-white/85">{meta.label}</p>
        <p className="text-[9px] text-white/35 leading-snug mt-0.5">{meta.hint}</p>
      </div>

      {protocol === 'ndi' && (
        <div className="rounded-md border border-white/10 bg-well p-1.5 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[9px] font-bold text-white/45">
              ON THIS NETWORK{found ? ` (${found.length})` : ''}
            </span>
            <button
              onClick={scan} disabled={scanning}
              className="text-[9px] px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/15 text-white/60 disabled:opacity-40"
            >{scanning ? 'Scanning…' : 'Rescan'}</button>
          </div>

          {scanning && <p className="text-[9px] text-white/35">Listening for NDI senders…</p>}

          {!scanning && found?.length === 0 && (
            <p className="text-[9px] text-white/35 leading-snug">
              None found. NDI senders announce themselves over the local network —
              check the sender is running and on this subnet.
            </p>
          )}

          {!scanning && found?.map(f => (
            <button
              key={f.name}
              onClick={() => { setLabel(f.name); setUrl(f.name) }}
              className="w-full text-left px-1.5 py-1 rounded bg-white/[0.04] hover:bg-white/10 transition-colors"
            >
              <span className="block text-[10px] text-white/85 truncate">{f.name}</span>
              {(f.address || f.host) && (
                <span className="block text-[8.5px] font-mono text-white/35 truncate">
                  {f.address ?? f.host}{f.port ? `:${f.port}` : ''}
                </span>
              )}
            </button>
          ))}

          {runtime && !runtime.available && (found?.length ?? 0) > 0 && (
            <p className="text-[9px] text-amber-300/80 leading-snug border-t border-white/10 pt-1">
              {runtime.error ?? 'No NDI runtime on this machine'} — the senders above
              can be seen but not received. Installing NDI Tools fixes it.
            </p>
          )}
        </div>
      )}
      <input
        value={label} onChange={e => setLabel(e.target.value)}
        placeholder="Display name (optional)"
        className="w-full px-2 py-1.5 rounded-md bg-white/[0.05] border border-white/10 text-[10px] text-white/85 placeholder:text-white/25 focus:outline-none focus:border-purple-500/60"
      />
      <input
        value={url} onChange={e => setUrl(e.target.value)}
        placeholder={meta.placeholder}
        onKeyDown={e => { if (e.key === 'Enter') onConnect(label, url) }}
        className="w-full px-2 py-1.5 rounded-md bg-white/[0.05] border border-white/10 text-[10px] font-mono text-white/85 placeholder:text-white/25 focus:outline-none focus:border-purple-500/60"
      />
      <button
        onClick={() => onConnect(label, url)}
        className="w-full py-1.5 rounded-md bg-purple-600 hover:bg-purple-500 text-[10px] font-semibold text-white transition-colors"
      >
        {url.trim() ? 'Connect' : 'Add Slot'}
      </button>
    </div>
  )
}

// ── AI Assistant (wired to the real copilot) ───────────────────────────────

function AiAssistant({ onLive, onStage, liveRef, stageRef }: {
  onLive:  (g: Graphic) => void
  onStage: (g: Graphic) => void
  liveRef?: string
  stageRef?: string
}) {
  const transcript = useServiceStore(s => s.transcript)
  const detections = useServiceStore(s => s.detections)
  const aiListening = useServiceStore(s => s.aiListening)
  const setAiListening = useServiceStore(s => s.setAiListening)
  const scriptures = detections.filter(d => d.kind === 'scripture')

  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Graphic[]>([])
  const [ready, setReady] = useState(false)
  useEffect(() => {
    Promise.all(BUNDLED_TRANSLATIONS.map(t => loadTranslation(t).catch(() => null))).then(() => setReady(true))
  }, [])

  const runSearch = () => {
    const q = query.trim()
    if (!q) { setResults([]); return }
    const out: Graphic[] = []
    const ref = parseReference(q)
    if (ref) {
      for (const tx of BUNDLED_TRANSLATIONS) {
        const t = getVerseText(tx, ref.book, ref.chapter, ref.verse)
        if (t) { out.push({ ref: `${ref.book} ${ref.chapter}:${ref.verse}`, text: t, translation: tx }); break }
      }
    }
    if (out.length === 0) {
      for (const h of searchBibleMerged([...BUNDLED_TRANSLATIONS], q, { limit: 12 })) {
        out.push({ ref: `${h.book} ${h.chapter}:${h.verse}`, text: h.text, translation: h.tx })
      }
    }
    setResults(out)
  }

  const Card = ({ g, conf }: { g: Graphic; conf?: number }) => {
    const isLive = liveRef === g.ref, isStage = stageRef === g.ref
    return (
      <div className={cn('rounded-lg border p-2.5', isLive ? 'border-red-500/40 bg-red-600/[0.08]' : 'border-purple-500/20 bg-purple-600/[0.07]')}>
        <div className="flex items-center gap-1.5 mb-1">
          <BookOpen size={11} className="text-purple-300 shrink-0" />
          <span className="text-[12px] font-bold text-purple-200 truncate">{g.ref}</span>
          {g.translation && <span className="text-[8.5px] text-white/30">{g.translation}</span>}
          {conf != null && <span className="ml-auto text-[8px] font-mono text-emerald-400/70">{Math.round(conf * 100)}%</span>}
        </div>
        <p className="text-[10.5px] text-white/55 leading-snug line-clamp-2 mb-2">{g.text}</p>
        <div className="grid grid-cols-2 gap-1.5">
          <button onClick={() => onLive(g)}
            className={cn('flex items-center justify-center gap-1 py-1 rounded-md text-[10px] font-semibold transition-colors',
              isLive ? 'bg-red-600 text-white' : 'bg-red-600/20 text-red-300 hover:bg-red-600/40')}>
            <Circle size={7} className={isLive ? 'fill-white' : 'fill-red-400'} /> {isLive ? 'On Air' : 'Go Live'}
          </button>
          <button onClick={() => onStage(g)}
            className={cn('flex items-center justify-center gap-1 py-1 rounded-md text-[10px] font-semibold transition-colors',
              isStage ? 'bg-cyan-600 text-white' : 'bg-cyan-600/20 text-cyan-300 hover:bg-cyan-600/40')}>
            <MonitorSmartphone size={10} /> {isStage ? 'In-House' : 'Stage'}
          </button>
        </div>
      </div>
    )
  }

  return (
    <Panel className="h-full">
      <div className="flex items-center gap-2 px-3 h-9 border-b border-white/[0.05]">
        <Brain size={15} className="text-purple-400" />
        <span className="text-[12px] font-semibold tracking-wide text-white/75 uppercase">Bible</span>
        <button
          onClick={() => setAiListening(!aiListening)}
          title={aiListening ? 'Click to stop voice detection' : 'Click to start voice detection'}
          className="ml-auto"
        >
          <AsrEngineBadge size="sm" accent="purple" />
        </button>
      </div>
      <div className="flex flex-col h-[calc(100%-2.25rem)]">
        {/* Manual lookup — always works offline from bundled KJV + WEB */}
        <div className="p-3 pb-2 shrink-0">
          <div className="flex items-center gap-1.5">
            <input
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && runSearch()}
              placeholder={ready ? 'Reference or quote… e.g. John 3:16' : 'Loading Bible…'}
              disabled={!ready}
              className="flex-1 bg-white/[0.05] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-[11px] text-white/85 placeholder:text-white/25 outline-none focus:border-purple-500/40"
            />
            <button onClick={runSearch} disabled={!ready} className="w-8 h-8 rounded-lg bg-purple-600 hover:bg-purple-500 disabled:opacity-40 flex items-center justify-center shrink-0">
              <BookOpen size={14} className="text-white" />
            </button>
          </div>
          {transcript && aiListening && <p className="text-[9px] text-white/30 italic mt-1.5 line-clamp-1">heard: …{transcript.slice(-90)}</p>}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-3 space-y-2">
          {results.length > 0 && (
            <>
              <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-white/55">
                <span className="flex items-center gap-1"><BookOpen size={10} className="text-purple-300" /> Results</span>
                <button onClick={() => { setResults([]); setQuery('') }} className="text-white/55 hover:text-white/80 normal-case">clear</button>
              </div>
              {results.map((g, i) => <Card key={`r${i}`} g={g} />)}
            </>
          )}

          {scriptures.length > 0 && (
            <>
              <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-white/55 pt-1">
                <Sparkles size={10} className="text-emerald-400" /> Voice-detected
              </div>
              {scriptures.map(d => <Card key={d.id} g={{ ref: d.reference, text: d.text, translation: d.subtitle }} conf={d.confidence} />)}
            </>
          )}

          {results.length === 0 && scriptures.length === 0 && (
            <div className="text-center py-8 text-white/25">
              <BookOpen size={24} className="mx-auto mb-2 opacity-30" />
              <p className="text-[11px]">Search a verse to project</p>
              <p className="text-[9.5px] text-white/15 mt-0.5">Type a reference or a remembered line</p>
            </div>
          )}
        </div>
      </div>
    </Panel>
  )
}

// ── Stage display panel (with working sermon timer) ────────────────────────

const STAGE_TABS = ['NEXT', 'NOTES', 'ANNOUNCEMENTS', 'TIMER']

function StagePanel({ graphic, clearGraphic }: { graphic: Graphic | null; clearGraphic: () => void }) {
  const [tab, setTab] = useState(0)
  const [secs, setSecs] = useState(5 * 60)
  const [running, setRunning] = useState(false)
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => setSecs(s => (s <= 0 ? (clearInterval(t), 0) : s - 1)), 1000)
    return () => clearInterval(t)
  }, [running])

  return (
    <Panel className="h-full">
      <div className="flex items-center gap-2 px-3 h-9 border-b border-white/[0.05]">
        <MonitorSmartphone size={15} className="text-cyan-400" />
        <span className="text-[12px] font-semibold tracking-wide text-white/75 uppercase">Stage Display</span>
        <span className="text-[10px] text-white/55">(In-House)</span>
        {graphic && <button onClick={clearGraphic} title="Clear stage" className="ml-auto"><X size={13} className="text-white/40 hover:text-white/80" /></button>}
      </div>
      <div className="p-3 space-y-3">
        {graphic ? (
          <div className="relative overflow-hidden rounded-lg aspect-video p-4 flex flex-col justify-center bg-gradient-to-br from-indigo-900 via-purple-900 to-slate-950">
            <div className="absolute inset-0 bg-gradient-to-t from-black/60 to-transparent" />
            <div className="relative z-10">
              <div className="text-2xl font-bold text-white drop-shadow">{graphic.ref}{graphic.translation && <span className="text-[11px] font-medium text-cyan-200/70 ml-2">{graphic.translation}</span>}</div>
              <p className="text-[12px] text-white/85 leading-snug mt-1.5 drop-shadow">{graphic.text}</p>
            </div>
          </div>
        ) : (
          <div className="relative overflow-hidden rounded-lg aspect-video flex flex-col items-center justify-center bg-gradient-to-br from-slate-900 to-black text-white/30">
            <MonitorSmartphone size={26} className="mb-2 opacity-40" />
            <p className="text-[11px]">Stage display ready</p>
            <p className="text-[9px] text-white/15 mt-0.5">Push a verse from Bible AI → Stage</p>
          </div>
        )}

        <div className="flex items-center gap-1 border-b border-white/[0.06]">
          {STAGE_TABS.map((t, i) => (
            <button
              key={t}
              onClick={() => setTab(i)}
              className={cn(
                'px-2 py-1.5 text-[10px] font-semibold tracking-wide transition-colors border-b-2 -mb-px',
                tab === i ? 'text-purple-300 border-purple-400' : 'text-white/40 border-transparent hover:text-white/70',
              )}
            >{t}</button>
          ))}
        </div>

        {tab === 0 && (
          <div className="rounded-lg bg-well border border-white/[0.06] p-3 text-[11px] text-white/40 leading-relaxed">
            {graphic ? <>Currently on stage: <span className="text-white/70 font-medium">{graphic.ref}</span></> : 'Nothing queued. Push a detected verse to In-House.'}
          </div>
        )}
        {tab === 1 && (
          <textarea placeholder="Type stage notes for the speaker…" className="w-full h-20 rounded-lg bg-well border border-white/[0.06] p-3 text-[11px] text-white/70 placeholder:text-white/25 outline-none resize-none focus:border-cyan-500/30" />
        )}
        {tab === 2 && (
          <textarea placeholder="Type an announcement to show on stage…" className="w-full h-20 rounded-lg bg-well border border-white/[0.06] p-3 text-[11px] text-white/70 placeholder:text-white/25 outline-none resize-none focus:border-cyan-500/30" />
        )}
        {tab === 3 && (
          <div className="rounded-lg bg-well border border-white/[0.06] p-3 flex flex-col items-center justify-center">
            <div className={cn('text-3xl font-bold font-mono tabular-nums', secs === 0 ? 'text-red-400' : 'text-white')}>{fmtMS(secs)}</div>
            <div className="text-[10px] text-white/40 mt-1">Segment Timer</div>
            <div className="flex items-center gap-2 mt-3">
              <button onClick={() => setRunning(r => !r)} className={cn('w-8 h-8 rounded-lg flex items-center justify-center', running ? 'bg-amber-600/80 hover:bg-amber-600' : 'bg-emerald-600/80 hover:bg-emerald-600')}>
                {running ? <Pause size={13} className="text-white" /> : <Play size={13} className="fill-white text-white ml-0.5" />}
              </button>
              <button onClick={() => { setRunning(false); setSecs(5 * 60) }} className="w-8 h-8 rounded-lg bg-white/[0.08] hover:bg-white/15 flex items-center justify-center"><RotateCw size={13} className="text-white/70" /></button>
              <button onClick={() => setSecs(s => s + 60)} className="w-8 h-8 rounded-lg bg-white/[0.08] hover:bg-white/15 flex items-center justify-center text-[10px] font-bold text-white/70">+1m</button>
            </div>
          </div>
        )}
      </div>
    </Panel>
  )
}

// ── Bottom deck ────────────────────────────────────────────────────────────

// Audio switcher + multi-view + streaming. (Chat/polls/quiz live on Webinar.)
function BottomDeck({ streaming, setStreaming }: { streaming: boolean; setStreaming: (v: boolean) => void }) {
  return (
    <div className="grid grid-cols-12 gap-3">
      <div className="col-span-6"><AudioMixer /></div>
      <div className="col-span-3"><StreamingPanel streaming={streaming} setStreaming={setStreaming} /></div>
      <div className="col-span-3"><MultiView /></div>
    </div>
  )
}

// ── Audio mixer (real input devices + master) ──────────────────────────────


function AudioMixer() {
  const sources = useMediaEngine(s => s.sources)
  const [strips, setStrips] = useState<ReturnType<NonNullable<ReturnType<typeof getAudioMixer>>['getChannels']>>([])
  const [master, setMaster] = useState(1)
  const [levels, setLevels] = useState<Record<string, number>>({})
  const raf = useRef(0)

  // Register any source carrying audio, then mirror the engine's own state.
  // This strip previously invented its channels from the enumerated device
  // list and wrote every fader into local React state, so it showed inputs
  // that were never opened and nothing it did affected the audio at all.
  useEffect(() => {
    const mixer = getAudioMixer()
    if (!mixer) return
    syncMixerChannels()
    setStrips(mixer.getChannels())
  }, [sources])

  useEffect(() => {
    const tick = () => {
      const mixer = getAudioMixer()
      if (mixer) {
        const next: Record<string, number> = {}
        for (const [id, l] of Object.entries(mixer.readLevels())) next[id] = l.peak
        next.__master = mixer.readMasterLevels().peak
        setLevels(next)
      }
      raf.current = requestAnimationFrame(tick)
    }
    raf.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf.current)
  }, [])

  /** A context created before a user gesture is suspended, and silent. */
  const ensureRunning = () => {
    const m = getAudioMixer()
    if (m && !m.running) void Promise.resolve(m.resume()).catch(() => {})
  }

  const mixer = getAudioMixer()
  const sync = () => setStrips(getAudioMixer()?.getChannels() ?? [])

  const dbOf = (gain: number) => gain <= 0.001 ? '-∞' : (20 * Math.log10(gain)).toFixed(1)

  return (
    <Panel title="Audio Mixer" className="h-[230px]">
      <div className="flex gap-1.5 p-3 h-full overflow-x-auto">
        {/* Empty slots, as on the Audio Mixer page: the desk keeps its shape
            from launch instead of being replaced by a card, so the master is
            always reachable and the panel never changes layout mid-service. */}
        {strips.length === 0 && Array.from({ length: 6 }, (_, i) => (
          <div key={'slot' + i}
            aria-hidden
            className="shrink-0 w-[58px] rounded-lg border border-dashed border-white/[0.07] bg-white/[0.012] flex flex-col items-center justify-center gap-1">
            <Mic size={13} className="text-white/[0.09]" />
            <span className="text-[7px] uppercase tracking-wider text-white/[0.16]">Empty</span>
          </div>
        ))}
        {[...strips, null].map((ch) => {
          const isMaster = ch === null
          const id = ch?.id ?? '__master'
          const gain = isMaster ? master : ch!.gain
          // dBFS, floored at -60 — not a linear amplitude.
          const level = levels[id] ?? -60
          return (
          <div key={id} className={cn('flex flex-col items-center gap-1 px-1.5 py-1 rounded-lg shrink-0 w-[58px]',
            isMaster ? 'bg-purple-600/10 border border-purple-500/25' : 'bg-white/[0.02]')}>
            <div className="text-center leading-tight w-full min-w-0">
              <div title={isMaster ? 'Master' : ch!.label} className="text-[10px] font-semibold text-white/80 truncate">
                {isMaster ? 'Master' : ch!.label}
              </div>
              <div className="text-[8px] text-white/55 truncate">{isMaster ? 'Output' : 'Input'}</div>
            </div>

            {/* Pan. Master has no pan — it is the bus everything sums into. */}
            {isMaster ? <div className="h-[46px]" /> : (
              <Knob
                label="Pan"
                value={ch!.pan}
                min={-1} max={1} defaultValue={0}
                size={30} color="#22d3ee" bipolar
                display={ch!.pan === 0 ? 'C'
                  : ch!.pan < 0 ? `L${Math.round(-ch!.pan * 100)}`
                  : `R${Math.round(ch!.pan * 100)}`}
                onChange={v => { ensureRunning(); mixer?.setPan(ch!.id, v); sync() }}
              />
            )}

            {/* Rules off the switching from the level, as on the desk. */}
            <div className="w-full h-px bg-amber-500/30 mt-0.5" />

            <div className="flex items-end gap-1 h-[78px] mt-1">
              {/* The same fader as the Audio Mixer page, so a hand trained on
                  one works on the other — a range input moved in a straight
                  line while the desk's throw is in dB, which meant the two
                  panels disagreed about where unity was. The printed scale is
                  off at this height: the numbers would collide. */}
              <Fader
                gain={gain}
                height={78}
                scale={false}
                tone={isMaster ? 'red' : 'grey'}
                onChange={v => {
                  ensureRunning()
                  if (isMaster) { mixer?.setMasterGain(v); setMaster(v) }
                  else { mixer?.setGain(ch!.id, v); sync() }
                }}
              />
              {/* Real signal level, not the fader position — the old meter
                  mirrored the slider, so it moved whether or not audio flowed. */}
              <Meter db={level} height={78} width={8} stereo={isMaster} />
            </div>

            <div className="text-[8px] font-mono text-white/60">{dbOf(gain)}</div>

            <div className="flex gap-1">
              {isMaster ? <div className="h-4" /> : (
                <>
                  <button
                    onClick={() => { ensureRunning(); mixer?.setMuted(ch!.id, !ch!.muted); sync() }}
                    className={cn('w-4 h-4 rounded-[3px] text-[7px] font-bold', ch!.muted ? 'bg-red-600 text-white' : 'bg-white/[0.06] text-white/60 hover:bg-white/15')}
                  >M</button>
                  <button
                    onClick={() => { ensureRunning(); mixer?.setSoloed(ch!.id, !ch!.soloed); sync() }}
                    className={cn('w-4 h-4 rounded-[3px] text-[7px] font-bold', ch!.soloed ? 'bg-yellow-500 text-black' : 'bg-white/[0.06] text-white/60 hover:bg-white/15')}
                  >S</button>
                </>
              )}
            </div>
          </div>
        )})}
      </div>
    </Panel>
  )
}

// ── Streaming destinations — the producer chooses what goes live ───────────

function StreamingPanel({ streaming: _streaming, setStreaming }: { streaming: boolean; setStreaming: (v: boolean) => void }) {
  const destinations    = useAppStore(s => s.destinations)
  const setDestinations = useAppStore(s => s.setDestinations)
  const stream = useStreamController()

  const enabled = destinations.filter(d => d.enabled).length
  const live    = stream.state === 'live' || stream.state === 'starting'

  // Keep the page's local flag in step with the real encoder state.
  useEffect(() => { setStreaming(live) }, [live, setStreaming])

  const toggle = (id: string) => setDestinations(
    destinations.map(d => d.id === id ? { ...d, enabled: !d.enabled } : d),
  )

  const rec = useRecorder()
  const goLive = () => { void (live ? stream.stop() : stream.start()) }

  const blocked = stream.encoderAvailable === false

  // Dropped frames are cumulative, so the grade needs the change between
  // readings: 40 frames lost in the first minute of a two-hour service is
  // history, 40 lost since the last reading is happening now.
  const lastDropped = useRef(0)
  const [sinceLast, setSinceLast] = useState(0)
  useEffect(() => {
    const d = stream.stats?.dropped ?? 0
    setSinceLast(Math.max(0, d - lastDropped.current))
    lastDropped.current = d
  }, [stream.stats])

  const health = gradeStream(stream.stats, sinceLast)

  return (
    <Panel
      title="Streaming"
      right={
        health ? (
          <span
            title={health.detail}
            className={cn('flex items-center gap-1.5 rounded-full border px-2 py-[3px] text-[10px] font-semibold tracking-wide', health.pill, health.tone)}
          >
            <span className={cn('w-1.5 h-1.5 rounded-full bg-current', health.grade !== 'clean' && 'animate-pulse')} />
            {health.label}
            <span className="font-normal opacity-60 tabular-nums">{stream.stats?.bitrate}</span>
          </span>
        ) : (
          <span className="text-[10px] text-white/40 tabular-nums">{enabled} selected</span>
        )
      }
      className="h-[230px]"
    >
      <div className="flex flex-col h-full p-3 gap-2">
        <div className="flex-1 space-y-1.5 overflow-y-auto">
          {destinations.map((d) => {
            const configured = Boolean(d.rtmpUrl?.trim() && d.streamKey?.trim())
            return (
              <button
                key={d.id}
                onClick={() => toggle(d.id)}
                disabled={live}
                title={configured ? d.name : 'No stream key — set one in Settings → Streaming'}
                className={cn('w-full flex items-center gap-2 px-2 py-1.5 rounded-lg border transition-colors',
                  d.enabled ? 'bg-emerald-600/10 border-emerald-500/25' : 'bg-white/[0.02] border-white/[0.05] hover:bg-white/[0.04]',
                  live && 'opacity-70 cursor-not-allowed')}
              >
                <span className="w-5 h-5 rounded flex items-center justify-center text-[8px] font-bold text-white bg-white/15">
                  {d.name.charAt(0)}
                </span>
                <span className="text-[11px] text-white/70 flex-1 truncate text-left">{d.name}</span>

                {!configured && (
                  <span className="text-[8px] font-semibold text-amber-400/80 shrink-0">NO KEY</span>
                )}

                {live && d.enabled
                  ? <span className="flex items-center gap-1 text-[8px] font-bold text-red-400"><Circle size={5} className="fill-red-500 text-red-500 live-dot" /> LIVE</span>
                  : <span className={cn('w-7 h-3.5 rounded-full relative transition-colors shrink-0', d.enabled ? 'bg-emerald-500/80' : 'bg-white/15')}>
                      <span className={cn('absolute top-0.5 w-2.5 h-2.5 rounded-full bg-white transition-all', d.enabled ? 'left-3.5' : 'left-0.5')} />
                    </span>}
              </button>
            )
          })}
        </div>

        {/* Not a failure: the encode is fine, it is just lower than the
            picture deserves because a platform on this feed caps it. Said
            plainly, or an operator sees a soft stream and blames the app. */}
        {stream.notice && !stream.error && (
          <p className="text-[10px] leading-snug text-sky-300/85 line-clamp-2">{stream.notice}</p>
        )}
        {stream.error && (
          <p className="text-[10px] leading-snug text-red-400/90 line-clamp-2">{stream.error}</p>
        )}
        {blocked && !stream.error && stream.unavailableReason && (
          <p className="text-[10px] leading-snug text-amber-400/80">
            {stream.unavailableReason}
          </p>
        )}

        <button
          onClick={goLive}
          disabled={blocked || (!live && enabled === 0) || stream.state === 'stopping'}
          className={cn('w-full py-2 rounded-lg text-[12px] font-bold tracking-wide transition-colors flex items-center justify-center gap-2',
            live ? 'bg-red-600 text-white hover:bg-red-500'
              : !blocked && enabled > 0 ? 'bg-emerald-600 text-white hover:bg-emerald-500'
              : 'bg-white/[0.05] text-white/25 cursor-not-allowed')}
        >
          {stream.state === 'starting' ? 'Connecting…'
            : stream.state === 'stopping' ? 'Stopping…'
            : live ? <><Circle size={9} className="fill-white" /> Stop Stream</>
            : <><Radio size={13} /> Go Live{enabled > 0 ? ` · ${enabled}` : ''}</>}
        </button>

        {/* A stream that connects and then delivers nothing used to look
            identical to one that is simply slow to start: "Connecting…" and
            no more, for the whole service. FFmpeg always explains itself, so
            after a few seconds show what it actually said. */}
        <StuckDiagnostics active={stream.state === 'starting'} />


        {/* Recording is not a mode of streaming. Most recordings are made
            with nothing going out at all, and the decision to keep a copy is
            usually taken after the thing has started — so this is a separate
            button on its own encoder feed, and pressing it can never disturb
            a broadcast in progress. */}
        <button
          onClick={() => void (rec.isRecording ? rec.stop() : rec.start())}
          className={cn('w-full py-1.5 rounded-lg text-[11px] font-semibold tracking-wide transition-colors flex items-center justify-center gap-2',
            rec.isRecording
              ? 'bg-red-600/20 border border-red-500/50 text-red-200 hover:bg-red-600/30'
              : 'bg-white/[0.05] border border-white/10 text-white/60 hover:bg-white/[0.09] hover:text-white/85')}
        >
          <Circle size={8} className={rec.isRecording ? 'fill-red-400 text-red-400 live-dot' : 'fill-white/40 text-white/40'} />
          {rec.isRecording
            ? <>Recording · {Math.floor(rec.elapsed / 60)}:{String(Math.floor(rec.elapsed % 60)).padStart(2, '0')}</>
            : 'Record'}
        </button>

        {rec.error && (
          <p className="text-[9.5px] text-red-300/80 leading-snug">{rec.error}</p>
        )}
        {!rec.isRecording && rec.path && !rec.error && (
          <button onClick={rec.reveal}
            className="w-full text-[9.5px] text-white/35 hover:text-white/70 transition-colors text-center">
            Saved · show in folder
          </button>
        )}
      </div>
    </Panel>
  )
}

// ── Multi-view (real sources) ──────────────────────────────────────────────

function MultiView() {
  const sources = useMediaEngine(s => s.sources)
  const previewId = useMediaEngine(s => s.previewId)
  const programId = useMediaEngine(s => s.programId)
  const assignToPreview = useMediaEngine(s => s.assignToPreview)
  const slots = Array.from({ length: 8 }, (_, i) => sources[i] ?? null)

  return (
    <Panel title="Multi-View" right={<span className="text-[10px] text-white/55">8 Views</span>} className="h-[230px]">
      <div className="grid grid-cols-4 grid-rows-2 gap-1.5 p-2.5 h-full">
        {slots.map((s, i) => (
          <div
            key={s?.id ?? i}
            onClick={() => s && assignToPreview(s.id)}
            className={cn('relative rounded-md overflow-hidden border cursor-pointer',
              s?.id === programId ? 'border-red-500 ring-1 ring-red-500/50' : s?.id === previewId ? 'border-emerald-500 ring-1 ring-emerald-400/50' : 'border-white/10')}
          >
            {s
              ? <SourceVideo id={s.id} type={s.type} label={s.label} className="w-full h-full" />
              : <div className="w-full h-full bg-white/[0.02] flex items-center justify-center text-[8px] text-white/20">Empty</div>}
            {s && <span className="absolute bottom-0.5 left-1 text-[8px] font-medium text-white/80 drop-shadow truncate max-w-[90%]">{i + 1} {s.label}</span>}
          </div>
        ))}
      </div>
    </Panel>
  )
}

// ── Bottom status bar ──────────────────────────────────────────────────────

