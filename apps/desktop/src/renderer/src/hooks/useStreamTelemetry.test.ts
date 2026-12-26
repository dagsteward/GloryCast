import { describe, it, expect } from 'vitest'
import { parseKbps, healthFrom } from './useStreamTelemetry'

describe('parseKbps', () => {
  it('reads the kbits/s line FFmpeg actually prints', () => {
    // Captured from a real push to a local RTMP server.
    expect(parseKbps('5987.9kbits/s')).toBe(5988)
    expect(parseKbps('  812.4 kbits/s ')).toBe(812)
  })

  it('converts the Mbit form, which 4K produces', () => {
    expect(parseKbps('18.5mbits/s')).toBe(18500)
  })

  it('reports nothing rather than guessing before the first frame', () => {
    // FFmpeg prints N/A until it has encoded something. Returning a made-up
    // number here is how a dashboard ends up claiming a healthy stream that
    // has not started.
    expect(parseKbps('N/A')).toBe(0)
    expect(parseKbps('')).toBe(0)
    expect(parseKbps('nonsense')).toBe(0)
  })
})

describe('healthFrom', () => {
  it('is perfect when the encoder keeps ahead and drops nothing', () => {
    expect(healthFrom(18.2, 0, 5000)).toBe(100)
    expect(healthFrom(1.0, 0, 900)).toBe(100)
  })

  it('is zero before any frame has been encoded', () => {
    // Not 100. An unstarted stream is not a healthy one.
    expect(healthFrom(0, 0, 0)).toBe(0)
  })

  it('falls when the machine cannot keep up with real time', () => {
    // speed < 1 means the encoder is behind, which becomes a stall.
    expect(healthFrom(0.8, 0, 1000)).toBeLessThan(healthFrom(1.2, 0, 1000))
  })

  it('falls as frames are dropped, and keeps falling', () => {
    const none  = healthFrom(1.5, 0,   10_000)
    const a_few = healthFrom(1.5, 50,  10_000)
    const a_lot = healthFrom(1.5, 500, 10_000)
    expect(a_few).toBeLessThan(none)
    expect(a_lot).toBeLessThan(a_few)
  })

  it('never leaves the 0–100 range the dial expects', () => {
    for (const [s, d, f] of [[0, 0, 1], [99, 0, 1], [1, 99_999, 100], [-1, 0, 10]]) {
      const h = healthFrom(s, d, f)
      expect(h).toBeGreaterThanOrEqual(0)
      expect(h).toBeLessThanOrEqual(100)
    }
  })
})
