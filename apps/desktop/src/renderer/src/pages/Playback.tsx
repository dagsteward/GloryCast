import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ChevronDown, ChevronUp, Eye, EyeOff, ListVideo, Pause, Play,
  Plus, Repeat, SkipBack, SkipForward, Square, Trash2, Volume2, VolumeX,
} from 'lucide-react'
import { useMediaEngine, getMediaElement } from '../hooks/useMediaEngine'
import { usePlaylistStore, type PlaylistItem, type PlaylistMode } from '../stores/playlistStore'
import { assetUrl } from './MediaLibrary'
import { cn } from '../lib/utils'
import { useFormatStore } from '../stores/formatStore'
import { FormatPicker } from '../components/production/FormatPicker'

const MODES: { value: PlaylistMode; label: string; hint: string }[] = [
  { value: 'manual', label: 'Manual', hint: 'Stop at the end of each clip and wait for you' },
  { value: 'auto',   label: 'Auto',   hint: 'Roll straight into the next clip' },
  { value: 'loop',   label: 'Loop',   hint: 'Auto-advance, and start again at the top' },
]

const fmt = (s: number): string => {
  if (!Number.isFinite(s) || s < 0) return '--:--'
  const m = Math.floor(s / 60)
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`
}

export function PlaybackPage() {
  const items     = usePlaylistStore(s => s.items)
  const currentId = usePlaylistStore(s => s.currentId)
  const mode      = usePlaylistStore(s => s.mode)
  const pl        = usePlaylistStore

  const addLibraryAsset    = useMediaEngine(s => s.addLibraryAsset)
  const removeSource       = useMediaEngine(s => s.removeSource)
  const toggleMediaPlayback= useMediaEngine(s => s.toggleMediaPlayback)
  const seekMedia          = useMediaEngine(s => s.seekMedia)
  const setMediaVolume     = useMediaEngine(s => s.setMediaVolume)
  const setMediaMuted      = useMediaEngine(s => s.setMediaMuted)
  const setMediaLoop       = useMediaEngine(s => s.setMediaLoop)
  const setPlaying         = useMediaEngine(s => s.setMediaPlaying)
  const assignToPreview    = useMediaEngine(s => s.assignToPreview)
  const sources            = useMediaEngine(s => s.sources)

  // The engine source id for the item on the player. One clip is built at a
  // time; the previous is torn down, so a long playlist never holds more
  // than one decoder open.
  const [sourceId, setSourceId] = useState<string | null>(null)
  const sourceIdRef = useRef<string | null>(null)
  sourceIdRef.current = sourceId

  const source = sources.find(s => s.id === sourceId)
  const [pos, setPos] = useState(0)
  const [dur, setDur] = useState(0)
  const [vol, setVol] = useState(1)

  const current = items.find(i => i.id === currentId) ?? null
  const outputRatio = useFormatStore(s => s.format.ratio)

  // ── Load an item onto the player ───────────────────────────────────────
  const load = useCallback((item: PlaylistItem | null, autoplay: boolean) => {
    const prev = sourceIdRef.current
    if (prev) removeSource(prev)

    if (!item) { setSourceId(null); pl.getState().setCurrent(null); return }

    const id = addLibraryAsset(item.url, item.name, item.kind)
    // Sources are built looping, which suits a clip dropped on the rail as a
    // background but is wrong in a playlist: a looping element never fires
    // 'ended', so the run would sit on item one forever. Looping belongs to
    // the list, not the clip — that is what Loop mode is.
    setMediaLoop(id, false)
    setSourceId(id)
    pl.getState().setCurrent(item.id)
    setPos(0); setDur(item.duration ?? 0)

    // Clips are built paused and silent on purpose, so nothing reaches air
    // by surprise. Playout has to ask.
    if (autoplay) {
      // One frame, so the element exists before it is told to play.
      requestAnimationFrame(() => toggleMediaPlayback(id))
    }
  }, [addLibraryAsset, removeSource, toggleMediaPlayback, setMediaLoop, pl])

  // Tear the clip down when the page goes away, or it keeps decoding.
  useEffect(() => () => { if (sourceIdRef.current) removeSource(sourceIdRef.current) }, [removeSource])

  // ── Transport clock and end-of-clip ────────────────────────────────────
  useEffect(() => {
    if (!sourceId) return
    let raf = 0
    const tick = () => {
      const el = getMediaElement(sourceId)
      if (el) {
        setPos(el.currentTime)
        if (Number.isFinite(el.duration) && el.duration > 0) {
          setDur(el.duration)
          if (currentId) pl.getState().setDuration(currentId, el.duration)
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [sourceId, currentId, pl])

  useEffect(() => {
    const el = getMediaElement(sourceId)
    if (!el) return
    const onEnded = () => {
      // The element stops on its own, but the store's playing flag is only
      // written by the transport, so the button would still read Pause on a
      // clip that has finished — a producer would read that as still
      // rolling. Put it back to Play.
      if (sourceId) setPlaying(sourceId, false)

      // Manual stops and waits — a producer decides when the next thing goes
      // out. Auto and loop roll on.
      if (mode === 'manual') return
      const next = pl.getState().nextOf(currentId)
      if (next) load(next, true)
    }
    el.addEventListener('ended', onEnded)
    return () => el.removeEventListener('ended', onEnded)
  }, [sourceId, currentId, mode, load, setPlaying, pl])

  // ── Adding from the library ────────────────────────────────────────────
  const [adding, setAdding] = useState(false)
  // Adding nothing has to say so. A button that completes and changes
  // nothing is the worst kind of broken: it looks like it worked.
  const [note, setNote] = useState<string | null>(null)
  useEffect(() => {
    if (!note) return
    const t = setTimeout(() => setNote(null), 4000)
    return () => clearTimeout(t)
  }, [note])

  const addFromLibrary = async () => {
    const bridge = window.glorycast?.media
    if (!bridge) { setNote('The Media Library needs the desktop app.'); return }
    setAdding(true)
    try {
      const assets = await bridge.list()
      const usable = assets.filter(a => !a.missing && a.kind !== 'image')
      if (usable.length === 0) {
        setNote(assets.length === 0
          ? 'The Media Library is empty. Add files to it first.'
          : 'No playable clips in the library — it holds only stills, or the files are missing.')
        return
      }
      pl.getState().add(usable.map(a => ({
        url: assetUrl(a.filePath),
        name: a.name,
        kind: a.kind as 'video' | 'audio',
      })))
      setNote(`Added ${usable.length} clip${usable.length === 1 ? '' : 's'}.`)
    } catch (err) {
      setNote(`Could not read the library: ${err instanceof Error ? err.message : 'unknown error'}`)
    } finally { setAdding(false) }
  }

  const fileInput = useRef<HTMLInputElement>(null)
  const addFiles = (files: FileList | File[] | null) => {
    const all = files ? [...files] : []
    if (all.length === 0) return
    // Trust the extension as well as the MIME type: a dragged file often
    // arrives with an empty type, and .mkv and .mov are frequently blank.
    const playable = all.filter(f =>
      f.type.startsWith('video/') || f.type.startsWith('audio/') ||
      /\.(mp4|mov|mkv|webm|avi|m4v|mp3|wav|m4a|aac|flac|ogg)$/i.test(f.name))
    if (playable.length === 0) {
      setNote(all.length === 1
        ? `${all[0].name} is not a clip GloryCast can play.`
        : 'None of those are clips GloryCast can play.')
      return
    }
    pl.getState().add(playable.map(f => ({
      url: URL.createObjectURL(f),
      name: f.name,
      kind: (f.type.startsWith('audio/') || /\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(f.name))
        ? 'audio' as const : 'video' as const,
    })))
    if (playable.length < all.length) {
      setNote(`Added ${playable.length}; skipped ${all.length - playable.length} that are not clips.`)
    }
  }

  // Dropping files on the list is the obvious thing to try, and the empty
  // state invites it. A counter rather than a flag: dragging over a child
  // fires leave on the parent, and a flag would flicker the highlight off.
  const [dragDepth, setDragDepth] = useState(0)
  const dropProps = {
    onDragEnter: (e: React.DragEvent) => { e.preventDefault(); setDragDepth(d => d + 1) },
    onDragLeave: (e: React.DragEvent) => { e.preventDefault(); setDragDepth(d => Math.max(0, d - 1)) },
    onDragOver:  (e: React.DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      setDragDepth(0)
      addFiles(e.dataTransfer.files)
    },
  }

  const playing = !!source?.playing
  const canPrev = !!pl.getState().prevOf(currentId)
  const canNext = !!pl.getState().nextOf(currentId)

  return (
    <div className="h-full flex flex-col bg-app">
      <header className="px-6 pt-5 pb-4 flex items-start justify-between gap-4">
        <div>
        <h1 className="text-[22px] font-bold text-white/95">Playback</h1>
        <p className="text-[12.5px] text-white/45 mt-1 max-w-2xl">
          A run of clips, cued in order and played out to preview. One decoder
          at a time, so the list can be as long as the service needs.
        </p>
        </div>
        <FormatPicker />
      </header>

      <div className="flex-1 min-h-0 px-6 pb-6 grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_380px] gap-4">
        {/* ── Player ─────────────────────────────────────────────────── */}
        <section className="min-w-0 min-h-0 flex flex-col gap-3">
          {/* flex-1 rather than a fixed aspect ratio: the surrounding layout
              clips instead of scrolling, so a monitor that grew with the
              window would push the transport and the playlist's own buttons
              off the bottom of a short screen with no way to reach them. The
              picture is letterboxed to fit whatever room is left. */}
          <div className="relative flex-1 min-h-[120px] rounded-xl overflow-hidden bg-black border border-white/[0.08] flex items-center justify-center">
            {/* The clip is letterboxed inside the programme's own shape, so
                what is seen here is what a take would put out — a 16:9 clip
                in a vertical show has bars, and that is the point. */}
            <div className="relative h-full" style={{ aspectRatio: outputRatio }}>
            {source ? (
              <PlayerSurface sourceId={source.id} />
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2">
                <ListVideo size={28} className="text-white/15" />
                <p className="text-[12px] text-white/35">Nothing loaded</p>
                <p className="text-[11px] text-white/25">Pick a clip from the list to cue it</p>
              </div>
            )}
            </div>
          </div>

          {/* Scrub */}
          <div className="shrink-0 space-y-1.5">
            <input
              type="range"
              min={0}
              max={Math.max(dur, 0.1)}
              step={0.01}
              value={Math.min(pos, dur || 0)}
              disabled={!source}
              onChange={e => sourceId && seekMedia(sourceId, +e.target.value)}
              className="w-full accent-purple-500 disabled:opacity-30"
            />
            <div className="flex justify-between text-[10.5px] font-mono tabular-nums text-white/45">
              <span>{fmt(pos)}</span>
              {/* Counts down: what a producer needs is how long is left. */}
              <span className={cn(dur > 0 && dur - pos <= 10 && playing && 'text-amber-400')}>
                −{fmt(Math.max(0, dur - pos))}
              </span>
              <span>{fmt(dur)}</span>
            </div>
          </div>

          {/* Transport */}
          <div className="shrink-0 flex flex-wrap items-center gap-2">
            <button
              onClick={() => { const p = pl.getState().prevOf(currentId); if (p) load(p, playing) }}
              disabled={!canPrev}
              title="Previous clip"
              className="p-2.5 rounded-lg bg-well hover:bg-white/[0.12] text-white/70 disabled:opacity-25 disabled:hover:bg-well transition-colors"
            ><SkipBack size={15} /></button>

            <button
              onClick={() => {
                if (sourceId) { toggleMediaPlayback(sourceId); return }
                // Nothing cued: start at the top rather than doing nothing.
                const first = items.find(i => !i.disabled)
                if (first) load(first, true)
              }}
              disabled={!sourceId && items.every(i => i.disabled)}
              className="px-5 py-2.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-semibold text-[13px] flex items-center gap-2 disabled:opacity-30 transition-colors"
            >
              {playing ? <Pause size={15} /> : <Play size={15} />}
              {playing ? 'Pause' : 'Play'}
            </button>

            <button
              onClick={() => { if (sourceId) { if (playing) toggleMediaPlayback(sourceId); seekMedia(sourceId, 0) } }}
              disabled={!sourceId}
              title="Stop and return to the start"
              className="p-2.5 rounded-lg bg-well hover:bg-white/[0.12] text-white/70 disabled:opacity-25 disabled:hover:bg-well transition-colors"
            ><Square size={15} /></button>

            <button
              onClick={() => { const n = pl.getState().nextOf(currentId); if (n) load(n, playing) }}
              disabled={!canNext}
              title="Next clip"
              className="p-2.5 rounded-lg bg-well hover:bg-white/[0.12] text-white/70 disabled:opacity-25 disabled:hover:bg-well transition-colors"
            ><SkipForward size={15} /></button>

            <div className="flex-1" />

            <button
              onClick={() => sourceId && setMediaMuted(sourceId, !source?.muted)}
              disabled={!sourceId}
              title={source?.muted ? 'Unmute' : 'Mute'}
              className="p-2.5 rounded-lg bg-well hover:bg-white/[0.12] text-white/70 disabled:opacity-25 transition-colors"
            >{source?.muted ? <VolumeX size={15} /> : <Volume2 size={15} />}</button>

            <input
              type="range" min={0} max={100} value={Math.round(vol * 100)}
              disabled={!sourceId}
              onChange={e => { const v = +e.target.value / 100; setVol(v); if (sourceId) setMediaVolume(sourceId, v) }}
              className="w-24 accent-purple-500 disabled:opacity-30"
            />

            <button
              onClick={() => sourceId && assignToPreview(sourceId)}
              disabled={!sourceId}
              title="Send this clip to the preview monitor"
              className="px-3 py-2.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/35 text-emerald-300 text-[12px] font-semibold disabled:opacity-25 transition-colors"
            >To Preview</button>
          </div>

          {/* Playout mode */}
          <div className="shrink-0 flex flex-wrap items-center gap-2">
            <span className="text-[10px] uppercase tracking-wider text-white/35">At end of clip</span>
            {MODES.map(m => (
              <button
                key={m.value}
                onClick={() => pl.getState().setMode(m.value)}
                title={m.hint}
                className={cn('px-3 py-1.5 rounded-md text-[11.5px] font-medium transition-colors flex items-center gap-1.5',
                  mode === m.value
                    ? 'bg-purple-600 text-white'
                    : 'bg-well text-white/55 hover:bg-white/[0.12]')}
              >
                {m.value === 'loop' && <Repeat size={11} />}
                {m.label}
              </button>
            ))}
          </div>
        </section>

        {/* ── Playlist ───────────────────────────────────────────────── */}
        <aside
          {...dropProps}
          className={cn('relative flex flex-col min-h-0 rounded-xl bg-chrome border transition-colors',
            dragDepth > 0 ? 'border-purple-500/70 bg-purple-500/[0.07]' : 'border-white/[0.07]')}
        >
          {dragDepth > 0 && (
            <div className="absolute inset-0 z-10 rounded-xl border-2 border-dashed border-purple-400/60 flex items-center justify-center pointer-events-none">
              <span className="text-[13px] font-semibold text-purple-200">Drop clips to add them</span>
            </div>
          )}
          <div className="flex items-center justify-between px-3 h-11 border-b border-white/[0.06]">
            <span className="text-[12px] font-bold text-white/80">
              PLAYLIST <span className="text-white/35 font-normal">{items.length}</span>
            </span>
            {items.length > 0 && (
              <button
                onClick={() => { if (sourceIdRef.current) removeSource(sourceIdRef.current); setSourceId(null); pl.getState().clear() }}
                className="text-[11px] text-white/35 hover:text-red-400 transition-colors"
              >Clear</button>
            )}
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1 shrink">
            {items.length === 0 && (
              <div className="py-12 text-center">
                <ListVideo size={24} className="mx-auto text-white/12" />
                <p className="text-[12px] text-white/35 mt-2">Playlist is empty</p>
                <p className="text-[11px] text-white/25 mt-1 px-6">
                  Add clips from the Media Library, or drop files straight in.
                </p>
              </div>
            )}

            {items.map((it, i) => {
              const isCurrent = it.id === currentId
              return (
                <div
                  key={it.id}
                  onDoubleClick={() => load(it, true)}
                  className={cn('group flex items-center gap-2 px-2 py-1.5 rounded-lg cursor-pointer transition-colors',
                    isCurrent ? 'bg-purple-600/25 ring-1 ring-purple-500/40'
                              : 'hover:bg-white/[0.05]',
                    it.disabled && 'opacity-40')}
                  onClick={() => load(it, false)}
                >
                  <span className="w-5 text-[10px] font-mono text-white/30 text-right shrink-0">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <p className={cn('text-[12px] truncate',
                      isCurrent ? 'text-white font-medium' : 'text-white/75',
                      it.disabled && 'line-through')}>{it.name}</p>
                    <p className="text-[10px] text-white/35 font-mono">
                      {it.kind}{it.duration ? ` · ${fmt(it.duration)}` : ''}
                    </p>
                  </div>

                  <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                    <button onClick={e => { e.stopPropagation(); pl.getState().move(it.id, -1) }}
                      title="Move up"
                      className="p-1 rounded text-white/40 hover:text-white hover:bg-white/10"><ChevronUp size={12} /></button>
                    <button onClick={e => { e.stopPropagation(); pl.getState().move(it.id, 1) }}
                      title="Move down"
                      className="p-1 rounded text-white/40 hover:text-white hover:bg-white/10"><ChevronDown size={12} /></button>
                    <button onClick={e => { e.stopPropagation(); pl.getState().toggleDisabled(it.id) }}
                      title={it.disabled ? 'Include in playout' : 'Skip on playout, keep in the list'}
                      className="p-1 rounded text-white/40 hover:text-white hover:bg-white/10">
                      {it.disabled ? <EyeOff size={12} /> : <Eye size={12} />}</button>
                    <button onClick={e => { e.stopPropagation(); if (it.id === currentId && sourceIdRef.current) { removeSource(sourceIdRef.current); setSourceId(null) } pl.getState().remove(it.id) }}
                      title="Remove from the playlist"
                      className="p-1 rounded text-white/40 hover:text-red-400 hover:bg-red-500/10"><Trash2 size={12} /></button>
                  </div>
                </div>
              )
            })}
          </div>

          <div className="shrink-0 p-2 border-t border-white/[0.06] space-y-1.5">
            <button
              onClick={addFromLibrary}
              disabled={adding || !window.glorycast?.media}
              className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-[11.5px] text-white/75 disabled:opacity-30 transition-colors"
            ><Plus size={12} /> {adding ? 'Adding…' : 'Add from Media Library'}</button>
            <button
              onClick={() => fileInput.current?.click()}
              className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-[11.5px] text-white/75 transition-colors"
            ><Plus size={12} /> Add files…</button>
            <input
              ref={fileInput} type="file" multiple accept="video/*,audio/*" className="hidden"
              onChange={e => { addFiles(e.target.files); e.target.value = '' }}
            />
            {note && (
              <p className="text-[10.5px] text-center text-amber-300/90 pt-0.5">{note}</p>
            )}
            {!note && !window.glorycast?.media && (
              <p className="text-[10px] text-white/30 text-center pt-0.5">
                The Media Library needs the desktop app. Added files work here.
              </p>
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}

/**
 * The clip's own picture. Its stream rather than the compositor, so the
 * player shows what is cued even when something else is on preview.
 */
function PlayerSurface({ sourceId }: { sourceId: string }) {
  const ref = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const src = getMediaElement(sourceId)
    if (!src) return
    // Mirror the element already decoding rather than decoding a second
    // copy, and keep it muted: audio belongs to the engine's clip, not to
    // this monitor, or it would play twice.
    el.srcObject = src.captureStream?.(30) ?? null
    el.muted = true
    void el.play().catch(() => {})
    return () => { el.srcObject = null }
  }, [sourceId])

  return <video ref={ref} className="w-full h-full object-contain" playsInline />
}
