import { describe, it, expect } from 'vitest'
import { resolveShot, isShowing } from './sceneRecall'
import type { SceneShot } from '../stores/sceneStore'

const shot = (over: Partial<SceneShot> = {}): SceneShot => ({
  programId: 'cam-1',
  previewId: 'cam-2',
  fits: { 'cam-1': 'cover', 'cam-2': 'contain' } as never,
  transforms: { 'cam-1': { x: 0.1, y: 0, scale: 1 } } as never,
  overlays: [
    { sourceId: 'gfx-1', visible: true, layout: 'full', size: 0.3, radius: 0 },
    { sourceId: null, visible: false, layout: 'full', size: 0.3, radius: 0 },
  ] as never,
  pip: { sourceId: 'cam-2', corner: 'br', size: 0.25, radius: 0.1 },
  ...over,
})

describe('resolveShot', () => {
  it('restores everything when every source is still here', () => {
    const r = resolveShot(shot(), new Set(['cam-1', 'cam-2', 'gfx-1']))
    expect(r.programId).toBe('cam-1')
    expect(r.previewId).toBe('cam-2')
    expect(r.pipSourceId).toBe('cam-2')
    expect(r.overlays[0]).toEqual({ sourceId: 'gfx-1', visible: true })
    expect(r.missing).toEqual([])
  })

  it('never cuts the programme to black over a missing source', () => {
    // The dangerous case. A scene recalled mid-service that names a camera
    // since unplugged must leave what is on air alone, not black it out.
    const r = resolveShot(shot(), new Set(['cam-2', 'gfx-1']))
    expect(r.programId).toBeNull()   // the caller leaves programme untouched
    expect(r.previewId).toBe('cam-2')
  })

  it('loses only the source that has gone, not the arrangement', () => {
    const r = resolveShot(shot(), new Set(['cam-1', 'gfx-1']))
    expect(r.programId).toBe('cam-1')          // still goes up
    expect(r.overlays[0].sourceId).toBe('gfx-1')
    expect(r.previewId).toBeNull()             // only this is lost
    expect(r.pipSourceId).toBeNull()
  })

  it('empties an overlay whose source has gone rather than leaving it visible', () => {
    // Left visible, the channel would hold the last frame of a source that
    // is no longer there — a frozen face over a live programme.
    const r = resolveShot(shot(), new Set(['cam-1', 'cam-2']))
    expect(r.overlays[0]).toEqual({ sourceId: null, visible: false })
  })

  it('reports what went missing, so the operator is told rather than guessing', () => {
    const r = resolveShot(shot(), new Set(['cam-1']))
    expect(r.missing.sort()).toEqual(['cam-2', 'gfx-1'])
  })

  it('does not report an empty channel as missing', () => {
    const r = resolveShot(shot(), new Set(['cam-1', 'cam-2', 'gfx-1']))
    expect(r.missing).not.toContain(null)
    expect(r.missing).toEqual([])
  })

  it('drops framing for sources that are gone, so nothing is applied blind', () => {
    const r = resolveShot(shot(), new Set(['cam-1']))
    expect(r.fits.map(([id]) => id)).toEqual(['cam-1'])
    expect(r.transforms.map(([id]) => id)).toEqual(['cam-1'])
  })

  it('survives a scene saved when nothing was on air', () => {
    const r = resolveShot(
      shot({ programId: null, previewId: null, fits: {}, transforms: {}, overlays: [], pip: { sourceId: null, corner: 'br', size: 0.25, radius: 0.1 } }),
      new Set(),
    )
    expect(r.programId).toBeNull()
    expect(r.missing).toEqual([])
  })

  it('puts a layout back, leaving the box of a missing source empty', () => {
    const r = resolveShot(shot({ layout: { id: 'side', slots: ['cam-1', 'gone'] } }), new Set(['cam-1', 'cam-2', 'gfx-1']))
    expect(r.layout).toEqual({ id: 'side', slots: ['cam-1', null] })
    expect(r.missing).toContain('gone')
  })

  it('treats a scene saved before layouts existed as full frame', () => {
    expect(resolveShot(shot(), new Set(['cam-1'])).layout).toEqual({ id: 'solo', slots: [] })
  })
})

describe('isShowing', () => {
  const alive = new Set(['cam-1', 'cam-2'])
  const side = shot({ layout: { id: 'side', slots: ['cam-1', 'cam-2'] } })
  it('is false after a restart, when Program is empty', () => {
    expect(isShowing(shot(), { programId: null, layout: 'solo', slots: [] }, alive)).toBe(false)
  })
  it('is true while Program has its source, and false after a cut away', () => {
    expect(isShowing(shot(), { programId: 'cam-1', layout: 'solo', slots: [] }, alive)).toBe(true)
    expect(isShowing(shot(), { programId: 'cam-2', layout: 'solo', slots: [] }, alive)).toBe(false)
  })
  it('compares the boxes when a layout is up', () => {
    expect(isShowing(side, { programId: null, layout: 'side', slots: ['cam-1', 'cam-2'] }, alive)).toBe(true)
    expect(isShowing(side, { programId: 'cam-1', layout: 'side', slots: ['cam-2', 'cam-1'] }, alive)).toBe(false)
    expect(isShowing(shot(), { programId: 'cam-1', layout: 'side', slots: ['cam-1', 'cam-2'] }, alive)).toBe(false)
  })
})
