import { create } from 'zustand'
import { API_ORIGIN, apiUrl } from '../lib/api'
import {
  Room, RoomEvent, Track, LocalAudioTrack, LocalVideoTrack,
  type RemoteParticipant, type RemoteTrack, type RemoteTrackPublication,
} from 'livekit-client'

/**
 * Remote guests, joining from a browser.
 *
 * The host sits in a LiveKit room as an ordinary participant with admin
 * rights. Each guest who joins becomes a source in the switcher like any
 * camera, so they go to preview and programme through the same buttons --
 * a guest that needed its own routing would behave differently under
 * pressure, which is exactly when nobody can afford to think about it.
 *
 * What goes back the other way is the part worth getting right. Each guest
 * is sent a mix-minus return built by the audio desk (see AudioMixer), and
 * one shared programme picture. Audio has to be per-guest; video does not,
 * because seeing yourself is normal and hearing yourself late is not.
 */

export interface Guest {
  /** The LiveKit identity, and the source/channel id in the switcher. */
  id: string
  name: string
  hasVideo: boolean
  hasAudio: boolean
  /** Decibels of their own return feed, 0 = muted by the operator. */
  speaking: boolean
  joinedAt: number
}

interface CallState {
  room: string | null
  guestUrl: string | null
  connected: boolean
  connecting: boolean
  error: string | null
  guests: Guest[]

  /** Opened by the UI; the engine wiring is injected so the store stays thin. */
  open: (api: CallApi) => Promise<void>
  close: () => Promise<void>
  drop: (id: string) => Promise<void>
}

/**
 * What the store needs from the rest of the app. Passed in rather than
 * imported so this file never reaches into the media engine directly --
 * the call should not be able to break the desk by accident.
 */
export interface CallApi {
  /** POST /calls -> { room, url, hostToken, guestPath } */
  createRoom: () => Promise<{ room: string; url: string; hostToken: string; guestPath: string }>
  /** Register a guest's stream as a switcher source. */
  addSource: (id: string, label: string, stream: MediaStream) => void
  removeSource: (id: string) => void
  /** Put the guest's audio on the desk, and open their return. */
  addChannel: (id: string, label: string, stream: MediaStream) => void
  removeChannel: (id: string) => void
  openReturn: (id: string) => MediaStream
  closeReturn: (id: string) => void
  /** The composed programme picture, for the return video. */
  programVideoTrack: () => MediaStreamTrack | null
}

let _room: Room | null = null
/** Per-guest return publications, so they can be unpublished on leave. */
const _returns = new Map<string, LocalAudioTrack>()

/**
 * One silent <audio> per guest, holding their remote audio track.
 *
 * Chromium will not pump a remote WebRTC audio track into Web Audio unless
 * that track is also attached to a media element that is playing. Without
 * one, createMediaStreamSource yields a channel that is wired correctly,
 * meters at silence and is heard by nobody — while the video, which does
 * not go through Web Audio, works perfectly and makes it look as though
 * the call is fine.
 *
 * These are muted and at zero volume: they exist to keep the decoder
 * running, not to be heard. The sound the operator hears comes off the
 * audio desk, so playing these as well would double every guest.
 */
const _sinks = new Map<string, HTMLAudioElement>()

function keepAudioFlowing(id: string, track: MediaStreamTrack): void {
  let el = _sinks.get(id)
  if (!el) {
    el = new Audio()
    // Muted so the autoplay policy cannot refuse it, and silent anyway.
    el.muted = true
    el.volume = 0
    el.autoplay = true
    _sinks.set(id, el)
  }
  el.srcObject = new MediaStream([track])
  // A refusal here is not fatal on its own — startAudio() on the room is
  // the other half of the same unlock — so it must not take the join down.
  void el.play().catch(() => { /* the room-level unlock may still cover it */ })
}

function dropAudioSink(id: string): void {
  const el = _sinks.get(id)
  if (!el) return
  el.pause()
  el.srcObject = null
  _sinks.delete(id)
}
let _programVideo: LocalVideoTrack | null = null

