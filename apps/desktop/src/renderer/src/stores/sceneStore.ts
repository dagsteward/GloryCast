import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'
import { useMediaEngine, type SourceFit, type SourceTransform } from '../hooks/useMediaEngine'
import { useOverlayStore, type OverlayChannel } from './overlayStore'
import { usePipStore } from './pipStore'
import { useLayoutStore, type LayoutId } from './layoutStore'
import { resolveShot, isShowing } from '../lib/sceneRecall'
import { programThumb, sourceThumb } from '../lib/sceneThumb'

// ─────────────────────────────────────────────────────────────────────────────
// sceneStore — the ordered run-of-service the operator works through.
//
// A "scene" here is the rundown sense of the word (Pre-Show, Main Segment,
// Closing) and it is what the sidebar lists. Each one will eventually own a
// compositor layer stack; for now it carries identity and ordering so the shell
// and the switcher agree on what is on air.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * What a scene actually holds.
 *
 * Sources are referenced by id and deliberately not copied into the scene.
 * A scene is a arrangement of the inputs you have, not a second copy of
 * them — and source ids are stable across restarts now, so a scene saved
 * today still resolves tomorrow.
 *
 * An id that no longer exists is skipped on recall rather than treated as
 * an error: unplugging one camera should not make a whole scene unusable.
 */
export interface SceneShot {
  programId: string | null
  previewId: string | null
  /** Per-source framing, for the sources this scene actually uses. */
  fits: Record<string, SourceFit>
  transforms: Record<string, SourceTransform>
  overlays: OverlayChannel[]
  pip: { sourceId: string | null; corner: string; size: number; radius: number }
  /** The programme layout and what sits in each box. Absent in scenes saved
   *  before layouts existed, which were all a single full frame. */
  layout?: { id: LayoutId; slots: (string | null)[] }
}

/** Every source a scene refers to, the ones on programme first. */
export function sceneSources(shot: SceneShot): string[] {
  const boxes = shot.layout && shot.layout.id !== 'solo' ? shot.layout.slots : []
  return [...new Set([
    ...(boxes.some(Boolean) ? boxes : [shot.programId]),
    ...shot.overlays.filter(c => c.visible).map(c => c.sourceId),
    shot.pip.sourceId,
  ])].filter((id): id is string => Boolean(id))
}

export interface ServiceScene {
  id: string
  name: string
  /** Populated once the scene is bound to a compositor layer stack. */
  layerCount: number
  /** Marks the scene the operator has flagged as next in the run sheet. */
  isNext: boolean
  /** The saved arrangement. Absent until the operator saves one. */
  shot?: SceneShot
  /** What the scene looks like: a small JPEG of Program showing it. */
  thumb?: string
}

interface SceneState {
  scenes: ServiceScene[]
  /** Scene currently on program output. */
  activeSceneId: string | null

  setActiveScene: (id: string) => void
  /** Save what is on screen now into this scene. */
  captureScene: (id: string) => void
  setSceneProgram: (sceneId: string, sourceId: string) => void
  /** Put this scene's saved arrangement back on screen. */
  applyScene: (id: string) => void
  addScene: (name?: string) => void
  renameScene: (id: string, name: string) => void
  removeScene: (id: string) => void
  reorderScene: (id: string, toIndex: number) => void
  /** Advance to the next scene in the run sheet — bound to a hotkey. */
  advance: () => void
}

/** Sources that can show something. One whose file or device has gone is kept
 *  as a placeholder, and taking that to Program would be a cut to black. */
const present = (sources: { id: string; missing?: boolean }[]): Set<string> =>
  new Set(sources.filter(s => !s.missing).map(s => s.id))

const uid = () => `scene-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`

/**
 * A fresh install opens on a conventional Sunday run sheet rather than an empty
 * list — a new operator should see the shape of the tool immediately. These are
 * ordinary editable scenes, not demo data.
 */
const DEFAULT_SCENES: ServiceScene[] = [
  // Neutral on purpose. A church reads these as the pre-roll, the worship
  // set and the sermon; a streamer reads the same list as their own show.
  // Naming them for one audience tells the other this is not their tool.
  'Pre-Show',
  'Opening',
  'Main Segment',
  'Guest / Interview',
  'Break',
  'Q & A',
  'Announcements',
  'Closing',
].map((name, i) => ({
  id: `scene-default-${i + 1}`,
  name,
  layerCount: 0,
  isNext: false,
}))

