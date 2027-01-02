import { contextBridge, ipcRenderer } from 'electron'

// Expose a safe, typed API to the renderer process
contextBridge.exposeInMainWorld('glorycast', {
  store: {
    get: (key: string) => ipcRenderer.invoke('store:get', key),
    set: (key: string, value: unknown) => ipcRenderer.invoke('store:set', key, value),
    delete: (key: string) => ipcRenderer.invoke('store:delete', key),
  },

  dialog: {
    openFile: (filters?: Electron.FileFilter[]) => ipcRenderer.invoke('dialog:openFile', filters),
    openFiles: (filters?: Electron.FileFilter[]) => ipcRenderer.invoke('dialog:openFiles', filters),
    openDirectory: () => ipcRenderer.invoke('dialog:openDirectory'),
    saveFile: (options?: Electron.SaveDialogOptions) => ipcRenderer.invoke('dialog:saveFile', options),
  },

  system: {
    stats: () => ipcRenderer.invoke('system:stats'),
  },

  copyText: (text: string): Promise<boolean> => ipcRenderer.invoke('app:copy-text', text),

  server: {
    get: (): Promise<string> => ipcRenderer.invoke('app:get-server-url'),
    set: (url: string): Promise<{ ok: boolean; error?: string; restartRequired?: boolean }> =>
      ipcRenderer.invoke('app:set-server-url', url),
  },

  licence: {
    status: () => ipcRenderer.invoke('licence:status'),
    deviceId: () => ipcRenderer.invoke('licence:device-id'),
    activate: (key: string) => ipcRenderer.invoke('licence:activate', key),
    deactivate: () => ipcRenderer.invoke('licence:deactivate'),
    addMachines: (key?: string) => ipcRenderer.invoke('licence:add-machines', key),
  },

  call: {
    openRoom:  (label?: string) => ipcRenderer.invoke('call:open-room', label),
    dropGuest: (room: string, identity: string) =>
      ipcRenderer.invoke('call:drop-guest', room, identity),
  },

  updates: {
    current: () => ipcRenderer.invoke('update:version'),
    state: () => ipcRenderer.invoke('update:state'),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    /** Quits and runs the installer. Refused by main while anything is on air. */
    install: () => ipcRenderer.invoke('update:install'),
    /** Returns its own unsubscribe; a listener left attached outlives the panel. */
    onState: (fn: (s: unknown) => void) => {
      const handler = (_e: unknown, s: unknown) => fn(s)
      ipcRenderer.on('update:state', handler)
      return () => ipcRenderer.removeListener('update:state', handler)
    },
  },

  whisper: {
    availability: () => ipcRenderer.invoke('whisper:availability'),
    modelsDir: () => ipcRenderer.invoke('whisper:models-dir'),
    transcribe: (payload: { wav: ArrayBuffer; model: string; prompt: string }) =>
      ipcRenderer.invoke('whisper:transcribe', payload),
    downloadModel: (model: string) => ipcRenderer.invoke('whisper:download-model', model),
    cancelDownload: () => ipcRenderer.invoke('whisper:cancel-download'),
    /**
     * Progress while a model downloads. Returns its own unsubscribe, because
     * a listener left attached to a closed panel leaks and then fires into a
     * component that no longer exists.
     */
    onDownloadProgress: (
      fn: (p: { model: string; receivedMb: number; totalMb: number; percent: number }) => void,
    ) => {
      const handler = (_e: unknown, p: Parameters<typeof fn>[0]) => fn(p)
      ipcRenderer.on('whisper:download-progress', handler)
      return () => ipcRenderer.removeListener('whisper:download-progress', handler)
    },

    /** Whether this machine has a speech engine, and can fetch one. */
    engineState: (): Promise<{ present: boolean; downloadable: boolean; advice: string }> =>
      ipcRenderer.invoke('whisper:engine-state'),
    downloadEngine: (): Promise<{ ok: true; path: string } | { ok: false; error: string }> =>
      ipcRenderer.invoke('whisper:download-engine'),
    onEngineProgress: (
      fn: (p: { receivedMb: number; totalMb: number; percent: number }) => void,
    ) => {
      const handler = (_e: unknown, p: Parameters<typeof fn>[0]) => fn(p)
      ipcRenderer.on('whisper:engine-progress', handler)
      return () => ipcRenderer.removeListener('whisper:engine-progress', handler)
    },
  },

  ndi: {
    /** Find NDI senders advertising on the local network. */
    discover: (ms?: number) => ipcRenderer.invoke('ndi:discover', ms),
    /** Whether the NDI runtime needed to RECEIVE a sender is installed. */
    runtime: () => ipcRenderer.invoke('ndi:runtime'),
    /** Whether frames can actually be pulled, not merely whether a sender exists. */
    receiveAvailable: () => ipcRenderer.invoke('ndi:receive-available'),
    open:  (payload: { id: string; name: string; url?: string }) => ipcRenderer.invoke('ndi:open', payload),
    close: (id: string) => ipcRenderer.invoke('ndi:close', id),
    stats: (id: string) => ipcRenderer.invoke('ndi:stats', id),
    /** Raw RGBA frames. Returns an unsubscribe. */
    onFrame: (cb: (f: { id: string; width: number; height: number; data: Uint8Array }) => void) => {
      const h = (_e: unknown, f: { id: string; width: number; height: number; data: Uint8Array }) => cb(f)
      ipcRenderer.on('ndi:frame', h)
      return () => ipcRenderer.removeListener('ndi:frame', h)
    },

    /** Sound from a received source, when it carries any. */
    onAudio: (cb: (f: { id: string; channels: number; samples: number; rate: number; stride: number; data: Uint8Array }) => void) => {
      const h = (_e: unknown, f: { id: string; channels: number; samples: number; rate: number; stride: number; data: Uint8Array }) => cb(f)
      ipcRenderer.on('ndi:audio', h)
      return () => ipcRenderer.removeListener('ndi:audio', h)
    },

    /* Sending GloryCast's own output, so Zoom and Teams can take it as a
       camera through NDI Virtual Input. */
    send: {
      /** Whether this machine can send at all, and why not if it cannot. */
      available: (): Promise<{ ok: boolean; runtime: string | null; error: string | null }> =>
        ipcRenderer.invoke('ndi:send:available'),
      start: (args: { id: string; name: string; width: number; height: number; fps: number }):
        Promise<{ ok: boolean; error: string | null }> => ipcRenderer.invoke('ndi:send:start', args),
      /** Fire-and-forget: a frame must not wait on a round trip. */
      frame: (args: { id: string; width: number; height: number; data: Uint8Array }): void =>
        ipcRenderer.send('ndi:send:frame', args),
      /** Also fire-and-forget: audio that waits on a round trip is audio that drops out. */
      audio: (args: {
        id: string; channels: number; samples: number; rate: number; data: Uint8Array
      }): void => ipcRenderer.send('ndi:send:audio', args),
      stop: (id: string): Promise<boolean> => ipcRenderer.invoke('ndi:send:stop', id),
      status: (): Promise<Array<{
        id: string; name: string; width: number; height: number
        fps: number; sent: number; audioSamples: number; connections: number
      }>> => ipcRenderer.invoke('ndi:send:status'),
    },
  },

  clips: {
    /** Cut the last `seconds` of a feed out of its rolling buffer. */
    /** Create and clear a feed's buffer directory; returns its path. */
    prepare: (feed: string) => ipcRenderer.invoke('clips:prepare', feed),
    grab: (feed: string, seconds: number, label?: string) =>
      ipcRenderer.invoke('clips:grab', feed, seconds, label),
    list: () => ipcRenderer.invoke('clips:list'),
    dir: () => ipcRenderer.invoke('clips:dir'),
    reveal: (path?: string) => ipcRenderer.invoke('clips:reveal', path),
  },

  encoder: {
    available: () => ipcRenderer.invoke('encoder:available'),
    // Every call names a programme feed, because a vertical feed is its own
    // encode at its own bitrate, not a second destination on the wide one.
    state: (feed?: string) => ipcRenderer.invoke('encoder:state', feed),
    start: (feed: string, config: unknown) => ipcRenderer.invoke('encoder:start', feed, config),
    /** The last lines FFmpeg printed, so a stuck stream can explain itself. */
    diagnostics: (feed?: string) => ipcRenderer.invoke('encoder:diagnostics', feed),
    /** Omit the feed to stop every one of them. */
    stop: (feed?: string) => ipcRenderer.invoke('encoder:stop', feed),
    /**
     * FFmpeg's own progress, per feed.
     *
     * Returns its own unsubscribe rather than going through the generic
     * on()/off() pair below: on() registers a wrapper around the callback and
     * off() is handed the original, so removeListener never matches it and
     * the listener leaks for the life of the window.
     */
    onStats: (fn: (p: { feed: string; stats: unknown }) => void) => {
      const handler = (_e: unknown, p: { feed: string; stats: unknown }) => fn(p)
      ipcRenderer.on('encoder:stats', handler)
      return () => ipcRenderer.removeListener('encoder:stats', handler)
    },
    // Fire-and-forget: a promise per media chunk would add needless overhead
    // at ~4 chunks a second for the whole service.
    chunk: (feed: string, data: ArrayBuffer) => ipcRenderer.send('encoder:chunk', feed, data),
  },

  /** Web pages as video sources — alert boxes, chat overlays, widgets. */
  /** Whether anything on this machine can offer our NDI output as a camera. */
  virtualInput: {
    detect: () => ipcRenderer.invoke('virtual-input:detect') as Promise<{
      installed: boolean; cameraName: string | null; download: string; hint: string
    }>,
  },

  presentation: {
    /** Convert a deck to PDF using whatever converter the machine has. */
    convert: (path: string) => ipcRenderer.invoke('presentation:convert', path) as
      Promise<{ ok: boolean; pdf?: string; error?: string }>,
    read: (path: string) => ipcRenderer.invoke('presentation:read', path) as Promise<ArrayBuffer>,
  },

  browserSource: {
    create: (id: string, url: string, width: number, height: number, player?: boolean) =>
      ipcRenderer.invoke('browser-source:create', id, url, width, height, player),
    /** A short-lived id this window can capture the page with. */
    captureId: (id: string): Promise<string | null> => ipcRenderer.invoke('browser-source:capture-id', id),
    /** Play, pause, seek or set the volume of an online video. */
    media: (id: string, cmd: unknown) => ipcRenderer.invoke('browser-source:media', id, cmd),
    onMedia: (cb: (f: { id: string }) => void) => {
      const h = (_e: unknown, f: { id: string }) => cb(f)
      ipcRenderer.on('browser-source:media', h)
      return () => ipcRenderer.removeListener('browser-source:media', h)
    },
    destroy: (id: string) => ipcRenderer.invoke('browser-source:destroy', id),
    reload: (id: string) => ipcRenderer.invoke('browser-source:reload', id),
    /** Replay one mouse or keyboard event into the offscreen page. */
    input: (id: string, event: unknown) => ipcRenderer.invoke('browser-source:input', id, event),
    navigate: (id: string, url: string) => ipcRenderer.invoke('browser-source:navigate', id, url),
    history: (id: string, dir: 'back' | 'forward') => ipcRenderer.invoke('browser-source:history', id, dir),
    scroll: (id: string, dx: number, dy: number) => ipcRenderer.invoke('browser-source:scroll', id, dx, dy),
    /** Where the page has got to, so an address bar can follow it. */
    onNav: (cb: (f: { id: string; url: string; title: string; canGoBack: boolean; canGoForward: boolean; loading: boolean }) => void) => {
      const h = (_e: unknown, f: Parameters<typeof cb>[0]) => cb(f)
      ipcRenderer.on('browser-source:nav', h)
      return () => ipcRenderer.removeListener('browser-source:nav', h)
    },
    /** A page that failed to load, so the operator is not left guessing. */
    onError: (cb: (f: { id: string; error: string }) => void) => {
      const h = (_e: unknown, f: { id: string; error: string }) => cb(f)
      ipcRenderer.on('browser-source:error', h)
      return () => ipcRenderer.removeListener('browser-source:error', h)
    },
  },

  assets: {
    read: (rel: string) => ipcRenderer.invoke('assets:read', rel),
  },

  recordings: {
    path:   (label?: string) => ipcRenderer.invoke('recordings:path', label),
    dir:    () => ipcRenderer.invoke('recordings:dir'),
    list:   () => ipcRenderer.invoke('recordings:list'),
    reveal: (path?: string) => ipcRenderer.invoke('recordings:reveal', path),
  },

  bible: {
    list: () => ipcRenderer.invoke('bible:list'),
    libraryDir: () => ipcRenderer.invoke('bible:library-dir'),
    import: () => ipcRenderer.invoke('bible:import'),
    remove: (id: string) => ipcRenderer.invoke('bible:remove', id),
    verse: (payload: { translation: string; book: string; chapter: number; verse?: number; endVerse?: number }) =>
      ipcRenderer.invoke('bible:verse', payload),
    chapter: (payload: { translation: string; book: string; chapter: number }) =>
      ipcRenderer.invoke('bible:chapter', payload),
    search: (payload: {
      translation: string
      query: string
      limit?: number
      offset?: number
      mode?: 'all' | 'any' | 'phrase'
      caseSensitive?: boolean
      wholeWord?: boolean
      testament?: 'OT' | 'NT' | 'both'
      books?: string[]
    }) => ipcRenderer.invoke('bible:search', payload),
  },

  bibleApi: {
    keyStatus: () => ipcRenderer.invoke('bibleapi:key-status'),
    setKey: (key: string) => ipcRenderer.invoke('bibleapi:key-set', key),
    list: () => ipcRenderer.invoke('bibleapi:list'),
    verse: (payload: { bibleId: string; book: string; chapter: number; verse?: number; endVerse?: number }) =>
      ipcRenderer.invoke('bibleapi:verse', payload),
    download: (payload: { bibleId: string; abbreviation: string; name: string }) =>
      ipcRenderer.invoke('bibleapi:download', payload),
  },

  media: {
    /** A playable address for a media file on disk, or null if it has gone. */
    open: (filePath: string): Promise<string | null> => ipcRenderer.invoke('media:open', filePath),
    list: () => ipcRenderer.invoke('media:list'),
    add: () => ipcRenderer.invoke('media:add'),
    addFolder: () => ipcRenderer.invoke('media:addFolder'),
    remove: (id: string) => ipcRenderer.invoke('media:remove', id),
    reveal: (id: string) => ipcRenderer.invoke('media:reveal', id),
    rescan: () => ipcRenderer.invoke('media:rescan'),
  },

  shell: {
    openPath: (path: string) => ipcRenderer.invoke('shell:openPath', path),
    openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
  },

  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    maximize: () => ipcRenderer.send('window:maximize'),
    close: () => ipcRenderer.send('window:close'),
    setFullscreen: (fullscreen: boolean) => ipcRenderer.send('window:setFullscreen', fullscreen),
    openStageDisplay: () => ipcRenderer.send('open-stage-display'),
    closeStageDisplay: () => ipcRenderer.send('close-stage-display'),
    openBibleDisplay: () => ipcRenderer.send('open-bible-display'),
    closeBibleDisplay: () => ipcRenderer.send('close-bible-display'),
  },

  bibleDisplay: {
    /** Push a verse to the projection window, or null text to clear it. */
    send: (payload: {
      text: string | null; reference: string | null
      translation: string | null; mode: 'full' | 'lower-third'
    }) => ipcRenderer.send('bible:display', payload),
  },

  stage: {
    // Fire-and-forget: the main process relays this to the stage-display
    // window (a separate renderer process) on every change, so a promise per
    // update would just add latency to a live confidence monitor.
    send: (payload: unknown) => ipcRenderer.send('stage:update', payload),
  },

  on: (channel: string, callback: (...args: unknown[]) => void) => {
    const validChannels = [
      'stream-stats', 'stream-started', 'stream-ended',
      'frame', 'device-stopped', 'media-ready',
      'scripture-detected', 'transcription-update',
      'encoder:stats', 'encoder:state', 'encoder:error', 'encoder:ended',
      'stage:update', 'bibleapi:progress', 'bible:display',
    ]
    if (validChannels.includes(channel)) {
      ipcRenderer.on(channel, (_event, ...args) => callback(...args))
    }
  },

  off: (channel: string, callback: (...args: unknown[]) => void) => {
    ipcRenderer.removeListener(channel, callback as never)
  },
})
