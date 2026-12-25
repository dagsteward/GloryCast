import { ipcMain } from 'electron'
import { API_BASE_URL } from './config'
import { licenceCredential } from './licensing'

/**
 * Opening a call, from the main process.
 *
 * The renderer could call the API itself, but then it would need the
 * licence key to prove the studio is entitled -- and the renderer is where
 * the UI and, in development, whatever the dev server serves both live.
 * The key stays here; the renderer gets back only a room name and the
 * tokens for that one room.
 */

interface RoomPayload {
  room: string
  url: string
  hostToken: string
  guestPath: string
}

type Result =
  | { ok: true; data: RoomPayload }
  | { ok: false; error: string }

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(`${API_BASE_URL}/api/v1/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export function registerCalls(): void {
  ipcMain.handle('call:open-room', async (_e, label?: string): Promise<Result> => {
    const credential = licenceCredential()
    if (!credential) {
      return {
        ok: false,
        error: 'Activate this machine on a licence to open a call. Settings → Licence.',
      }
    }

    try {
      const r = await post('calls', { label, ...credential })

      if (r.status === 401 || r.status === 403) {
        return {
          ok: false,
          error: 'This licence is not valid for calls. Check it under Settings → Licence.',
        }
      }
      if (!r.ok) {
        return { ok: false, error: `The call server answered ${r.status}.` }
      }

      const body = await r.json() as { data?: RoomPayload } & Partial<RoomPayload>
      const data = body.data ?? (body as RoomPayload)
      if (!data?.hostToken) return { ok: false, error: 'The server did not return a host token.' }
      return { ok: true, data }
    } catch {
      // No network is the ordinary case here, and it deserves plain words:
      // calls are the one part of this product that cannot work offline.
      return { ok: false, error: 'Could not reach the call server. Calls need an internet connection.' }
    }
  })

  ipcMain.handle('call:drop-guest', async (_e, room: string, identity: string): Promise<Result | { ok: boolean }> => {
    const credential = licenceCredential()
    if (!credential) return { ok: false }
    const q = new URLSearchParams(credential).toString()
    try {
      const r = await fetch(
        `${API_BASE_URL}/api/v1/calls/${encodeURIComponent(room)}/participants/${encodeURIComponent(identity)}?${q}`,
        { method: 'DELETE' })
      return { ok: r.ok }
    } catch {
      return { ok: false }
    }
  })
}
