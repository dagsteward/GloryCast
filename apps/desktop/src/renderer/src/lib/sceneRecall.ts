/**
 * Deciding what a saved scene can still put back.
 *
 * A scene refers to sources by id. Between saving and recalling, a camera
 * can be unplugged, a guest can leave, a clip can be closed. The rule
 * throughout is that a missing source costs you that source and nothing
 * else: the rest of the arrangement still goes up.
 *
 * Kept pure and apart from the store so the rule can be tested without a
 * DOM, a camera or a compositor.
 */
import type { SceneShot } from '../stores/sceneStore'

export interface Recall {
  programId: string | null
  previewId: string | null
  fits: [string, string][]
  transforms: [string, object][]
  /** Per channel: the source to show, or null to leave the channel empty. */
  overlays: { sourceId: string | null; visible: boolean }[]
  pipSourceId: string | null
  layout: NonNullable<SceneShot['layout']>
  /** Ids the scene wanted that are no longer here, for telling the operator. */
  missing: string[]
}

/** Is this scene what Program is showing right now? */
export function isShowing(
  shot: SceneShot, desk: { programId: string | null; layout: string; slots: (string | null)[] }, alive: Set<string>,
): boolean {
  const boxes = (id: string, slots: (string | null)[]): string =>
    id === 'solo' || !slots.some(Boolean) ? 'solo' : id + ':' + slots.map(s => s ?? '').join()
  const want = resolveShot(shot, alive)
  const now = boxes(desk.layout, desk.slots)
  if (boxes(want.layout.id, want.layout.slots) !== now) return false
  return now !== 'solo' || (want.programId !== null && want.programId === desk.programId)
}

export function resolveShot(shot: SceneShot, alive: Set<string>): Recall {
  const missing = new Set<string>()
  const keep = (id: string | null): string | null => {
    if (!id) return null
    if (alive.has(id)) return id
    missing.add(id)
    return null
  }

  const recall: Omit<Recall, 'missing'> = {
    // Programme is the one case where losing the source must NOT clear the
    // slot. Cutting the programme to black because a scene referenced a
    // camera that has gone would take the broadcast down; leaving what is
    // already on air is always the safer failure.
    programId: shot.programId && alive.has(shot.programId) ? shot.programId : null,
    previewId: keep(shot.previewId),
    fits: Object.entries(shot.fits).filter(([id]) => alive.has(id)) as [string, string][],
    transforms: Object.entries(shot.transforms).filter(([id]) => alive.has(id)) as [string, object][],
    overlays: shot.overlays.map(c => {
      const sourceId = keep(c.sourceId)
      // A channel whose source has gone is emptied rather than left visible,
      // or it would hold the last frame of a source that is no longer there.
      return { sourceId, visible: sourceId ? c.visible : false }
    }),
    pipSourceId: keep(shot.pip.sourceId),
    layout: shot.layout
      ? { id: shot.layout.id, slots: shot.layout.slots.map(keep) }
      : { id: 'solo', slots: [] },
  }
  return { ...recall, missing: [...missing] }
}
