import './styles/globals.css'
import './lib/electron-stub'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { App } from './App'
import { startSourcePersistence } from './lib/sourcePersistence'

// The window.glorycast bridge is declared once in types/global.d.ts.
// A second declaration here diverged from the preload script and masked
// missing APIs from the type checker.

// Bring back the sources the operator had last time, so scenes and overlays
// resolve instead of showing "Missing source".
//
// Only in the main window. The stage display and the confidence monitor load
// this same entry point, and restoring there would open every camera a second
// time — a device already in use fails, so the main window would lose it.
if (!location.hash.startsWith('#/stage-display') && !location.hash.startsWith('#/confidence')) {
  void startSourcePersistence()
}

const root = document.getElementById('root')!
ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
