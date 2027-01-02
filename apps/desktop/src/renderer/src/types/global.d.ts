export interface MediaAsset {
  id: string
  filePath: string
  name: string
  kind: 'video' | 'image' | 'audio'
  bytes: number
  addedAt: number
  missing?: boolean
}

/**
 * Types for the preload bridge exposed at `window.glorycast`.
 *
 * The renderer is built with esbuild and is not type-checked today, so this
 * file is currently documentation that a future `type-check` script will start
 * enforcing. Keep it in sync with src/preload/index.ts.
 *
 * `glorycast` is optional on purpose: the renderer also runs in a plain browser
 * during `npm run dev:renderer`, where no preload script exists. Every call
 * site must handle its absence.
 */

export interface GloryCastSystemStats {
  cpu: number
  gpu: number | null
  memoryUsedMb: number
  memoryTotalMb: number
  memoryPercent: number
}

/** What the confidence-monitor (stage display) window actually needs to render. */
export interface StagePayload {
  /** The verse/quote body on stage right now, or null when nothing is live. */
  body: string | null
  reference: string | null
  translation: string | null
  nextUp: string | null
  notes: string | null
}

/**
 * captureStream is a Chrome/Electron API that the DOM lib does not declare.
 * It is how every media source in this app becomes a MediaStream, so without
 * this the call sites had to cast to `any` — which switched off checking for
 * the rest of the expression too. Declaring it keeps the optional call,
 * because a browser without it returns undefined rather than throwing.
 */
declare global {
  interface HTMLMediaElement {
    captureStream?: (fps?: number) => MediaStream
  }
}

export interface GloryCastAPI {
  store: {
    get: (key: string) => Promise<unknown>
    set: (key: string, value: unknown) => Promise<void>
    delete: (key: string) => Promise<void>
  }
  dialog: {
    openFile: (filters?: unknown[]) => Promise<string | null>
    openFiles: (filters?: unknown[]) => Promise<string[]>
    openDirectory: () => Promise<string | null>
    saveFile: (options?: unknown) => Promise<string | null>
  }
  /**
   * Capabilities that exist only in the desktop app. They are absent in the
   * browser dev preview, and marking them optional forces every call site to
   * handle that rather than crashing — these cannot be meaningfully stubbed.
   */
  system?: {
    stats: () => Promise<GloryCastSystemStats>
  }
  licence?: {
    status: () => Promise<import('@glorycast/licensing').Entitlement>
    deviceId: () => Promise<string>
    activate: (key: string) => Promise<
      | { ok: true; entitlement: import('@glorycast/licensing').Entitlement }
      | { ok: false; error: string; seatsFull?: boolean }
    >
    deactivate: () => Promise<{ ok: true; entitlement: import('@glorycast/licensing').Entitlement }>
    /** Opens the pricing page and copies the key; the key never enters a URL. */
    addMachines: (key?: string) => Promise<{ ok: boolean; copied: boolean }>
  }
  call?: {
    /** Opens a room; the licence key stays in the main process. */
    openRoom: (label?: string) => Promise<
      | { ok: true; data: { room: string; url: string; hostToken: string; guestPath: string } }
      | { ok: false; error: string }
    >
    dropGuest: (room: string, identity: string) => Promise<{ ok: boolean }>
  }
  /** Updates. Desktop only, and every step is manual by design. */
  updates?: {
    current: () => Promise<string>
    state: () => Promise<unknown>
    check: () => Promise<unknown>
    download: () => Promise<{ ok: true } | { ok: false; error: string }>
    install: () => Promise<{ ok: true } | { ok: false; error: string }>
    onState: (fn: (s: unknown) => void) => () => void
  }
  whisper?: {
    availability: () => Promise<{
      ready: boolean
      binary: string | null
      installedModels: string[]
      detail: string
    }>
    modelsDir: () => Promise<string>
    transcribe: (payload: { wav: ArrayBuffer; model: string; prompt: string }) => Promise<
      | { ok: true; result: { text: string; elapsedSec: number } | null }
      | { ok: false; error: string }
    >
    downloadModel: (model: string) => Promise<
      { ok: true; path: string } | { ok: false; error: string }
    >
    cancelDownload: () => Promise<void>
    onDownloadProgress: (
      fn: (p: { model: string; receivedMb: number; totalMb: number; percent: number }) => void,
    ) => () => void

    /** Whether this machine has a speech engine, and whether it can fetch one. */
    engineState: () => Promise<{ present: boolean; downloadable: boolean; advice: string }>
    downloadEngine: () => Promise<{ ok: true; path: string } | { ok: false; error: string }>
    onEngineProgress: (
      fn: (p: { receivedMb: number; totalMb: number; percent: number }) => void,
    ) => () => void
  }
  /** Clipping the last N seconds of a live feed. Desktop only. */
  /** Web pages rendered offscreen in main and streamed in as frames. */
  virtualInput?: {
    detect: () => Promise<{
      stage: 'missing' | 'idle' | 'ready'
      installed: boolean; cameraName: string | null; download: string; hint: string
    }>
  }

