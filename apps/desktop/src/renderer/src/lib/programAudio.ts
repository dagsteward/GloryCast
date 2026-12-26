import { getAudioMixer } from '../hooks/useAudioMixer'
import { useAudioRoutingStore } from '../stores/audioRoutingStore'

/**
 * The track the stream or the recording should carry.
 *
 * Falls back to the master whenever the chosen bus has gone — a bus removed
 * mid-service must not take the broadcast's sound with it, so silence is
 * never a possible outcome of this function.
 */
export function programAudioTrack(kind: 'stream' | 'record'): MediaStreamTrack | null {
  const mixer = getAudioMixer()
  if (!mixer) return null
  const { streamBusId, recordBusId } = useAudioRoutingStore.getState()
  const busId = kind === 'stream' ? streamBusId : recordBusId
  if (busId) {
    const track = mixer.auxTrack(busId)
    if (track) return track
  }
  return mixer.outputTrack
}
