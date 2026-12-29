/**
 * Dragging a source around the control room.
 *
 * One format, used by every drop target, so a card picked up in the rack
 * can be dropped on a monitor, on a scene, or back into the list without
 * each target inventing its own protocol.
 *
 * The id also goes out as `text/plain`. Browsers will not report custom
 * MIME types during `dragover` on some platforms, and a target has to
 * decide whether to accept the drop before it can read the payload, so
 * the plain-text copy is what makes the cursor say "yes" early.
 */
export const SOURCE_MIME = 'application/x-glorycast-source'

export function beginSourceDrag(e: React.DragEvent, sourceId: string) {
  e.dataTransfer.setData(SOURCE_MIME, sourceId)
  e.dataTransfer.setData('text/plain', sourceId)
  e.dataTransfer.effectAllowed = 'copyMove'
}

/** The source id being dragged, or null if this drag is carrying something else. */
export function readSourceDrag(e: React.DragEvent): string | null {
  const id = e.dataTransfer.getData(SOURCE_MIME) || e.dataTransfer.getData('text/plain')
  return id || null
}

/** Whether a drag in flight is one of ours. Safe to call during dragover. */
export function isSourceDrag(e: React.DragEvent): boolean {
  return e.dataTransfer.types.includes(SOURCE_MIME)
}

/** Whether a drag in flight is files from outside the app. */
export function isFileDrag(e: React.DragEvent): boolean {
  return e.dataTransfer.types.includes('Files')
}

/** Media we can actually open. Anything else is refused rather than added broken. */
export function mediaFilesFrom(list: FileList | null): File[] {
  if (!list) return []
  return Array.from(list).filter(f =>
    f.type.startsWith('video/') || f.type.startsWith('audio/') || f.type.startsWith('image/'))
}
