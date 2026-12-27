import { describe, it, expect } from 'vitest'
import { capBitrate } from './platformLimits'

describe('capBitrate', () => {
  it('leaves the bitrate alone when every platform can take it', () => {
    expect(capBitrate(6000, ['yt'])).toEqual({ kbps: 6000, limitedBy: null })
  })

  it('caps to the strictest platform on the feed', () => {
    // The case that matters: YouTube takes 9000, Facebook does not. Sending
    // 9000 leaves Facebook throttling with nothing on screen to explain it.
    expect(capBitrate(9000, ['yt', 'fb'])).toEqual({ kbps: 4000, limitedBy: 'Facebook Live' })
  })

  it('names the platform that imposed the cap', () => {
    expect(capBitrate(9000, ['yt', 'twitch']).limitedBy).toBe('Twitch')
  })

  it('never raises a bitrate to meet a limit', () => {
    // A limit is a ceiling, not a target. Pushing 2500 up to 9000 because
    // YouTube allows it would waste uplink on a feed that does not need it.
    expect(capBitrate(2500, ['yt'])).toEqual({ kbps: 2500, limitedBy: null })
  })

  it('has no opinion about a custom RTMP server', () => {
    // We know nothing about someone's own ingest. Inventing a ceiling would
    // quietly degrade a feed to a server that could take far more.
    expect(capBitrate(12000, ['custom'])).toEqual({ kbps: 12000, limitedBy: null })
  })

  it('still caps when a custom server shares the feed with a known platform', () => {
    expect(capBitrate(9000, ['custom', 'ig']).kbps).toBe(4000)
  })

  it('handles a feed with no destinations', () => {
    expect(capBitrate(6000, [])).toEqual({ kbps: 6000, limitedBy: null })
  })

  it('reports the strictest, not merely the last, when several cap', () => {
    const c = capBitrate(9000, ['twitch', 'fb'])
    expect(c.kbps).toBe(4000)
    expect(c.limitedBy).toBe('Facebook Live')
  })
})
