import { useMediaEngine, getStream } from '../hooks/useMediaEngine'
import { getAudioMixer } from '../hooks/useAudioMixer'

/** Channels this file created. Guests are added and removed by the call
 *  code, and are not ours to take away. */
const ours = new Set<string>()

/**
 * Keep one mixer channel for every source that carries sound.
 *
 * Runs for the life of the app rather than inside a page. It used to live in
 * the two pages that draw a mixer, so a source whose sound arrived while the
 * operator was elsewhere had no channel, and was silent on air, until they
 * happened to open one of them. Nothing removed a channel either, so a
 * deleted source left a dead strip on the desk.
 */
export function syncMixerChannels(): void {
  const { sources } = useMediaEngine.getState()
  const present = new Set(sources.map(s => s.id))

  for (const id of [...ours]) {
    if (present.has(id)) continue
    getAudioMixer()?.removeChannel(id)
    ours.delete(id)
  }

  for (const s of sources) {
    const stream = getStream(s.id)
    if (!stream || stream.getAudioTracks().length === 0) continue
    const mixer = getAudioMixer()
    if (!mixer) return
    if (!mixer.hasChannel(s.id) && mixer.addChannel(s.id, s.label, stream)) ours.add(s.id)
    // Chromium starts the desk asleep. Left until somebody touched a fader,
    // meters stayed flat on a source that was playing perfectly well.
    if (!mixer.running) void mixer.resume().catch(() => { /* needs a click first; the next change retries */ })
    mixer.setLabel(s.id, s.label)
    // A microphone in this room must stay off the speaker-safe monitor, or
    // listening to the mix feeds the speakers back into it.
    mixer.setChannelIsLocalMic(s.id, s.type === 'microphone' || s.type === 'camera')
  }
}

export function startMixerSync(): void {
  syncMixerChannels()
  let last = useMediaEngine.getState().sources
  useMediaEngine.subscribe(st => {
    if (st.sources === last) return
    last = st.sources
    syncMixerChannels()
  })
}
