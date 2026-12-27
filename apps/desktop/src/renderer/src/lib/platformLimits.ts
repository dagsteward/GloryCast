/**
 * What each platform will actually accept.
 *
 * One feed is encoded once and fanned out to every destination on it, so
 * there is no per-platform bitrate to set — the tee carries identical
 * packets to all of them. A genuinely per-platform ladder would mean a
 * second encode per destination, which on a live machine costs more than
 * it is worth.
 *
 * What matters instead is the ceiling. Send 9000 kbps to a feed carrying
 * both YouTube and Facebook and YouTube is happy while Facebook throttles,
 * buffers or rejects the connection — and the operator sees one platform
 * misbehaving with no clue why. The feed is therefore capped to the lowest
 * limit among the destinations actually enabled on it.
 *
 * Figures are each platform's published maximum for live RTMP ingest at
 * 1080p. They are deliberately conservative: being under a limit costs a
 * little quality, being over it costs the stream.
 */
export interface PlatformLimit {
  /** Highest video bitrate the platform accepts, in kbps. */
  maxVideoKbps: number
  /** Shown when the cap bites, so the operator knows who imposed it. */
  name: string
}

export const PLATFORM_LIMITS: Record<string, PlatformLimit> = {
  yt:     { maxVideoKbps: 9000, name: 'YouTube Live' },
  shorts: { maxVideoKbps: 9000, name: 'YouTube Shorts' },
  fb:     { maxVideoKbps: 4000, name: 'Facebook Live' },
  twitch: { maxVideoKbps: 6000, name: 'Twitch' },
  tiktok: { maxVideoKbps: 4000, name: 'TikTok Live' },
  ig:     { maxVideoKbps: 4000, name: 'Instagram Live' },
  // Custom RTMP is someone's own server. We know nothing about it and must
  // not invent a ceiling: an unknown destination imposes no cap.
}

export interface Cap {
  /** The bitrate to actually encode at. */
  kbps: number
  /** Set when a platform forced it down, for telling the operator. */
  limitedBy: string | null
}

/**
 * `wanted` is what the resolution and frame rate deserve. The destinations
 * decide whether it can be sent.
 */
export function capBitrate(wanted: number, destinationIds: string[]): Cap {
  let kbps = wanted
  let limitedBy: string | null = null

  for (const id of destinationIds) {
    const limit = PLATFORM_LIMITS[id]
    if (!limit) continue            // unknown destination: no opinion
    if (limit.maxVideoKbps < kbps) {
      kbps = limit.maxVideoKbps
      limitedBy = limit.name
    }
  }

  return { kbps, limitedBy }
}
