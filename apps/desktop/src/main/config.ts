// ─────────────────────────────────────────────────────────────────────────────
// Main-process API configuration.
//
// This is NOT the same mechanism as the renderer's VITE_API_URL. The renderer
// is bundled by Vite, which substitutes import.meta.env.VITE_API_URL with a
// literal string at build time — that value survives into the packaged app.
//
// The main process is compiled with plain tsc, which does no such
// substitution. Code here that reads process.env.VITE_API_URL is reading the
// environment of whoever launches the app — for a customer who double-clicks
// an installed .exe, that is empty. It would silently fall back to
// localhost:3001 in every packaged build, regardless of what the renderer was
// built to point at.
//
// The fix is the same one used for LICENSE_PUBLIC_KEY: a literal committed to
// source, intentionally changed for a release, overridable by an environment
// variable for local development and staging.
// ─────────────────────────────────────────────────────────────────────────────

const isDev = process.env.NODE_ENV === 'development'

/**
 * An operator must be able to point the app at their server without editing
 * source or remembering an environment variable. In development the default
 * is localhost, which is right for the API and wrong for a guest link — a
 * phone cannot open it — so this has to be changeable from Settings.
 *
 * Read once at startup, so a change needs a restart. Mid-session rebinding
 * would move an in-flight call's room out from under it.
 */
function stored(): string | null {
  try {
    // Required lazily: electron-store touches app paths, and this module is
    // imported before the app is ready.
    const { app } = require('electron') as typeof import('electron')
    const { join } = require('path') as typeof import('path')
    const { readFileSync, existsSync } = require('fs') as typeof import('fs')
    const f = join(app.getPath('userData'), 'config.json')
    if (!existsSync(f)) return null
    const v = JSON.parse(readFileSync(f, 'utf8'))?.apiUrl
    return typeof v === 'string' && v.trim() ? v.trim() : null
  } catch {
    return null
  }
}

/** Origin of the GloryCast API, no trailing slash. */
export const API_BASE_URL = (
  process.env.GLORYCAST_API_URL
  ?? stored()
  ?? (isDev ? 'http://localhost:3001' : 'https://glorycastbackend-production.up.railway.app')
).replace(/\/+$/, '')
