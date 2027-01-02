import type { GloryCastAPI } from '../types/global'
// Provides a no-op window.glorycast API so the renderer works in browser dev mode
/** Channel → handlers, for the browser-mode emitter below. */
const _listeners: Record<string, Array<(...args: unknown[]) => void>> = {}

if (typeof window !== 'undefined' && !window.glorycast) {
  // Declared one field wider than GloryCastAPI rather than widening the
  // interface itself: `emit` below is the stub's own fan-out, so that
  // window.glorycast.emit(channel, payload) can drive handlers from the
  // console in browser dev mode. Putting it on GloryCastAPI would tell
  // renderer code it may call something the real preload does not have.
  // Annotating the target, not casting the literal, keeps every callback's
  // parameters inferred from the interface.
  const stub: GloryCastAPI & { emit: (channel: string, payload: unknown) => void } = {
    store: {
      get: async () => null,
      set: async () => {},
      delete: async () => {},
    },
    dialog: {
      openFile: async () => null,
      openFiles: async () => [],
      openDirectory: async () => null,
      saveFile: async () => null,
    },
    // The media library is backed by the main process, so in a browser there
    // is nothing to list. Empty results rather than a missing member: this
    // was absent entirely, so browser dev mode threw on the first call into
    // window.glorycast.media — invisible until the renderer was type-checked.
    media: {
      list:      async () => [],
      add:       async () => [],
      addFolder: async () => [],
      remove:    async () => false,
      reveal:    async () => {},
      rescan:    async () => [],
      open: async () => null,
    },
    shell: {
      openPath: async () => '',
      openExternal: async (url) => { window.open(url, '_blank') },
    },
    window: {
      minimize: () => {},
      maximize: () => {},
      close: () => {},
      setFullscreen: () => {},
      openStageDisplay: () => {},
      closeStageDisplay: () => {},
      openBibleDisplay: () => {},
      closeBibleDisplay: () => {},
    },
    // In the browser there's no separate stage-display window/process, so
    // there's nothing to relay to — this only needs to not crash callers.
    stage: {
      send: () => {},
    },
    bibleDisplay: {
      send: () => {},
    },
    // A real (if tiny) emitter rather than no-ops. The stage and scripture
    // display windows are driven entirely by these events, so with no-ops they
    // could never be exercised outside Electron — which is precisely where
    // their layout is easiest to iterate on. `window.glorycast.emit(channel,
    // payload)` from the console now drives them exactly as the main process
    // would.
    on: (channel, callback) => {
      (_listeners[channel] ??= []).push(callback)
    },
    off: (channel, callback) => {
      _listeners[channel] = (_listeners[channel] ?? []).filter(fn => fn !== callback)
    },
    emit: (channel: string, payload: unknown) => {
      for (const fn of _listeners[channel] ?? []) fn(payload)
    },
  }
  window.glorycast = stub
}
