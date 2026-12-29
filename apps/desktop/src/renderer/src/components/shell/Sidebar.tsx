import { NavLink, useLocation } from 'react-router-dom'
import { motion } from 'framer-motion'
import { useState, useRef, useEffect } from 'react'
import { ChevronRight, Plus, Crown, Trash2, GripVertical, Camera } from 'lucide-react'
import { useSceneStore } from '../../stores/sceneStore'
import { useWorkspace, useFeature } from '../../stores/workspaceStore'
import { cn } from '../../lib/utils'

export function Sidebar() {
  const location = useLocation()
  const workspace = useWorkspace()
  // Scenes are a switcher concept; a workspace without a switcher has no use
  // for a scene rail and shouldn't surface one.
  // Scenes moved out of this rail and into the strip under the switcher, where
  // the design puts them and where they sit beside the monitors the operator
  // is actually watching. Keeping both would mean two lists over one store,
  // drifting apart the first time either changed.
  const showScenes = false
  void useFeature

  const scenes        = useSceneStore(s => s.scenes)
  const activeSceneId = useSceneStore(s => s.activeSceneId)
  const setActiveScene= useSceneStore(s => s.setActiveScene)
  const addScene      = useSceneStore(s => s.addScene)
  const renameScene   = useSceneStore(s => s.renameScene)
  const removeScene   = useSceneStore(s => s.removeScene)
  const captureScene  = useSceneStore(s => s.captureScene)
  const reorderScene  = useSceneStore(s => s.reorderScene)

  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (editing) { inputRef.current?.focus(); inputRef.current?.select() }
  }, [editing])

  const commit = (id: string) => {
    const name = draft.trim()
    // An empty name would leave an unidentifiable row in the rail, so a
    // blank is treated as a cancel rather than written through.
    if (name) renameScene(id, name)
    setEditing(null)
  }

  return (
    <aside className="w-[212px] shrink-0 flex flex-col bg-chrome border-r border-white/[0.06]">

      {/* ── Brand ─────────────────────────────────────────────────────────── */}
      <div className="flex items-center gap-2.5 px-3.5 h-[58px] shrink-0">
        <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-[#a855f7] via-[#7c3aed] to-[#f97316] flex items-center justify-center shadow-lg shadow-purple-900/40">
          <Crown size={16} className="text-white" strokeWidth={2.5} />
        </div>
        <div className="min-w-0 leading-none">
          <div className="text-[15px] font-bold text-white/95 tracking-tight">GloryCast</div>
          <div className="text-[8.5px] font-semibold text-purple-400/70 tracking-[0.16em] mt-1 truncate">
            {workspace.name.toUpperCase()}
          </div>
        </div>
      </div>

      {/* ── Primary navigation ────────────────────────────────────────────── */}
      <nav className="px-2.5 pb-2 flex flex-col gap-[3px] overflow-y-auto">
        {workspace.nav.map(({ icon: Icon, label, path }) => {
          const active = location.pathname.startsWith(path)
          return (
            <NavLink
              key={path}
              to={path}
              className={cn(
                'relative flex items-center gap-2.5 h-[30px] px-2.5 rounded-lg group',
                'transition-colors duration-150',
                active ? 'text-white' : 'text-white/45 hover:text-white/80 hover:bg-white/[0.04]',
              )}
            >
              {active && (
                <motion.div
                  layoutId="nav-active"
                  className="absolute inset-0 rounded-lg bg-gradient-to-r from-[#7c3aed] to-[#6d28d9] shadow-lg shadow-purple-900/40"
                  transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                />
              )}
              <Icon size={14} className="relative z-10 shrink-0" strokeWidth={2} />
              <span className="relative z-10 text-[12px] font-medium truncate">{label}</span>
              {active && <ChevronRight size={12} className="relative z-10 ml-auto shrink-0 opacity-80" />}
            </NavLink>
          )
        })}
      </nav>

      {!showScenes && <div className="flex-1" />}

      {/* ── Scene rail ────────────────────────────────────────────────────── */}
      {showScenes && <>
      <div className="mt-1 mx-2.5 border-t border-white/[0.06]" />

      <div className="flex items-center justify-between px-3.5 pt-3 pb-1.5 shrink-0">
        <span className="text-[9.5px] font-bold text-white/35 tracking-[0.14em]">SCENES</span>
        <button
          onClick={() => addScene()}
          title="Add scene"
          className="w-[18px] h-[18px] rounded-md flex items-center justify-center text-white/40 hover:text-white hover:bg-white/[0.08] transition-colors"
        >
          <Plus size={12} />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-2.5 pb-3 flex flex-col gap-[3px]">
        {scenes.map((scene, i) => {
          const active = scene.id === activeSceneId
          const isEditing = editing === scene.id
          return (
            <div
              key={scene.id}
              // Draggable only when not renaming: a drag that starts inside
              // a text field steals the caret and the selection with it.
              draggable={!isEditing}
              onDragStart={e => { setDragging(scene.id); e.dataTransfer.effectAllowed = 'move' }}
              onDragEnd={() => { setDragging(null); setDropAt(null) }}
              onDragOver={e => {
                if (!dragging || dragging === scene.id) return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                setDropAt(i)
              }}
              onDrop={e => {
                e.preventDefault()
                if (dragging) reorderScene(dragging, i)
                setDragging(null); setDropAt(null)
              }}
              onClick={() => { if (!isEditing) setActiveScene(scene.id) }}
              onDoubleClick={() => { setDraft(scene.name); setEditing(scene.id) }}
              title={isEditing ? undefined : 'Double-click to rename, drag to reorder'}
              className={cn(
                'group relative flex items-center gap-1.5 h-[27px] px-2 rounded-lg text-left transition-colors cursor-pointer',
                active
                  ? 'bg-[#7c3aed] text-white shadow-md shadow-purple-900/30'
                  : 'text-white/45 hover:text-white/85 hover:bg-white/[0.04]',
                dragging === scene.id && 'opacity-40',
                dropAt === i && dragging !== scene.id && 'ring-1 ring-[rgb(var(--accent))]',
              )}
            >
              <GripVertical
                size={10}
                className={cn('shrink-0 -ml-1', active ? 'text-white/50' : 'text-white/15 group-hover:text-white/35')}
              />
              <span className={cn(
                'w-3 shrink-0 text-[10px] font-mono tabular-nums',
                active ? 'text-white/70' : 'text-white/25',
              )}>
                {i + 1}
              </span>

              {isEditing ? (
                <input
                  ref={inputRef}
                  value={draft}
                  onChange={e => setDraft(e.target.value)}
                  onBlur={() => commit(scene.id)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') commit(scene.id)
                    if (e.key === 'Escape') setEditing(null)
                    // Arrows and Home/End belong to the caret here, not to
                    // the app's own scrolling shortcuts.
                    e.stopPropagation()
                  }}
                  onClick={e => e.stopPropagation()}
                  className="flex-1 min-w-0 bg-black/30 rounded px-1 text-[11.5px] font-medium text-white outline-none border border-[rgb(var(--accent))]"
                />
              ) : (
                <span className="flex-1 truncate text-[11.5px] font-medium">{scene.name}</span>
              )}

              {!isEditing && (
                <>
                  {/* Save what is on screen into this scene. Without this
                      there is no way to put anything in a scene, and
                      selecting one could only ever move the highlight. */}
                  <button
                    onClick={e => { e.stopPropagation(); captureScene(scene.id) }}
                    title={scene.shot
                      ? `Replace ${scene.name} with what is on screen now`
                      : `Save what is on screen now into ${scene.name}`}
                    className={cn(
                      'shrink-0 w-4 h-4 rounded flex items-center justify-center transition-colors',
                      active
                        ? 'text-white/55 hover:text-white hover:bg-black/25'
                        : 'text-white/20 hover:text-emerald-300 hover:bg-white/[0.08]',
                    )}
                  >
                    <Camera size={9} />
                  </button>
                  <button
                    onClick={e => {
                      e.stopPropagation()
                      // The rail must never be empty: with no scenes there
                      // is nothing to select and no way back to one.
                      if (scenes.length > 1) removeScene(scene.id)
                    }}
                    disabled={scenes.length <= 1}
                    title={scenes.length <= 1 ? 'The last scene cannot be deleted' : `Delete ${scene.name}`}
                    className={cn(
                      'shrink-0 w-4 h-4 rounded flex items-center justify-center transition-colors',
                      scenes.length <= 1
                        ? 'text-white/10 cursor-not-allowed'
                        : active
                          ? 'text-white/55 hover:text-white hover:bg-black/25'
                          : 'text-white/20 hover:text-rose-300 hover:bg-white/[0.08]',
                    )}
                  >
                    <Trash2 size={9} />
                  </button>
                  <ChevronRight
                    size={10}
                    className={cn('shrink-0', active ? 'opacity-80' : 'opacity-0 group-hover:opacity-40')}
                  />
                </>
              )}
            </div>
          )
        })}
      </div>
      </>}
    </aside>
  )
}
