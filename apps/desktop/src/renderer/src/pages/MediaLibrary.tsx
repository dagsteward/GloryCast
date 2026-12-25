import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  FilePlus2, FolderPlus, RefreshCw, Trash2, FolderOpen, Search,
  Film, Image as ImageIcon, Music, AlertTriangle, Plus, Monitor,
} from 'lucide-react'
import { useMediaEngine } from '../hooks/useMediaEngine'
import { cn } from '../lib/utils'

// ─────────────────────────────────────────────────────────────────────────────
// Media Library — the studio's own files, remembered between sessions.
//
// Files are referenced where they already live rather than copied in. A
// studio has its footage organised; duplicating it would waste disk and
// leave two versions to keep in step. The library is a catalogue, not a
// vault.
// ─────────────────────────────────────────────────────────────────────────────

interface Asset {
  id: string
  filePath: string
  name: string
  kind: 'video' | 'image' | 'audio'
  bytes: number
  addedAt: number
  missing?: boolean
}

const KIND_ICON = { video: Film, image: ImageIcon, audio: Music } as const
const KIND_TINT = {
  video: 'text-sky-400 bg-sky-500/10',
  image: 'text-emerald-400 bg-emerald-500/10',
  audio: 'text-amber-400 bg-amber-500/10',
} as const

const formatBytes = (n: number) => {
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}

/** gcmedia:// URL for an asset — the only way the renderer can read it. */
export const assetUrl = (filePath: string) =>
  `gcmedia://file/${encodeURIComponent(filePath)}`

type Filter = 'all' | 'video' | 'image' | 'audio'

