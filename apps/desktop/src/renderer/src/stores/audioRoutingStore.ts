import { create } from 'zustand'

/**
 * Which mix the stream and the recording take their sound from.
 *
 * `null` means the master — what the room hears, and the right default.
 * Pointing either at an aux bus lets the broadcast carry a different mix:
 * a clean feed with no talkback, or an archive without the house PA.
 *
 * Stream and recording are chosen separately on purpose. Wanting the
 * archive clean is not the same as wanting the broadcast clean.
 */
interface AudioRoutingState {
  streamBusId: string | null
  recordBusId: string | null
  setStreamBus: (id: string | null) => void
  setRecordBus: (id: string | null) => void
}

const KEY = 'gc-audio-routing'

function load(): { streamBusId: string | null; recordBusId: string | null } {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const j = JSON.parse(raw) as Partial<AudioRoutingState>
      return {
        streamBusId: typeof j.streamBusId === 'string' ? j.streamBusId : null,
        recordBusId: typeof j.recordBusId === 'string' ? j.recordBusId : null,
      }
    }
  } catch { /* a corrupt entry must not stop the app opening */ }
  return { streamBusId: null, recordBusId: null }
}

function save(s: { streamBusId: string | null; recordBusId: string | null }): void {
  try { localStorage.setItem(KEY, JSON.stringify(s)) } catch { /* a full quota must not stop a show */ }
}

export const useAudioRoutingStore = create<AudioRoutingState>((set, get) => ({
  ...load(),
  setStreamBus: id => { set({ streamBusId: id }); save({ ...get(), streamBusId: id }) },
  setRecordBus: id => { set({ recordBusId: id }); save({ ...get(), recordBusId: id }) },
}))
