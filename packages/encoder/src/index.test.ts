import { describe, it, expect } from 'vitest'
import { buildEncoderArgs, muxerFor, suggestedBitrate, type EncoderConfig } from './index'

const base: EncoderConfig = {
  destinations: [],
  width: 1920, height: 1080, fps: 30,
  videoBitrate: 6000, audioBitrate: 160,
  preset: 'veryfast',
}
const rtmp = { id: 'yt', name: 'YouTube', url: 'rtmp://a.rtmp.youtube.com/live2/KEY' }
const srt  = { id: 'srt', name: 'Contribution', url: 'srt://host:9000' }

describe('muxerFor', () => {
  it('uses flv for RTMP, which is what YouTube and Facebook accept', () => {
    expect(muxerFor('rtmp://a/live2/k')).toBe('f=flv')
    expect(muxerFor('rtmps://a/live2/k')).toBe('f=flv')
  })

  it('uses mpegts for SRT and UDP, since flv cannot carry them', () => {
    expect(muxerFor('srt://host:9000')).toContain('f=mpegts')
    expect(muxerFor('udp://host:9000')).toBe('f=mpegts')
  })
})

describe('buildEncoderArgs', () => {
  it('refuses to run with nowhere to send the output', () => {
    // Without this, FFmpeg is started with no sink and exits immediately,
    // which reads to the operator as "streaming failed" with no reason.
    expect(() => buildEncoderArgs(base)).toThrow()
  })

  it('keeps the keyframe interval at two seconds', () => {
    // Every platform requires a GOP no longer than this. Longer and the
    // stream is accepted, then stutters for every viewer who joins late.
    for (const fps of [24, 30, 60]) {
      const a = buildEncoderArgs({ ...base, fps, destinations: [rtmp] })
      expect(a[a.indexOf('-g') + 1]).toBe(String(fps * 2))
    }
  })

  it('sends to every destination, not just the first', () => {
    const out = buildEncoderArgs({ ...base, destinations: [rtmp, srt] }).at(-1)!
    expect(out).toContain(rtmp.url)
    expect(out).toContain(srt.url)
  })

  it('gives each destination the muxer its protocol needs', () => {
    const out = buildEncoderArgs({ ...base, destinations: [rtmp, srt] }).at(-1)!
    expect(out).toContain('[f=flv:onfail=ignore]' + rtmp.url)
    expect(out).toContain('f=mpegts')
  })

  it('lets one destination fail without taking the others off air', () => {
    // A phone network dropping the vertical feed must not end the service.
    const out = buildEncoderArgs({ ...base, destinations: [rtmp, srt] }).at(-1)!
    expect(out.match(/onfail=ignore/g)).toHaveLength(2)
  })

  it('records with no destinations at all', () => {
    // The record button has to work before anyone is streaming.
    const out = buildEncoderArgs({ ...base, destinations: [], recordPath: '/tmp/out.mp4' }).at(-1)!
    expect(out).toContain('/tmp/out.mp4')
  })

  it('records and streams at the same time', () => {
    const out = buildEncoderArgs({ ...base, destinations: [rtmp], recordPath: '/tmp/out.mp4' }).at(-1)!
    expect(out).toContain(rtmp.url)
    expect(out).toContain('/tmp/out.mp4')
  })

  it('accepts a vertical shape as readily as a horizontal one', () => {
    // The vertical feed is a first-class output, not a cropped afterthought.
    const a = buildEncoderArgs({ ...base, width: 1080, height: 1920, destinations: [rtmp] })
    expect(a.at(-1)).toContain(rtmp.url)
    expect(a[a.indexOf('-g') + 1]).toBe('60')
  })

  it('never leaks a stream key into an argument that is not the output', () => {
    // Everything but the final output string is safe to log.
    const a = buildEncoderArgs({ ...base, destinations: [rtmp] })
    expect(a.slice(0, -1).join(' ')).not.toContain('KEY')
  })
})

describe('suggestedBitrate', () => {
  it('asks for more at a higher frame rate', () => {
    expect(suggestedBitrate(1920, 1080, 60)).toBeGreaterThan(suggestedBitrate(1920, 1080, 30))
  })

  it('asks for more at a larger frame size', () => {
    expect(suggestedBitrate(3840, 2160, 30)).toBeGreaterThan(suggestedBitrate(1280, 720, 30))
  })

  it('stays inside what a domestic uplink can carry at 1080p30', () => {
    const b = suggestedBitrate(1920, 1080, 30)
    expect(b).toBeGreaterThan(3000)
    expect(b).toBeLessThan(9000)
  })
})
