import { useEffect } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { useKeyboardScroll } from '../hooks/useKeyboardScroll'
import { ShortcutHelp } from '../components/shell/ShortcutHelp'
import { ErrorBoundary } from '../components/shell/ErrorBoundary'
import { Sidebar } from '../components/shell/Sidebar'
import { TopBar } from '../components/shell/TopBar'
import { StatusBar } from '../components/shell/StatusBar'
import { MinimalTopNav } from '../components/shell/MinimalTopNav'
import { CommandBar } from '../components/shell/CommandBar'
import { AIAssistantPanel } from '../components/ai/AIAssistantPanel'
import { useStreamTelemetry } from '../hooks/useStreamTelemetry'
import { LicenceBanner } from '../components/licence/LicenceBanner'
import { useAppStore } from '../stores/appStore'
import { useWorkspace } from '../stores/workspaceStore'
import { useWorkspaceTheme } from '../hooks/useWorkspaceTheme'
import { useAiCopilot } from '../hooks/useAiCopilot'
import { useConnectionStatus } from '../hooks/useConnectionStatus'
import { primeApiBibleIds } from '../lib/aiDetect'

/**
 * The app shell. Which chrome renders is decided entirely by the active
 * workspace — the three products share this component and nothing else about
 * their layout.
 */
export function MainLayout() {
  // Real encoder measurements, subscribed once for the whole app.
  useStreamTelemetry()

  const aiPanelOpen = useAppStore(s => s.aiPanelOpen)
  const workspace = useWorkspace()

  // Applies the workspace palette to <html> before anything paints.
  useWorkspaceTheme()

  // Names the failing screen in the fallback, so a volunteer reporting a fault
  // mid-service can say which one rather than "it broke".
  const { pathname } = useLocation()
  const pageLabel = (pathname === '/' ? 'production' : pathname.replace(/^\//, ''))
    .replace(/-/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase())

  // Always-listening AI engine — runs once for the whole app. While a service
  // is live, it feeds scripture + song detections into the shared serviceStore.
  useAiCopilot()

  // Keeps the status bar's Internet indicator tied to the real network.
  useConnectionStatus()

  // Index the operator's API.Bible catalogue once so voice-detected verses can
  // resolve against online translations without a per-verse lookup round trip.
  useEffect(() => { void primeApiBibleIds() }, [])

  // Page Down, Home, End and the arrows did nothing anywhere in the app,
  // because the document is pinned at overflow: hidden and the element that
  // scrolls belongs to the page, not the shell.
  useKeyboardScroll()

  const content = (
    <main className="flex-1 overflow-hidden relative">
      {/* Per-page boundary, INSIDE the shell: a page that throws leaves the
          rail, top bar and status bar alive, so the operator can still see
          stream state and navigate away rather than facing a blank window.
          Keyed by path so moving to another page clears a previous fault
          instead of the boundary latching until reload. */}
      <ErrorBoundary key={pathname} label={pageLabel}>
        <Outlet />
      </ErrorBoundary>
      {/* Owns the shortcuts that must work from anywhere — navigation and the
          overlay bus — and the sheet that lists them. Press ? to see it. */}
      <ShortcutHelp />
    </main>
  )

  const assistant = aiPanelOpen ? <AIAssistantPanel /> : null

  // ── Minimal AI Workspace: one slim nav, nothing else ──────────────────────
  if (workspace.chrome === 'top') {
    return (
      <div className="flex flex-col w-full h-full bg-app overflow-hidden">
        <LicenceBanner />
        <MinimalTopNav />
        <div className="flex flex-1 overflow-hidden">
          {content}
          {assistant}
        </div>
      </div>
    )
  }

  // ── Command Center: operations bar over a full-width content area ─────────
  if (workspace.chrome === 'command') {
    return (
      <div className="flex flex-col w-full h-full bg-app overflow-hidden">
        <LicenceBanner />
        <CommandBar />
        <div className="flex flex-1 overflow-hidden">
          {content}
          {assistant}
        </div>
        <StatusBar />
      </div>
    )
  }

  // ── Cinematic Broadcast: full-height brand rail + vitals bar + status rail ─
  return (
    <div className="flex flex-col w-full h-full bg-app overflow-hidden">
      <LicenceBanner />

      <div className="flex flex-1 overflow-hidden">
        <Sidebar />

        <div className="flex flex-col flex-1 overflow-hidden">
          <TopBar />
          {content}
        </div>

        {assistant}
      </div>

      <StatusBar />
    </div>
  )
}
