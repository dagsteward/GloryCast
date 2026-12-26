import { useEffect } from 'react'
import { useAppStore } from '../stores/appStore'

// ─────────────────────────────────────────────────────────────────────────────
// Real streaming telemetry.
//
// The encoder has always measured this — frames, fps, bitrate, encoding speed
// and dropped frames, parsed from FFmpeg's own progress output and forwarded
// to the renderer on `encoder:stats`. Nothing consumed it. The Dashboard
// instead ran a timer that invented viewer counts, bitrates and health
// percentages and wrote them into this same store, so fabricated numbers
// surfaced across the product as though they had been measured.
//
// This replaces that with the measurements that were already arriving.
// ─────────────────────────────────────────────────────────────────────────────

interface Stats {
  frames: number
  fps: number
  /** As FFmpeg prints it, e.g. "6012.3kbits/s", or "N/A" before the first frame. */
  bitrate: string
  time: string
  /** <1.0 means the encoder cannot keep up with real time. */
  speed: number
  dropped: number
}

/** "6012.3kbits/s" -> 6012. Returns 0 for "N/A", which FFmpeg emits early on. */
export function parseKbps(bitrate: string): number {
  const m = /^([\d.]+)\s*kbits\/s$/i.exec(bitrate.trim())
  if (m) return Math.round(parseFloat(m[1]))
  const mb = /^([\d.]+)\s*mbits\/s$/i.exec(bitrate.trim())
  if (mb) return Math.round(parseFloat(mb[1]) * 1000)
  return 0
}

/**
 * Health, 0-100, from what FFmpeg actually reports.
 *
 * Two things genuinely threaten a stream and both are measured. Encoding
 * slower than real time means the output falls behind and will eventually
 * stall, so speed is the dominant term. Dropped frames are visible to
 * viewers immediately.
 *
 * Deliberately not a flattering number: a stream encoding at 0.9x is in
 * trouble even though it is still running, and this says so.
 */
export function healthFrom(speed: number, dropped: number, frames: number): number {
  // No progress yet — unknown, not perfect.
  if (frames <= 0) return 0

  // 1.0x and above is healthy; below that it degrades fast, because falling
  // behind compounds rather than levelling off.
  const speedScore = speed >= 1 ? 100 : Math.max(0, Math.round(speed * 100) - 10)

  // Any drops matter, but a handful over thousands of frames is not a crisis.
  const dropRate = dropped / Math.max(frames, 1)
  const dropPenalty = Math.min(40, Math.round(dropRate * 2000))

  return Math.max(0, Math.min(100, speedScore - dropPenalty))
}

/**
 * Subscribe once, app-wide. Mounted in the layout rather than a page so the
 * numbers stay current whichever screen the operator is on.
 */
export function useStreamTelemetry(): void {
  useEffect(() => {
    const api = window.glorycast?.encoder
    if (!api?.onStats) return

    return api.onStats(({ feed, stats }: { feed: string; stats: Stats }) => {
      const { destinations, updateDestination } = useAppStore.getState()
      const kbps = parseKbps(stats.bitrate)
      const health = healthFrom(stats.speed, stats.dropped, stats.frames)

      // One encoder serves every destination on its feed, so they share its
      // measurements. Viewers stay untouched: this says nothing about them.
      for (const d of destinations) {
        if (d.feed !== feed || !d.enabled) continue
        updateDestination(d.id, { bitrate: kbps, health, status: 'live' })
      }

      // The widget reads this. Only the primary feed sets it, so a vertical
      // co-stream does not overwrite the headline figures with its own.
      if (feed === 'primary') {
        useAppStore.getState().setStreamHealth({
          bitrate: kbps,
          fps: Math.round(stats.fps),
          time: stats.time,
          droppedFrames: stats.dropped,
          uptime: useAppStore.getState().streamUptime,
        })
      }
    })
  }, [])
}
