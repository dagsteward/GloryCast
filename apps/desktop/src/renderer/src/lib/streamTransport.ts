// ─────────────────────────────────────────────────────────────────────────────
// Where encoded chunks go.
//
// The desktop app writes them to FFmpeg's stdin through IPC. A browser cannot
// do that — it cannot spawn a process and it cannot open an RTMP socket — so
// it sends the same chunks over a WebSocket to a server running the same
// FFmpeg, built from the same argument builder.
//
// Expressing the difference as a transport, rather than branching inside the
// stream controller, is what gives the browser simultaneous horizontal and
// vertical for free: the controller's per-feed loop is untouched, so a second
// feed is a second socket exactly as it is a second child process.
// ─────────────────────────────────────────────────────────────────────────────

export interface StartConfig {
  destinations: { id: string; name: string; url: string }[]
  /**
   * Write the programme to this file as well as streaming it. Real since the
   * record button landed — the encoder tees to it — but missing from this
   * interface, so recording never type-checked.
   */
  recordPath?: string
  width: number
  height: number
  fps: number
  videoBitrate: number
  audioBitrate: number
  preset?: string
  encoder?: string
  latency?: string
  bufferDir?: string
  bufferSeconds?: number
}

export interface StreamTransport {
  readonly kind: 'desktop' | 'cloud'
  /** Whether this transport can actually encode right now, and why not. */
  available(): Promise<{ ok: boolean; reason?: string }>
  start(feed: string, config: StartConfig): Promise<{ ok: boolean; error?: string }>
  chunk(feed: string, data: ArrayBuffer): void
  stop(feed?: string): Promise<void>
  /** True while the server is dropping chunks it cannot keep up with. */
  behind(): boolean
}

// ── Desktop ──────────────────────────────────────────────────────────────────

function desktopTransport(api: NonNullable<Window['glorycast']>['encoder']): StreamTransport {
  return {
    kind: 'desktop',
    async available() {
      try {
        return await api!.available()
          ? { ok: true }
          : { ok: false, reason: 'FFmpeg was not found. Install it and add it to your PATH to stream or record.' }
      } catch {
        return { ok: false, reason: 'Could not reach the encoder process.' }
      }
    },
    start: (feed, config) => api!.start(feed, config as never),
    chunk: (feed, data) => api!.chunk(feed, data),
    // The IPC call resolves to { ok: true }; this interface promises void.
    // Discarding it is honest where casting one to the other was not.
    stop: async (feed) => { await api!.stop(feed) },
    behind: () => false,
  }
}

// ── Cloud ────────────────────────────────────────────────────────────────────

/**
 * Where the ingest service lives. Its own origin by default, so a hosted
 * studio needs no configuration; overridable because in development the
 * renderer and the service are not on the same port.
 */
function ingestBase(): string {
  const env = (import.meta as { env?: Record<string, string> }).env ?? {}
  return (env.VITE_INGEST_URL || env.VITE_API_URL || window.location.origin).replace(/\/+$/, '')
}

interface CloudFeed { id: string; socket: WebSocket; queued: ArrayBuffer[] }

function cloudTransport(): StreamTransport {
  const feeds = new Map<string, CloudFeed>()
  let isBehind = false

  return {
    kind: 'cloud',

    async available() {
      try {
        // A reachable service answers 404 for a stream that does not exist.
        // Anything else means it is not there to talk to.
        const r = await fetch(`${ingestBase()}/ingest/__probe__`, { method: 'GET' })
        return r.status === 404 || r.ok
          ? { ok: true }
          : { ok: false, reason: `The streaming service answered ${r.status}.` }
      } catch {
        return {
          ok: false,
          reason: 'No streaming service is reachable. A browser cannot push RTMP itself, '
                + 'so streaming from here needs a GloryCast server.',
        }
      }
    },

    async start(feed, config) {
      try {
        const res = await fetch(`${ingestBase()}/ingest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            destinations: config.destinations,
            width: config.width, height: config.height, fps: config.fps,
            videoBitrate: config.videoBitrate, audioBitrate: config.audioBitrate,
          }),
        })
        if (!res.ok) {
          return { ok: false, error: (await res.text()).slice(0, 180) || `HTTP ${res.status}` }
        }
        const session = await res.json()

        const url = new URL(ingestBase())
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
        url.pathname = '/ingest'
        url.search = `?token=${encodeURIComponent(session.token)}`

        const socket = new WebSocket(url.toString())
        socket.binaryType = 'arraybuffer'
        const entry: CloudFeed = { id: session.id, socket, queued: [] }
        feeds.set(feed, entry)

        // Chunks can arrive before the socket opens; holding them is better
        // than dropping the first seconds of a service, and the queue is
        // short by construction because opening takes a moment, not a minute.
        const opened = await new Promise<boolean>(resolve => {
          const t = setTimeout(() => resolve(false), 12000)
          socket.onopen = () => { clearTimeout(t); resolve(true) }
          socket.onerror = () => { clearTimeout(t); resolve(false) }
        })
        if (!opened) {
          feeds.delete(feed)
          return { ok: false, error: 'Could not open the stream socket.' }
        }

        socket.onmessage = (ev) => {
          if (typeof ev.data !== 'string') return
          try {
            const msg = JSON.parse(ev.data)
            if (msg.type === 'behind') isBehind = true
            if (msg.type === 'ended') feeds.delete(feed)
          } catch { /* not ours */ }
        }

        for (const q of entry.queued) socket.send(q)
        entry.queued.length = 0
        return { ok: true }
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
    },

    chunk(feed, data) {
      const entry = feeds.get(feed)
      if (!entry) return
      if (entry.socket.readyState === WebSocket.CONNECTING) { entry.queued.push(data); return }
      if (entry.socket.readyState !== WebSocket.OPEN) return
      // bufferedAmount is the browser's own backlog. Letting it grow without
      // limit turns a thin uplink into a tab that runs out of memory, which
      // takes the whole production with it rather than just the stream.
      if (entry.socket.bufferedAmount > 6 * 1024 * 1024) { isBehind = true; return }
      entry.socket.send(data)
    },

    async stop(feed) {
      const targets = feed ? [feed] : [...feeds.keys()]
      await Promise.all(targets.map(async f => {
        const entry = feeds.get(f)
        if (!entry) return
        feeds.delete(f)
        try { entry.socket.close(1000, 'stopped') } catch { /* already gone */ }
        // Ask the service to stop too: a closed socket should end the push,
        // but a half-open connection can take minutes to be noticed, and the
        // platform refuses the next attempt while the key is still in use.
        try {
          await fetch(`${ingestBase()}/ingest/${encodeURIComponent(entry.id)}`, { method: 'DELETE' })
        } catch { /* best effort */ }
      }))
      isBehind = false
    },

    behind: () => isBehind,
  }
}

/** The transport for wherever this copy is running. */
export function getStreamTransport(): StreamTransport {
  const api = window.glorycast?.encoder
  return api ? desktopTransport(api) : cloudTransport()
}