export const useCallStore = create<CallState>((set, get) => ({
  room: null,
  guestUrl: null,
  connected: false,
  connecting: false,
  error: null,
  guests: [],

  open: async (api) => {
    if (get().connecting || get().connected) return
    set({ connecting: true, error: null })

    try {
      const { room, url, hostToken, guestPath } = await api.createRoom()

      const lk = new Room({ adaptiveStream: false, dynacast: false })
      _room = lk

      // ── A guest's tracks arriving ──
      // The other half of the unlock: LiveKit gates playback of every
      // remote track until this is called, and it can only succeed off the
      // gesture that opened the call.
      try { await lk.startAudio() } catch { /* the per-track sinks cover it */ }

      lk.on(RoomEvent.TrackSubscribed, (
        track: RemoteTrack, _pub: RemoteTrackPublication, participant: RemoteParticipant,
      ) => {
        const id = participant.identity
        const name = participant.name || 'Guest'

        // Collect whatever this guest has published so far into one stream.
        const stream = new MediaStream()
        for (const p of participant.trackPublications.values()) {
          if (p.track?.mediaStreamTrack) stream.addTrack(p.track.mediaStreamTrack)
        }

        api.addSource(id, name, stream)

        if (track.kind === Track.Kind.Audio) {
          // Before the channel: the desk reads the track the moment it is
          // added, and reads silence if the decoder is not yet running.
          if (track.mediaStreamTrack) keepAudioFlowing(id, track.mediaStreamTrack)
          api.addChannel(id, name, stream)
          // Their return can only be opened once their channel exists, or
          // the bus would be built without knowing to leave them out.
          void publishReturn(lk, api, id)
        }

        set(s => ({
          guests: [
            ...s.guests.filter(g => g.id !== id),
            {
              id, name,
              hasVideo: stream.getVideoTracks().length > 0,
              hasAudio: stream.getAudioTracks().length > 0,
              speaking: false,
              joinedAt: s.guests.find(g => g.id === id)?.joinedAt ?? Date.now(),
            },
          ],
        }))
      })

      lk.on(RoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
        const id = participant.identity
        api.removeSource(id)
        dropAudioSink(id)
        api.removeChannel(id)
        api.closeReturn(id)
        void unpublishReturn(lk, id)
        set(s => ({ guests: s.guests.filter(g => g.id !== id) }))
      })

      lk.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
        const live = new Set(speakers.map(p => p.identity))
        set(s => ({ guests: s.guests.map(g => ({ ...g, speaking: live.has(g.id) })) }))
      })

      lk.on(RoomEvent.Disconnected, () => {
        set({ connected: false, guests: [] })
      })

      await lk.connect(url, hostToken)

      // The programme picture, shared by every guest.
      const video = api.programVideoTrack()
      if (video) {
        _programVideo = new LocalVideoTrack(video)
        await lk.localParticipant.publishTrack(_programVideo, {
          name: 'program', simulcast: false,
        })
      }

      set({
        // Against the API origin, not this window's: the guest page is served
        // by the backend, and in a packaged build this window is a file:// URL
        // with no origin to resolve against at all.
        room, guestUrl: new URL(guestPath, API_ORIGIN).toString(),
        connected: true, connecting: false,
      })
    } catch (e) {
      set({
        connecting: false, connected: false,
        error: e instanceof Error ? e.message : 'Could not open the call',
      })
    }
  },

  close: async () => {
    const lk = _room
    _room = null
    _returns.clear()
    _programVideo = null
    set({ connected: false, connecting: false, room: null, guestUrl: null, guests: [] })
    for (const id of [..._sinks.keys()]) dropAudioSink(id)
    if (lk) { try { await lk.disconnect() } catch { /* already gone */ } }
  },

  drop: async (id) => {
    set(s => ({ guests: s.guests.filter(g => g.id !== id) }))
    // Removing them server-side is what actually ends their session; without
    // it they simply reconnect and reappear.
    const room = get().room
    if (!room) return
    try {
      const bridge = window.glorycast?.call
      if (bridge) await bridge.dropGuest(room, id)
      else await fetch(apiUrl(`calls/${room}/participants/${encodeURIComponent(id)}`),
        { method: 'DELETE' })
    } catch { /* they may already be gone */ }
  },
}))

/**
 * Send one guest their own return feed.
 *
 * Named for the guest, because every participant can see every published
 * track: the guest page subscribes to the one bearing its own identity and
 * leaves the rest alone. Without that each guest would receive every other
 * guest's return as well -- N copies of nearly the same mix.
 */
async function publishReturn(lk: Room, api: CallApi, id: string): Promise<void> {
  if (_returns.has(id)) return
  const stream = api.openReturn(id)
  const track = stream.getAudioTracks()[0]
  if (!track) return
  const local = new LocalAudioTrack(track)
  _returns.set(id, local)
  try {
    await lk.localParticipant.publishTrack(local, { name: `mix-${id}` })
  } catch {
    _returns.delete(id)
    api.closeReturn(id)
  }
}

async function unpublishReturn(lk: Room, id: string): Promise<void> {
  const local = _returns.get(id)
  if (!local) return
  _returns.delete(id)
  try { await lk.localParticipant.unpublishTrack(local) } catch { /* room gone */ }
}
