import { useEffect, useRef, useState } from 'react'
import { Plus, Layers, MoreVertical, Check } from 'lucide-react'
import { useSceneStore } from '../../stores/sceneStore'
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
 * The cards carry no photograph. The design mocks them up with video stills,
 * and we have no frame to show: a scene stores an arrangement of sources, not
 * a picture of one. Inventing a thumbnail would be inventing footage that was
 * never shot, so each card says what it actually knows — whether an
 * arrangement has been saved into it, and how many layers that arrangement
 * holds.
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
          const isProgram = scene.id === activeSceneId
          const isEditing = editing === scene.id
          const saved = Boolean(scene.shot)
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
                else captureScene(scene.id)
              }}
              onDoubleClick={() => { setDraft(scene.name); setEditing(scene.id) }}
              title={isEditing ? undefined
                : saved ? 'Click to take this scene, double-click to rename, drag to reorder'
                        : 'Click to store the current look in this scene'}
              className={cn(
                'group relative shrink-0 w-[132px] rounded-lg border overflow-hidden cursor-pointer transition-colors',
                isProgram ? 'frame-program' : 'border-white/[0.08] hover:border-white/20',
                !saved && 'border-dashed',
                dragging === scene.id && 'opacity-40',
                dropAt === i && dragging !== scene.id && 'ring-1 ring-[rgb(var(--accent))]',
                srcOver === scene.id && 'ring-2 ring-[rgb(var(--accent))]',
              )}
            >
              {/* The tile. Flat colour, not a fake still. */}
              <div className={cn(
                'relative h-[64px] flex items-center justify-center',
                isProgram ? 'bus-program' : 'bg-well',
              )}>
                <span className="absolute top-1 left-1.5 text-[9px] font-mono tabular-nums text-white/45">
                  {String(i + 1).padStart(2, '0')}
                </span>
                {isProgram && (
                  <span className="absolute top-1 right-1.5 px-1 rounded text-[8.5px] font-bold tracking-wide text-red-300">
                    PGM
                  </span>
                )}
                {saved ? (
                  <span className="flex items-center gap-1 text-[9.5px] text-white/50">
                    <Check size={10} /> {scene.layerCount || 0} layers
                  </span>
                ) : (
                  <span className="flex items-center gap-1 text-[9.5px] text-white/45 group-hover:text-white/75 transition-colors">
                    <Plus size={10} /> Store this look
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
                  <span className="flex-1 min-w-0 truncate text-[10.5px] font-medium">{scene.name}</span>
                )}
                <button
                  type="button"
                  aria-label={`Options for ${scene.name}`}
                  onClick={e => { e.stopPropagation(); setMenu(menu === scene.id ? null : scene.id) }}
                  className="shrink-0 w-[16px] h-[16px] rounded flex items-center justify-center text-white/35 hover:text-white hover:bg-white/10"
                >
                  <MoreVertical size={11} />
                </button>
              </div>

              {menu === scene.id && (
                <div
                  onPointerDown={e => e.stopPropagation()}
                  onClick={e => e.stopPropagation()}
                  className="absolute right-1 bottom-7 z-20 w-[126px] rounded-lg border border-white/15 bg-chrome shadow-lg py-1 text-[10.5px]"
                >
                  <button type="button" className="w-full text-left px-2.5 py-1 hover:bg-white/[0.08]"
                    onClick={() => { captureScene(scene.id); setMenu(null) }}>
                    Save current look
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
