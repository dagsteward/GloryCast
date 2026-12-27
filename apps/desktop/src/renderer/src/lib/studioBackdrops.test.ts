import { describe, it, expect, vi } from 'vitest'
import { BACKDROPS, isBackdropId, drawBackdrop, type BackdropId } from './studioBackdrops'

/**
 * A stand-in for a 2D context. Vitest runs in node, so there is no canvas;
 * what can still be checked is that every preset actually paints — a missing
 * case in the switch would leave a chosen backdrop transparent, which looks
 * like a broken key rather than a missing branch.
 */
function stubContext() {
  const calls: string[] = []
  const gradient = { addColorStop: vi.fn() }
  const ctx = {
    save: () => calls.push('save'),
    restore: () => calls.push('restore'),
    clearRect: () => calls.push('clearRect'),
    fillRect: () => calls.push('fillRect'),
    beginPath: () => calls.push('beginPath'),
    arc: () => calls.push('arc'),
    fill: () => calls.push('fill'),
    createLinearGradient: () => { calls.push('linear'); return gradient },
    createRadialGradient: () => { calls.push('radial'); return gradient },
    set fillStyle(_v: unknown) { calls.push('fillStyle') },
    get fillStyle() { return '' },
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls }
}

describe('the studio backdrop library', () => {
  it('offers backdrops with a label and a hint an operator can act on', () => {
    expect(BACKDROPS.length).toBeGreaterThan(0)
    for (const b of BACKDROPS) {
      expect(b.label.length).toBeGreaterThan(0)
      expect(b.hint.length).toBeGreaterThan(0)
    }
  })

  it('has no duplicate ids', () => {
    const ids = BACKDROPS.map(b => b.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('recognises every id it offers, and nothing else', () => {
    for (const b of BACKDROPS) expect(isBackdropId(b.id)).toBe(true)
    expect(isBackdropId('cyclorma')).toBe(false)   // a typo must not pass
    expect(isBackdropId('')).toBe(false)
    expect(isBackdropId(undefined)).toBe(false)
    expect(isBackdropId(42)).toBe(false)
  })

  it('paints something for every preset it offers', () => {
    // The real point of this test: adding an entry to BACKDROPS without a
    // matching case would ship a backdrop that renders nothing at all.
    for (const b of BACKDROPS) {
      const { ctx, calls } = stubContext()
      drawBackdrop(ctx, b.id, 1920, 1080)
      const painted = calls.filter(c => c === 'fillRect' || c === 'fill').length
      expect(painted, `${b.id} painted nothing`).toBeGreaterThan(0)
    }
  })

  it('paints a vertical frame as readily as a wide one', () => {
    // Everything is placed as a fraction of the frame, so a 9:16 output must
    // not fall over or skip work.
    for (const b of BACKDROPS) {
      const { ctx, calls } = stubContext()
      drawBackdrop(ctx, b.id, 1080, 1920)
      expect(calls.filter(c => c === 'fillRect' || c === 'fill').length,
        `${b.id} painted nothing vertically`).toBeGreaterThan(0)
    }
  })

  it('always clears the frame before painting', () => {
    // Without this a backdrop switched while live would show the previous
    // one through its transparent areas.
    for (const b of BACKDROPS) {
      const { ctx, calls } = stubContext()
      drawBackdrop(ctx, b.id, 1920, 1080)
      expect(calls.indexOf('clearRect'), `${b.id} never cleared`).toBeGreaterThanOrEqual(0)
    }
  })

  it('leaves the context state as it found it', () => {
    // It draws into a shared canvas; leaking a fillStyle or transform would
    // turn up as a bug somewhere else entirely.
    for (const b of BACKDROPS) {
      const { ctx, calls } = stubContext()
      drawBackdrop(ctx, b.id, 800, 450)
      expect(calls[0], `${b.id} did not save`).toBe('save')
      expect(calls[calls.length - 1], `${b.id} did not restore`).toBe('restore')
    }
  })

  it('falls back rather than throwing on an id it does not know', () => {
    const { ctx } = stubContext()
    expect(() => drawBackdrop(ctx, 'nonsense' as BackdropId, 1920, 1080)).not.toThrow()
  })
})
