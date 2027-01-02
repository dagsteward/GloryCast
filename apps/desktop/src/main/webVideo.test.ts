import { describe, it, expect } from 'vitest'
import { resolveWebVideo, commandScript } from './webVideo'

describe('resolveWebVideo', () => {
  const id = 'aqz-KE-bpKQ'
  it.each([
    `https://www.youtube.com/watch?v=${id}&list=abc`, `https://youtu.be/${id}?si=x`,
    `https://m.youtube.com/watch?v=${id}`, `https://www.youtube.com/live/${id}`,
    `https://youtube.com/shorts/${id}`, `https://www.youtube.com/embed/${id}`,
  ])('opens %s in the embed player', url => {
    const r = resolveWebVideo(url)
    expect(r.url).toContain(`youtube.com/embed/${id}?`)
    expect(r.referrer).toBeTruthy()
  })
  it('does not start by itself', () => {
    expect(resolveWebVideo(`https://youtu.be/${id}`).url).toContain('autoplay=0')
  })
  it.each([['90', 90], ['90s', 90], ['1h2m3s', 3723]])('keeps a start time of %s', (t, s) => {
    expect(resolveWebVideo(`https://youtu.be/${id}?t=${t}`).url).toContain(`start=${s}`)
  })
  it('keeps the key of an unlisted Vimeo video', () => {
    expect(resolveWebVideo('https://vimeo.com/123456/abcdef12').url).toMatch(/video\/123456\?.*h=abcdef12/)
  })
  it.each(['https://example.com/a.mp4', 'https://www.youtube.com/@channel', 'https://notyoutube.com/watch?v=aqz-KE-bpKQ'])(
    'leaves %s alone', url => expect(resolveWebVideo(url)).toEqual({ url }))
})

describe('commandScript', () => {
  it('never interpolates anything but a number', () => {
    const s = commandScript({ do: 'seek', to: '0);alert(1' as unknown as number })
    expect(s).not.toContain('alert')
  })
  it('caps volume', () => expect(commandScript({ do: 'volume', to: 9 })).toContain('setVolume(100)'))
})