export function MediaLibraryPage() {
  const [assets, setAssets] = useState<Asset[]>([])
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const addLibraryAsset = useMediaEngine(s => s.addLibraryAsset)
  const sources = useMediaEngine(s => s.sources)

  /** Only Electron can reach the filesystem; a browser tab cannot. */
  const native = typeof window !== 'undefined' && !!window.glorycast?.media

  const refresh = useCallback(async () => {
    if (!native) return
    setAssets((await window.glorycast!.media.list()) as Asset[])
  }, [native])

  useEffect(() => { void refresh() }, [refresh])

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try { await fn() } finally { setBusy(false); void refresh() }
  }

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return assets
      .filter(a => filter === 'all' || a.kind === filter)
      .filter(a => !q || a.name.toLowerCase().includes(q))
      // Newest first: the clip you just added is the one you want.
      .sort((a, b) => b.addedAt - a.addedAt)
  }, [assets, filter, query])

  const counts = useMemo(() => ({
    all: assets.length,
    video: assets.filter(a => a.kind === 'video').length,
    image: assets.filter(a => a.kind === 'image').length,
    audio: assets.filter(a => a.kind === 'audio').length,
  }), [assets])

  const onRail = (filePath: string) => {
    const url = assetUrl(filePath)
    return sources.some(s => (s as { url?: string }).url === url)
  }

  if (!native) {
    return (
      <div className="w-full h-full overflow-y-auto p-6 text-white/90">
        <div className="max-w-2xl mx-auto">
          <h1 className="text-xl font-bold text-white/90">Media Library</h1>
          <div className="mt-4 rounded-xl bg-chrome border border-white/[0.06] p-8 text-center">
            <Monitor size={26} className="mx-auto mb-3 text-white/20" />
            <p className="text-[13px] text-white/55">The library needs the desktop app.</p>
            <p className="text-[12px] text-white/35 mt-1.5 leading-relaxed">
              A browser tab cannot read files from disk or remember them between
              sessions. Run GloryCast as the desktop app to build a library.
            </p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="w-full h-full overflow-y-auto p-6 text-white/90">
      <div className="max-w-[1180px] mx-auto space-y-5">

        <div className="flex items-end justify-between gap-6 flex-wrap">
          <div>
            <h1 className="text-xl font-bold text-white/90">Media Library</h1>
            <p className="text-[13px] text-white/45 mt-1 max-w-xl leading-relaxed">
              Clips, stills and audio, catalogued where they already live on disk.
              Nothing is copied, so adding a folder costs no space.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => run(() => window.glorycast!.media.add())}
              disabled={busy}
              className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-[12.5px] font-semibold text-white transition-colors"
            ><FilePlus2 size={13} /> Add files</button>
            <button
              onClick={() => run(() => window.glorycast!.media.addFolder())}
              disabled={busy}
              className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-50 text-[12.5px] text-white/75 transition-colors"
            ><FolderPlus size={13} /> Add folder</button>
            <button
              onClick={() => run(() => window.glorycast!.media.rescan())}
              disabled={busy}
              title="Re-check which files still exist"
              className="p-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-50 text-white/60 transition-colors"
            ><RefreshCw size={13} className={cn(busy && 'animate-spin')} /></button>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {(['all', 'video', 'image', 'audio'] as Filter[]).map(f => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={cn(
                'px-3 py-1.5 rounded-lg text-[12px] font-medium capitalize transition-colors',
                filter === f ? 'bg-purple-600/20 text-purple-200 border border-purple-500/40'
                             : 'bg-chrome border border-white/[0.07] text-white/55 hover:text-white/85',
              )}
            >{f} <span className="text-white/30 ml-0.5">{counts[f]}</span></button>
          ))}
          <div className="relative ml-auto">
            <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-white/30" />
            <input
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Search the library"
              className="w-56 pl-7 pr-3 py-1.5 rounded-lg bg-well border border-white/[0.08] text-[12px] text-white/85 placeholder:text-white/25 outline-none focus:border-purple-500/40"
            />
          </div>
        </div>

        {assets.length === 0 ? (
          <div className="rounded-xl bg-chrome border border-white/[0.06] p-10 text-center">
            <FolderOpen size={26} className="mx-auto mb-3 text-white/20" />
            <p className="text-[13px] text-white/50">Nothing in the library yet.</p>
            <p className="text-[12px] text-white/30 mt-1.5 max-w-sm mx-auto leading-relaxed">
              Add the clips, bumpers and stills you use each week. They stay where
              they are on disk and are remembered between sessions.
            </p>
          </div>
        ) : shown.length === 0 ? (
          <p className="text-[12.5px] text-white/35 py-8 text-center">
            Nothing matches that.
          </p>
        ) : (
          <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))' }}>
            {shown.map(a => {
              const Icon = KIND_ICON[a.kind]
              const live = onRail(a.filePath)
              return (
                <div
                  key={a.id}
                  className={cn(
                    'group rounded-xl border overflow-hidden transition-colors',
                    a.missing ? 'border-amber-500/30 bg-amber-500/[0.04]'
                              : 'border-white/[0.07] bg-chrome hover:border-white/[0.14]',
                  )}
                >
                  {/* A still previews itself; a clip would need decoding every
                      tile, so it shows its kind instead. */}
                  <div className="relative aspect-video bg-black flex items-center justify-center overflow-hidden">
                    {a.kind === 'image' && !a.missing ? (
                      <img src={assetUrl(a.filePath)} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <Icon size={22} className={cn('opacity-40', KIND_TINT[a.kind].split(' ')[0])} />
                    )}
                    {a.missing && (
                      <div className="absolute inset-0 bg-black/70 flex flex-col items-center justify-center gap-1 px-3 text-center">
                        <AlertTriangle size={15} className="text-amber-400" />
                        <span className="text-[10px] text-amber-200">File not found</span>
                      </div>
                    )}
                    {live && (
                      <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-purple-600 text-[8.5px] font-bold uppercase tracking-wider text-white">
                        On rail
                      </span>
                    )}
                  </div>

                  <div className="p-2.5">
                    <div title={a.filePath} className="text-[12px] text-white/85 truncate">{a.name}</div>
                    <div className="flex items-center gap-1.5 mt-1">
                      <span className={cn('px-1.5 py-0.5 rounded text-[8.5px] font-bold uppercase tracking-wider',
                        KIND_TINT[a.kind])}>{a.kind}</span>
                      <span className="text-[10px] text-white/30">{formatBytes(a.bytes)}</span>
                    </div>

                    <div className="flex items-center gap-1 mt-2">
                      <button
                        onClick={() => addLibraryAsset(assetUrl(a.filePath), a.name, a.kind)}
                        disabled={a.missing}
                        className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md bg-white/[0.06] hover:bg-purple-600 disabled:opacity-30 disabled:hover:bg-white/[0.06] text-[10.5px] font-medium text-white/80 transition-colors"
                      ><Plus size={10} /> Add to rail</button>
                      <button
                        onClick={() => window.glorycast!.media.reveal(a.id)}
                        title="Show the file on disk"
                        className="p-1.5 rounded-md text-white/35 hover:text-white hover:bg-white/[0.10] transition-colors"
                      ><FolderOpen size={11} /></button>
                      <button
                        onClick={() => run(async () => { await window.glorycast!.media.remove(a.id) })}
                        title="Remove from the library — the file is not deleted"
                        className="p-1.5 rounded-md text-white/35 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                      ><Trash2 size={11} /></button>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