export const useSceneStore = create<SceneState>()(
  devtools(
    persist(
      (set, get) => {
      const putThumb = (id: string, shot: SceneShot, thumb: string | null): void => {
        if (!thumb) return
        // The same arrangement it was taken for, or it is a picture of
        // something this scene no longer holds.
        set(s => ({ scenes: s.scenes.map(sc => sc.id === id && sc.shot === shot ? { ...sc, thumb } : sc) }), false, 'sceneThumb')
      }
      /** Photograph Program for a scene, if it is still showing that scene. */
      const photograph = async (id: string): Promise<void> => {
        const shot = get().scenes.find(s => s.id === id)?.shot
        if (!shot) return
        const thumb = await programThumb()
        const lay = useLayoutStore.getState()
        const eng = useMediaEngine.getState()
        const showing = get().activeSceneId === id
          && isShowing(shot, { programId: eng.programId, ...lay }, present(eng.sources))
        if (showing) putThumb(id, shot, thumb)
      }
      return {
        scenes: DEFAULT_SCENES,
        activeSceneId: DEFAULT_SCENES[0].id,

        setActiveScene: (id) => {
          set({ activeSceneId: id }, false, 'setActiveScene')
          // Selecting a scene puts its arrangement back. A scene with
          // nothing saved only moves the highlight, which is what every
          // scene did before they could hold anything.
          get().applyScene(id)
        },

        // Dropping a source onto a scene card says "this scene shows that".
        // A scene that already holds a look keeps everything else about it and
        // only swaps what is on programme; an empty one gets a minimal look
        // built around that single source, rather than quietly capturing the
        // whole desk, which the operator did not ask for.
        setSceneProgram: (sceneId, sourceId) => {
          const eng = useMediaEngine.getState()
          const src = eng.sources.find(x => x.id === sourceId)
          if (!src) return
          set(s => ({
            scenes: s.scenes.map(sc => {
              if (sc.id !== sceneId) return sc
              const base: SceneShot = sc.shot ?? {
                programId: null, previewId: null,
                fits: {}, transforms: {}, overlays: [],
                pip: { sourceId: null, corner: 'br', size: 0.28, radius: 8 },
              }
              const fits = { ...base.fits }
              const transforms = { ...base.transforms }
              if (src.fit) fits[sourceId] = src.fit
              if (src.transform) transforms[sourceId] = src.transform
              // Full frame, or a saved layout would go on covering the new source.
              const shot: SceneShot = { ...base, programId: sourceId, fits, transforms, layout: undefined }
              const used = new Set<string>([sourceId])
              if (shot.previewId) used.add(shot.previewId)
              if (shot.pip.sourceId) used.add(shot.pip.sourceId)
              for (const c of shot.overlays) if (c.sourceId) used.add(c.sourceId)
              return { ...sc, shot, thumb: undefined, layerCount: used.size }
            }),
          }), false, 'setSceneProgram')
          const shot = get().scenes.find(sc => sc.id === sceneId)?.shot
          if (shot) void sourceThumb(sourceId).then(t => putThumb(sceneId, shot, t))
        },

        captureScene: (id) => {
          const eng = useMediaEngine.getState()
          const pip = usePipStore.getState()

          // Only the sources this arrangement refers to are recorded. Saving
          // the framing of every source in the rack would mean recalling one
          // scene silently re-framed inputs it does not even use.
          const used = new Set<string>()
          if (eng.programId) used.add(eng.programId)
          if (eng.previewId) used.add(eng.previewId)
          if (pip.sourceId) used.add(pip.sourceId)
          for (const c of useOverlayStore.getState().channels) if (c.sourceId) used.add(c.sourceId)

          const { layout, slots } = useLayoutStore.getState()
          if (layout !== 'solo') for (const sid of slots) if (sid) used.add(sid)

          const fits: Record<string, SourceFit> = {}
          const transforms: Record<string, SourceTransform> = {}
          for (const src of eng.sources) {
            if (!used.has(src.id)) continue
            if (src.fit) fits[src.id] = src.fit
            if (src.transform) transforms[src.id] = src.transform
          }

          set(s => ({
            scenes: s.scenes.map(sc => sc.id === id ? { ...sc, thumb: undefined, shot: {
              programId: eng.programId,
              previewId: eng.previewId,
              fits,
              transforms,
              overlays: useOverlayStore.getState().channels.map(c => ({ ...c })),
              pip: { sourceId: pip.sourceId, corner: pip.corner, size: pip.size, radius: pip.radius },
              layout: { id: layout, slots: [...slots] },
            }, layerCount: used.size } : sc),
            // A scene that has just stored what is on the desk IS what is on
            // the desk, so it becomes the current one. Without this the strip
            // saves a look and still shows some other scene as live.
            activeSceneId: id,
          }), false, 'captureScene')
          void photograph(id)
        },

        applyScene: (id) => {
          const scene = get().scenes.find(s => s.id === id)
          const shot = scene?.shot
          if (!shot) return

          const eng = useMediaEngine.getState()
          // What survives is decided by resolveShot, which is pure and
          // tested: a missing source costs you that source and nothing else.
          const r = resolveShot(shot, present(eng.sources))

          // Framing first, so the shot is already correct the moment it
          // appears rather than snapping into place after the cut.
          for (const [sid, fit] of r.fits) eng.setSourceFit(sid, fit as never)
          for (const [sid, t] of r.transforms) eng.setSourceTransform(sid, t as never)

          const overlays = useOverlayStore.getState()
          r.overlays.forEach((c, i) => {
            overlays.assign(i, c.sourceId)
            overlays.setLayout(i, shot.overlays[i]!.layout)
            overlays.setSize(i, shot.overlays[i]!.size)
            overlays.setVisible(i, c.visible)
          })

          const pip = usePipStore.getState()
          pip.setSource(r.pipSourceId)
          pip.setCorner(shot.pip.corner as never)
          pip.setSize(shot.pip.size)
          pip.setRadius(shot.pip.radius)

          // Put back even when the scene has none: a layout left up from the
          // last scene covers the programme, and the scene looked dead.
          const ls = useLayoutStore.getState()
          ls.setLayout(r.layout.id)
          r.layout.slots.forEach((sid, i) => ls.assign(i, sid))

          // Programme last. Everything it depends on is in place by now, so
          // the cut shows the finished arrangement rather than assembling it
          // on air. A null programme means the saved source has gone: what
          // is already on air is left alone rather than cut to black.
          if (r.previewId) eng.assignToPreview(r.previewId)
          if (r.programId) eng.assignToProgram(r.programId)
          // Refreshed on every take, so a scene whose camera has since been
          // moved does not go on showing the old shot.
          if (!r.missing.length) void photograph(id)
        },

        addScene: (name) => set((s) => {
          const scene: ServiceScene = {
            id: uid(),
            name: name?.trim() || `Scene ${s.scenes.length + 1}`,
            layerCount: 0,
            isNext: false,
          }
          return { scenes: [...s.scenes, scene] }
        }, false, 'addScene'),

        renameScene: (id, name) => set((s) => ({
          scenes: s.scenes.map(sc => sc.id === id ? { ...sc, name } : sc),
        }), false, 'renameScene'),

        removeScene: (id) => set((s) => {
          const scenes = s.scenes.filter(sc => sc.id !== id)
          // Never leave the switcher pointing at a scene that no longer exists.
          const activeSceneId = s.activeSceneId === id
            ? (scenes[0]?.id ?? null)
            : s.activeSceneId
          return { scenes, activeSceneId }
        }, false, 'removeScene'),

        reorderScene: (id, toIndex) => set((s) => {
          const from = s.scenes.findIndex(sc => sc.id === id)
          if (from === -1) return s
          const scenes = [...s.scenes]
          const [moved] = scenes.splice(from, 1)
          scenes.splice(Math.max(0, Math.min(scenes.length, toIndex)), 0, moved)
          return { scenes }
        }, false, 'reorderScene'),

        advance: () => {
          const { scenes, activeSceneId } = get()
          const i = scenes.findIndex(sc => sc.id === activeSceneId)
          const next = scenes[i + 1]
          if (next) get().setActiveScene(next.id)
        },
      }
      },
      { name: 'glorycast-scenes' },
    ),
  ),
)