  presentation?: {
    convert: (path: string) => Promise<{ ok: boolean; pdf?: string; error?: string }>
    read: (path: string) => Promise<ArrayBuffer>
  }

  browserSource?: {
    create: (id: string, url: string, width: number, height: number, player?: boolean)
      => Promise<{ ok: true } | { ok: false; error: string }>
    destroy: (id: string) => Promise<void>
    captureId: (id: string) => Promise<string | null>
    media: (id: string, cmd:
      { do: 'play' } | { do: 'pause' } | { do: 'seek'; to: number } | { do: 'volume'; to: number } | { do: 'live' }) => Promise<void>
    onMedia: (cb: (f: {
      id: string; found: boolean; playing: boolean; time: number; duration: number
      live: boolean; volume: number; title: string; error?: string
    }) => void) => () => void
    reload: (id: string) => Promise<void>
    /** Replay one mouse or keyboard event into the offscreen page. */
    input: (id: string, event: unknown) => Promise<void>
    navigate: (id: string, url: string) => Promise<void>
    history: (id: string, dir: 'back' | 'forward') => Promise<void>
    scroll: (id: string, dx: number, dy: number) => Promise<void>
    onNav: (cb: (f: {
      id: string; url: string; title: string
      canGoBack: boolean; canGoForward: boolean; loading: boolean
    }) => void) => () => void
    onError: (cb: (f: { id: string; error: string }) => void) => () => void
  }

  ndi?: {
    discover: (ms?: number) => Promise<
      { name: string; host?: string; address?: string; port?: number }[]
    >
    runtime: () => Promise<{ installed: boolean; path?: string }>
    /**
     * Whether this build can actually receive frames, not merely discover
     * senders. `runtime` is the NDI DLL that was found, `error` why loading
     * it failed — the operator needs both to fix a missing runtime.
     */
    receiveAvailable: () => Promise<{
      available: boolean; runtime?: string | null; error?: string | null
    }>

    /** Sound from a received source, when it carries any. */
    onAudio?: (cb: (f: {
      id: string; channels: number; samples: number
      rate: number; stride: number; data: Uint8Array
    }) => void) => () => void

    /**
     * Sending GloryCast's output as an NDI source, which NDI Virtual Input
     * then presents to Zoom, Teams and Meet as an ordinary webcam.
     */
    send?: {
      available: () => Promise<{ ok: boolean; runtime: string | null; error: string | null }>
      start: (args: { id: string; name: string; width: number; height: number; fps: number })
        => Promise<{ ok: boolean; error: string | null }>
      /** Fire-and-forget: a frame must not wait on a round trip. */
      frame: (args: { id: string; width: number; height: number; data: Uint8Array }) => void
      /** Also fire-and-forget: audio that waits on a round trip is audio that drops out. */
      audio: (args: {
        id: string; channels: number; samples: number; rate: number; data: Uint8Array
      }) => void
      stop: (id: string) => Promise<boolean>
      status: () => Promise<Array<{
        id: string; name: string; width: number; height: number
        fps: number; sent: number; audioSamples: number; connections: number
      }>>
    }
  }

