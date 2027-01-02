import { useEffect, useRef, useState } from 'react'
import { Plus, Layers, MoreVertical, AlertTriangle } from 'lucide-react'
import { useSceneStore, sceneSources } from '../../stores/sceneStore'
import { useMediaEngine } from '../../hooks/useMediaEngine'
import { useLayoutStore, layoutDef } from '../../stores/layoutStore'
import { isShowing } from '../../lib/sceneRecall'
import { isSourceDrag, readSourceDrag } from '../../lib/dragSource'
import { cn } from '../../lib/utils'

/**
 * Scenes, as a strip of cards under the switcher.
 *
 * This is the same list that used to sit in the left sidebar, and it drives
 * the same store — nothing about what a scene is has changed, only where the
 * operator reaches for it. A rail of text labels asks you to remember what
 * "Opening" was last set to; a row of cards under the monitors puts the run
 * sheet in the operator's eyeline, next to the thing they are cutting.
 *
 * Each card shows a real frame of Program, taken when the scene was stored and
 * again each time it is used. It also names what it will put on screen, and
 * says so when one of those sources is no longer here.
 */
export function SceneStrip() {
  const scenes = useSceneStore(s => s.scenes)
  const activeSceneId = useSceneStore(s => s.activeSceneId)
  const setActiveScene = useSceneStore(s => s.setActiveScene)
  const addScene = useSceneStore(s => s.addScene)
  const renameScene = useSceneStore(s => s.renameScene)
  const removeScene = useSceneStore(s => s.removeScene)
  const reorderScene = useSceneStore(s => s.reorderScene)
  const captureScene = useSceneStore(s => s.captureScene)
  const setSceneProgram = useSceneStore(s => s.setSceneProgram)
  const sources = useMediaEngine(s => s.sources)
  const programId = useMediaEngine(s => s.programId)
  const layout = useLayoutStore(s => s.layout)
  const slots = useLayoutStore(s => s.slots)
  const alive = new Set(sources.filter(s => !s.missing).map(s => s.id))
  /** Nothing to store: said once, where the operator just clicked. */
  const [empty, setEmpty] = useState<string | null>(null)
  const store = (id: string) => {
    const eng = useMediaEngine.getState(), lay = useLayoutStore.getState()
    const something = eng.programId || (lay.layout !== 'solo' && lay.slots.some(Boolean))
    setEmpty(something ? null : id)
    if (something) captureScene(id)
  }
  const [srcOver, setSrcOver] = useState<string | null>(null)

  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [menu, setMenu] = useState<string | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => { if (editing) inputRef.current?.select() }, [editing])

  // A menu that only closes by choosing something is a trap, and the one in
  // Add Source had exactly this fixed for the same reason.
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null) }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', key, true) }
  }, [menu])

  const commit = (id: string) => {
    const name = draft.trim()
    if (name) renameScene(id, name)
    setEditing(null)
  }

  return (
    <section className="rounded-xl bg-chrome border border-white/[0.06] flex flex-col">
      <div className="flex items-center gap-2 px-3 h-9 shrink-0 border-b border-white/[0.05]">
        <Layers size={13} className="text-accent" />
        <h3 className="text-[12px] font-semibold tracking-wide uppercase">Scenes</h3>
        <span className="ml-auto text-[10.5px] text-white/40 tabular-nums">
          {scenes.length} {scenes.length === 1 ? 'scene' : 'scenes'}
        </span>
        <button
          type="button"
          onClick={() => addScene()}
          className="flex items-center gap-1 px-2 h-[22px] rounded-md text-[10.5px] font-semibold border border-white/[0.12] hover:bg-white/[0.06] transition-colors"
        >
          <Plus size={11} /> Add Scene
        </button>
      </div>

      <div className="flex gap-2 p-2.5 overflow-x-auto">
        {scenes.map((scene, i) => {
          // Checked against Program itself: the last scene clicked is not on
          // air after a restart, or once the operator has cut to something else.
          const isProgram = scene.id === activeSceneId && !!scene.shot
            && isShowing(scene.shot, { programId, layout, slots }, alive)
          const isEditing = editing === scene.id
          const saved = Boolean(scene.shot)
          const ids = scene.shot ? sceneSources(scene.shot) : []
          const names = ids.map(id => sources.find(s => s.id === id && !s.missing)?.label).filter(Boolean) as string[]
          const gone = ids.length - names.length
          const shape = scene.shot?.layout && scene.shot.layout.id !== 'solo' ? layoutDef(scene.shot.layout.id).label : null
          return (
            <div
              key={scene.id}
              draggable={!isEditing}
              onDragStart={e => { setDragging(scene.id); e.dataTransfer.effectAllowed = 'move' }}
              onDragEnd={() => { setDragging(null); setDropAt(null) }}
              onDragLeave={() => setSrcOver(c => (c === scene.id ? null : c))}
              onDragOver={e => {
                if (isSourceDrag(e)) {
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'copy'
                  setSrcOver(scene.id)
                  return
                }
                if (!dragging || dragging === scene.id) return
                e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDropAt(i)
              }}
              onDrop={e => {
                e.preventDefault()
                // A source dropped here sets what this scene shows. A scene
                // card dropped here is a reorder. Same gesture, told apart by
                // what is being carried.
                if (isSourceDrag(e)) {
                  const id = readSourceDrag(e)
                  if (id) setSceneProgram(scene.id, id)
                  setSrcOver(null)
                  return
                }
                if (dragging) reorderScene(dragging, i)
                setDragging(null); setDropAt(null)
              }}
              onClick={() => {
                if (isEditing) return
                // An empty scene has nothing to recall, so taking it would do
                // nothing and look broken. The first click stores the look
                // that is on the desk right now; after that it recalls it.
                if (saved) setActiveScene(scene.id)
                else store(scene.id)
              }}
              title={isEditing ? undefined
                : saved ? 'Click to put this scene on Program. Drag to reorder.'
                        : 'Click to store the current look in this scene'}
              className={cn(
                'group relative shrink-0 w-[156px] rounded-lg border overflow-hidden cursor-pointer transition-colors',
                isProgram ? 'frame-program' : 'border-white/[0.08] hover:border-white/20',
                !saved && 'border-dashed',
                dragging === scene.id && 'opacity-40',
                dropAt === i && dragging !== scene.id && 'ring-1 ring-[rgb(var(--accent))]',
                srcOver === scene.id && 'ring-2 ring-[rgb(var(--accent))]',
              )}
            >
              {/* The tile: a real frame, or flat colour until there is one. */}
              <div className={cn(
                'relative h-[88px] flex items-center justify-center overflow-hidden',
                isProgram ? 'bus-program' : 'bg-well',
              )}>
                {scene.thumb && (
                  <img src={scene.thumb} alt="" draggable={false}
                       className={cn('absolute inset-0 h-full w-full object-cover', gone > 0 && 'opacity-35')} />
                )}
                <span className="absolute top-1 left-1 rounded bg-black/70 px-1 text-[10px] font-mono tabular-nums text-white">
                  {String(i + 1).padStart(2, '0')}
                </span>
                {isProgram && (
                  <span className="absolute top-1 right-1 rounded bg-red-600 px-1 text-[9px] font-bold tracking-wide text-white">
                    PGM
                  </span>
                )}
                {saved ? (
                  <span title={[shape, names.join(' + ')].filter(Boolean).join(': ')} className={cn('text-center leading-tight', scene.thumb
                    ? 'absolute inset-x-0 bottom-0 bg-black/70 px-1.5 py-0.5' : 'w-full px-2 pt-2.5')}>
                    <span className="block truncate text-[11px] font-semibold text-white">{names.join(' + ') || 'Nothing left to show'}</span>
                    {/* The picture already shows the shape; the words are for before there is one. */}
                    {shape && !scene.thumb && <span className="block truncate text-[10px] text-white/75">{shape}</span>}
                    {gone > 0 && (
                      <span className="flex items-center justify-center gap-1 text-[10px] text-amber-300">
                        <AlertTriangle size={10} />{gone} source{gone > 1 ? 's' : ''} missing
                      </span>
                    )}
                  </span>
                ) : (
                  empty === scene.id
                    ? <span className="px-2 pt-2 text-center text-[10px] leading-tight text-amber-300">Put something on Program first</span>
                    : <span className="flex items-center gap-1 text-[11px] text-white/75 group-hover:text-white transition-colors">
                        <Plus size={11} /> Store this look
                      </span>
                )}
              </div>

              <div className="flex items-center gap-1 px-1.5 h-[26px] bg-chrome">
                {isEditing ? (
                  <input
                    ref={inputRef}
                    value={draft}
                    onChange={e => setDraft(e.target.value)}
                    onBlur={() => commit(scene.id)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') commit(scene.id)
                      if (e.key === 'Escape') setEditing(null)
                    }}
                    onClick={e => e.stopPropagation()}
                    className="w-full bg-transparent text-[10.5px] outline-none border-b border-[rgb(var(--accent))]"
                  />
                ) : (
                  // Renaming lives on the name alone. Anywhere on the card, its first
                  // click also took the scene, so fixing a typo put it on air.
                  <span
                    onClick={e => e.stopPropagation()}
                    onDoubleClick={() => { setDraft(scene.name); setEditing(scene.id) }}
                    title="Double-click to rename"
                    className="flex-1 min-w-0 truncate text-[11.5px] font-medium text-white cursor-text"
                  >{scene.name}</span>
                )}
                <button
                  type="button"
                  aria-label={`Options for ${scene.name}`}
                  onClick={e => { e.stopPropagation(); setMenu(menu === scene.id ? null : scene.id) }}
                  className="shrink-0 w-[20px] h-[20px] rounded flex items-center justify-center text-white/80 hover:text-white hover:bg-white/10"
                >
                  <MoreVertical size={13} />
                </button>
              </div>

              {menu === scene.id && (
                <div
                  onPointerDown={e => e.stopPropagation()}
                  onClick={e => e.stopPropagation()}
                  className="absolute right-1 bottom-7 z-20 w-[146px] rounded-lg border border-white/15 bg-chrome shadow-lg py-1 text-[11px]"
                >
                  <button type="button" className="w-full text-left px-2.5 py-1 hover:bg-white/[0.08]"
                    onClick={() => { store(scene.id); setMenu(null) }}>
                    {saved ? 'Replace with this look' : 'Store this look'}
                  </button>
                  <button type="button" className="w-full text-left px-2.5 py-1 hover:bg-white/[0.08]"
                    onClick={() => { setDraft(scene.name); setEditing(scene.id); setMenu(null) }}>
                    Rename
                  </button>
                  <button type="button" className="w-full text-left px-2.5 py-1 text-red-300 hover:bg-red-500/10"
                    onClick={() => { removeScene(scene.id); setMenu(null) }}>
                    Delete
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
