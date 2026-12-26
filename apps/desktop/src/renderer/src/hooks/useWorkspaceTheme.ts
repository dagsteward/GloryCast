import { useEffect, useRef } from 'react'
import { useWorkspace } from '../stores/workspaceStore'
import { useMediaEngine } from './useMediaEngine'

const THEME_CLASSES = ['theme-dim', 'theme-light'] as const

/**
 * Applies the active workspace's palette to the document root.
 *
 * The workspace owns the *base* look — Minimal is a light workspace, Command
 * Center is teal-on-dark — because the palette is part of what distinguishes
 * the three products, not a user preference layered on top.
 *
 * But only when the workspace actually changes. The effect also runs on
 * mount, and stripping the theme classes there wiped the operator's saved
 * theme at every launch: a studio set to light came back dark, every time,
 * with the preference still sitting correctly in storage. So the first run
 * leaves the theme alone and lets the saved appearance stand; a real switch
 * still imposes the new workspace's base, as intended.
 *
 * Accent and the workspace data attribute are applied on both, since those
 * belong to the workspace outright and nothing else writes them.
 */
export function useWorkspaceTheme(): void {
  const workspace = useWorkspace()
  const appearanceTheme = useMediaEngine(s => s.appearance.theme)
  const lastWorkspace = useRef<string | null>(null)

  useEffect(() => {
    const root = document.documentElement
    const firstRun = lastWorkspace.current === null
    const switched = !firstRun && lastWorkspace.current !== workspace.id
    lastWorkspace.current = workspace.id

    root.style.setProperty('--accent', workspace.accent)
    // Exposed so CSS can branch on workspace without a class per component.
    root.dataset.workspace = workspace.id

    if (firstRun) {
      // Honour what the operator chose last time. 'dark' is the base theme
      // and carries no class of its own.
      root.classList.remove(...THEME_CLASSES)
      if (appearanceTheme && appearanceTheme !== 'dark') {
        root.classList.add(`theme-${appearanceTheme}`)
      }
      return
    }

    if (switched) {
      root.classList.remove(...THEME_CLASSES)
      if (workspace.themeClass) root.classList.add(workspace.themeClass)
    }
  }, [workspace.id, workspace.themeClass, workspace.accent, appearanceTheme])
}
