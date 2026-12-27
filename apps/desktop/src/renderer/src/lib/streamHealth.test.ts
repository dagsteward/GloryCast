import { describe, it, expect } from 'vitest'
import { gradeStream } from './streamHealth'
import type { StreamStats } from '../hooks/useStreamController'

const stats = (over: Partial<StreamStats> = {}): StreamStats => ({
  frames: 1800, fps: 30, bitrate: '6000.0kbits/s', time: '00:01:00.00',
  speed: 1.0, dropped: 0, ...over,
})

describe('gradeStream', () => {
  it('has nothing to say before the encoder reports', () => {
    expect(gradeStream(null)).toBeNull()
  })

  it('calls a stream keeping up with real time clean', () => {
    expect(gradeStream(stats({ speed: 1.0 }))?.grade).toBe('clean')
    expect(gradeStream(stats({ speed: 1.4 }))?.grade).toBe('clean')
  })

  it('does not cry wolf at ordinary jitter just under 1.0', () => {
    // 0.99 happens constantly in a healthy stream. Grading it as trouble
    // would make the indicator flicker through an entire service and teach
    // the operator to ignore it.
    expect(gradeStream(stats({ speed: 0.99 }))?.grade).toBe('clean')
    expect(gradeStream(stats({ speed: 0.98 }))?.grade).toBe('clean')
  })

  it('warns when there is no headroom left', () => {
    expect(gradeStream(stats({ speed: 0.95 }))?.grade).toBe('holding')
  })

  it('escalates when the encoder is genuinely falling behind', () => {
    const h = gradeStream(stats({ speed: 0.80 }))
    expect(h?.grade).toBe('straining')
    expect(h?.detail).toContain('falling behind')
  })

  it('treats a steady drip of dropped frames as straining, whatever the speed', () => {
    // Speed can read 1.0 precisely because FFmpeg is throwing frames away
    // to achieve it, so speed alone would call this healthy.
    const h = gradeStream(stats({ speed: 1.0, dropped: 40 }), 5)
    expect(h?.grade).toBe('straining')
  })

  it('treats a single dropped frame as worth watching, not acting on', () => {
    const h = gradeStream(stats({ speed: 1.0, dropped: 1 }), 1)
    expect(h?.grade).toBe('holding')
    expect(h?.detail).toContain('not yet worth acting on')
  })

  it('ignores a speed of 0, which means no reading rather than a stall', () => {
    expect(gradeStream(stats({ speed: 0 }))?.grade).toBe('clean')
  })

  it('always gives the operator something to act on', () => {
    for (const speed of [1.2, 0.95, 0.5]) {
      expect(gradeStream(stats({ speed }))?.detail.length).toBeGreaterThan(20)
    }
  })
})
