/**
 * Every keyboard shortcut in one place.
 *
 * Kept as data rather than scattered through the components that implement
 * them, for two reasons. A producer can be shown the full list without
 * anyone maintaining a second copy that drifts, and a clash between two
 * pages shows up here instead of being discovered on air. The number keys
 * already belong to the graphics row, which is exactly the kind of thing
 * this file exists to make obvious.
 *
 * Nothing is listed here that is not actually bound. A shortcut sheet that
 * promises keys which do nothing is worse than no sheet.
 *
 * Deliberately absent: going live, recording and Take. Those are one
 * keystroke from an irreversible, public mistake, and none of them is
 * hard to reach with the mouse. A stray key should never put a studio on
 * air.
 */

export type ShortcutGroup = 'Graphics' | 'Overlays' | 'Navigation' | 'Window'

export interface Shortcut {
  keys: string
  label: string
  group: ShortcutGroup
  /** Printed beside this menu or nav item, where it has one. */
  menuFor?: string
}

export const SHORTCUTS: Shortcut[] = [
  // ── Graphics (already bound in GfxRow) ─────────────────────────────────
  { keys: '1 – 9', label: 'Fire that graphic slot', group: 'Graphics' },
  { keys: 'Esc',   label: 'Clear the graphic on air', group: 'Graphics' },

  // ── Overlays ───────────────────────────────────────────────────────────
  { keys: 'F1 – F4',  label: 'Punch overlay 1 to 4 on or off', group: 'Overlays' },
  { keys: 'Shift F1', label: 'Take every overlay off air', group: 'Overlays' },

  // ── Navigation ─────────────────────────────────────────────────────────
  { keys: 'Ctrl P', label: 'Production',  group: 'Navigation', menuFor: 'Production' },
  { keys: 'Ctrl B', label: 'Bible',       group: 'Navigation', menuFor: 'Bible' },
  { keys: 'Ctrl M', label: 'Audio Mixer', group: 'Navigation', menuFor: 'Audio Mixer' },
  { keys: 'Ctrl G', label: 'Graphics',    group: 'Navigation', menuFor: 'Graphics' },
  { keys: 'Ctrl E', label: 'Media Library', group: 'Navigation', menuFor: 'Media Library' },
  { keys: 'Ctrl ,', label: 'Settings',    group: 'Navigation', menuFor: 'Settings' },

  // ── Window ─────────────────────────────────────────────────────────────
  { keys: '?',             label: 'Show this list', group: 'Window' },
  { keys: 'Page Up / Down', label: 'Scroll the page', group: 'Window' },
  { keys: 'Home / End',    label: 'Jump to the top or bottom', group: 'Window' },
]

export const SHORTCUT_GROUPS: ShortcutGroup[] =
  ['Graphics', 'Overlays', 'Navigation', 'Window']

/** Where a page lives, for the navigation shortcuts. */
export const NAV_SHORTCUTS: { key: string; path: string }[] = [
  { key: 'p', path: '/production' },
  { key: 'b', path: '/bible' },
  { key: 'm', path: '/audio' },
  { key: 'g', path: '/graphics' },
  { key: 'e', path: '/media' },
  { key: ',', path: '/settings' },
]

/** The shortcut to print beside a menu or nav item, if it has one. */
export function shortcutFor(label: string): string | null {
  return SHORTCUTS.find(x => x.menuFor === label)?.keys ?? null
}
