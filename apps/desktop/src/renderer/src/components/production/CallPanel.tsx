import { useState } from 'react'
import { refuseGuests } from '../../lib/limits'
import { PhoneCall, PhoneOff, Copy, Check, UserMinus, Loader2, Mic } from 'lucide-react'
import { copyText } from '../../lib/copyText'
import { useCallStore, type CallApi } from '../../stores/callStore'
import { useMediaEngine } from '../../hooks/useMediaEngine'
import { getAudioMixer } from '../../hooks/useAudioMixer'
import { getCompositor } from '../../hooks/useCompositor'
import { cn } from '../../lib/utils'
import { apiUrl } from '../../lib/api'

/**
 * Remote guests, from the operator's side.
 *
 * Opening a call gives you a link to send. Whoever opens it on a phone or a
 * laptop appears here, and in the source list, as an ordinary source -- so
 * a guest goes to preview and programme through the buttons already in
 * front of you, not a separate path that behaves differently when it
 * matters.
 */
/** A room on localhost exists only on this machine; no guest can reach it. */
function isLoopback(url: string | null): boolean {
  if (!url) return false
  try {
    const h = new URL(url).hostname
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.localhost')
  } catch {
    return false
  }
}

export function CallPanel() {
  const { room, guestUrl, connected, connecting, error, guests, open, close, drop } = useCallStore()
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)

  /* Everything the call needs from the rest of the app, gathered here so the
     store never reaches into the engine itself. */
  const api: CallApi = {
    createRoom: async () => {
      // The desktop app asks the main process, which holds the licence key
      // and never hands it to this window. In a plain browser there is no
      // bridge and no licence, so it asks the API directly -- which works
      // for a signed-in console and says so plainly when it does not.
      // Checked before the room is created, not after: opening a LiveKit
      // room costs the server something, and a guest should never be sent
      // a link into a call this copy may not hold.
      const locked = refuseGuests()
      if (locked) throw new Error(locked)

      const bridge = window.glorycast?.call
      if (bridge) {
        const res = await bridge.openRoom()
        if (!res.ok) throw new Error(res.error)
        return res.data
      }

      const r = await fetch(apiUrl('calls'), { method: 'POST' })
      if (r.status === 401 || r.status === 403) {
        throw new Error('Not signed in, and this window holds no licence, so it cannot open a call.')
      }
      if (!r.ok) throw new Error('The studio could not open a room. Is the server running?')
      const body = await r.json()
      const data = body.data ?? body
      if (!data?.hostToken) throw new Error('The server did not return a host token.')
      return data
    },
    addSource:    (id, label, stream) => useMediaEngine.getState().addRemoteStream(id, label, stream),
    removeSource: (id) => useMediaEngine.getState().removeSource(id),
    addChannel:   (id, label, stream) => { getAudioMixer()?.addChannel(id, label, stream) },
    removeChannel:(id) => { getAudioMixer()?.removeChannel(id) },
    openReturn:   (id) => getAudioMixer()?.openReturn(id) ?? new MediaStream(),
    closeReturn:  (id) => { getAudioMixer()?.closeReturn(id) },
    programVideoTrack: () => {
      const c = getCompositor()?.canvas
      return c ? c.captureStream(30).getVideoTracks()[0] ?? null : null
    },
  }

  const copy = async () => {
    if (!guestUrl) return
    if (await copyText(guestUrl)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
      return
    }
    // Showing a tick that meant nothing taught the operator the button was
    // broken, which it was.
    setCopyFailed(true)
    setTimeout(() => setCopyFailed(false), 2600)
  }

  return (
    <div className="card-premium p-3 space-y-2.5">
      <div className="flex items-center justify-between">
        <h3 className="text-[11px] font-semibold tracking-wider text-white/70 uppercase">
          Remote guests
        </h3>
        {connected && (
          <span className="text-[10px] text-emerald-300/90 font-mono">{room}</span>
        )}
      </div>

      {!connected && (
        <>
          <p className="text-[11px] leading-relaxed text-white/45">
            Open a call and send the link. Guests join from a browser — nothing to
            install — and arrive here as sources you can put on air.
          </p>
          <button
            onClick={() => void open(api)}
            disabled={connecting}
            className="w-full h-8 rounded-md bg-purple-600 hover:bg-purple-500
                       disabled:opacity-50 text-[12px] font-semibold
                       flex items-center justify-center gap-1.5"
          >
            {connecting
              ? <><Loader2 size={13} className="animate-spin" /> Opening…</>
              : <><PhoneCall size={13} /> Open a call</>}
          </button>
        </>
      )}

      {error && (
        <p className="text-[11px] text-red-300/90 leading-relaxed">{error}</p>
      )}

      {connected && (
        <>
          <div className="flex items-center gap-1.5">
            <input
              readOnly
              value={guestUrl ?? ''}
              onFocus={e => e.currentTarget.select()}
              className="flex-1 min-w-0 h-7 px-2 rounded bg-black/30 border border-white/10
                         text-[10.5px] font-mono text-white/70"
            />
            <button
              onClick={copy}
              title="Copy the guest link"
              className="h-7 w-7 grid place-items-center rounded bg-white/[0.06]
                         hover:bg-white/[0.12] text-white/70"
            >
              {copied ? <Check size={12} className="text-emerald-300" /> : <Copy size={12} />}
            </button>
          </div>

          {copyFailed && (
            <p className="text-[10.5px] text-amber-300/90 leading-relaxed">
              Could not reach the clipboard. Select the link above and press
              Ctrl+C.
            </p>
          )}

          {isLoopback(guestUrl) && (
            <p className="text-[10.5px] text-amber-300/90 leading-relaxed">
              This link points at a server on this machine, so a phone or a
              remote guest cannot open it. Start GloryCast with
              <span className="font-mono text-white/70"> GLORYCAST_API_URL </span>
              set to your public server to invite real guests.
            </p>
          )}

          {guests.length === 0 ? (
            <p className="text-[11px] text-white/40 leading-relaxed">
              Waiting for someone to join. They hear the show without their own
              voice coming back at them.
            </p>
          ) : (
            <ul className="space-y-1">
              {guests.map(g => (
                <li
                  key={g.id}
                  className="flex items-center gap-2 h-8 px-2 rounded bg-white/[0.04]"
                >
                  <span className={cn('h-1.5 w-1.5 rounded-full shrink-0',
                    g.speaking ? 'bg-emerald-400' : 'bg-white/25')} />
                  <span className="flex-1 min-w-0 truncate text-[11.5px] text-white/85">
                    {g.name}
                  </span>
                  {g.hasAudio && <Mic size={11} className="text-white/35 shrink-0" />}
                  <button
                    onClick={() => void drop(g.id)}
                    title={`Remove ${g.name} from the call`}
                    className="h-5 w-5 grid place-items-center rounded
                               text-white/35 hover:text-red-300 hover:bg-red-500/10"
                  >
                    <UserMinus size={11} />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <button
            onClick={() => void close()}
            className="w-full h-7 rounded-md bg-white/[0.06] hover:bg-red-500/15
                       text-[11.5px] text-white/70 hover:text-red-300
                       flex items-center justify-center gap-1.5"
          >
            <PhoneOff size={12} /> End the call
          </button>
        </>
      )}
    </div>
  )
}