  clips?: {
    prepare: (feed: string) => Promise<string>
    grab: (feed: string, seconds: number, label?: string) =>
      Promise<{ ok: boolean; path?: string; seconds?: number; error?: string }>
    list: () => Promise<{ name: string; path: string; size: number; createdMs: number }[]>
    dir: () => Promise<string>
    reveal: (path?: string) => Promise<{ ok: true }>
  }
  encoder?: {
    available: () => Promise<boolean>
    state: (feed?: string) => Promise<string | Record<string, string>>
    start: (feed: string, config: unknown) => Promise<{ ok: true } | { ok: false; error: string }>
    /** The last lines FFmpeg printed, so a stuck stream can explain itself. */
    diagnostics: (feed?: string) => Promise<{ feed: string; lines: string[] }>
    /** Omit the feed to stop every one of them. */
    stop: (feed?: string) => Promise<{ ok: true }>
    chunk: (feed: string, data: ArrayBuffer) => void
    /** FFmpeg's own progress per feed; returns its own unsubscribe. */
    onStats: (fn: (p: { feed: string; stats: {
      frames: number; fps: number; bitrate: string; time: string; speed: number; dropped: number
    } }) => void) => () => void
  }
  /**
   * Translations read from .bib files on disk. Absent in the browser dev
   * preview, where there is no filesystem — callers fall back to the bundled
   * WEB/KJV JSON, so scripture projection still works there.
   */
  bible?: {
    list: () => Promise<Array<{
      id: string; name: string; copyright: string; loaded: boolean; removable: boolean
    }>>
    libraryDir: () => Promise<string>
    import: () => Promise<{ ok: boolean; added: string[]; failed?: string[] }>
    remove: (id: string) => Promise<{ ok: boolean }>
    verse: (payload: {
      translation: string; book: string; chapter: number; verse?: number; endVerse?: number
    }) => Promise<{ reference: string; text: string; translation: string } | null>
  }
  /** Online translations via API.Bible, using the operator's own key. */
  bibleApi?: {
    keyStatus: () => Promise<{ configured: boolean }>
    setKey: (key: string) => Promise<{ ok: boolean }>
    list: () => Promise<Array<{
      id: string; abbreviation: string; name: string; language: string; isPublicDomain: boolean
    }>>
    verse: (payload: { bibleId: string; book: string; chapter: number; verse?: number; endVerse?: number })
      => Promise<{ text: string }>
    download: (payload: { bibleId: string; abbreviation: string; name: string })
      => Promise<{ ok: boolean; error?: string; verses?: number }>
    verse: (payload: { translation: string; book: string; chapter: number; verse?: number; endVerse?: number })
      => Promise<{ text: string; translation: string }>
    chapter: (payload: { translation: string; book: string; chapter: number })
      => Promise<Array<{ verse: number; text: string }>>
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
    }) => Promise<{
      results: Array<{ book: string; chapter: number; verse: number; text: string; score: number }>
      total: number
    }>
  }
  /** Where recordings go, and what is already there. */
  recordings?: {
    path:   (label?: string) => Promise<string>
    dir:    () => Promise<string>
    list:   () => Promise<Array<{ name: string; path: string; bytes: number; modified: number }>>
    reveal: (path?: string) => Promise<{ ok: boolean; reason?: string }>
  }
  media: {
      list(): Promise<MediaAsset[]>
      add(): Promise<MediaAsset[]>
      addFolder(): Promise<MediaAsset[]>
      remove(id: string): Promise<boolean>
      reveal(id: string): Promise<void>
      rescan(): Promise<MediaAsset[]>
      open(filePath: string): Promise<string | null>
    }
    shell: {
    openPath: (path: string) => Promise<string>
    openExternal: (url: string) => Promise<void>
  }
  window: {
    minimize: () => void
    maximize: () => void
    close: () => void
    setFullscreen: (fullscreen: boolean) => void
    openStageDisplay: () => void
    closeStageDisplay: () => void
    openBibleDisplay: () => void
    closeBibleDisplay: () => void
  }
  bibleDisplay: {
    send: (payload: {
      text: string | null; reference: string | null
      translation: string | null; mode: 'full' | 'lower-third'
    }) => void
  }
  stage: {
    send: (payload: StagePayload) => void
  }
  on: (channel: string, callback: (...args: unknown[]) => void) => void
  off: (channel: string, callback: (...args: unknown[]) => void) => void
}

declare global {
  interface Window {
    glorycast?: GloryCastAPI
  }
}

export {}
