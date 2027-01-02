/**
 * Online video as a source: turning a pasted link into something playable,
 * and driving the player on the page.
 *
 * YouTube and Vimeo links open in the site's own embed player, which is the
 * player they provide for this and has no page around it. Any other address
 * opens as it is, and the largest video on it is made to fill the frame.
 *
 * Kept free of Electron so it can be tested without a window.
 */

export interface WebVideoTarget { url: string; referrer?: string }

/** Embeds are refused without a referrer that says who is embedding. */
const REFERRER = 'https://theyved.com/'

/** YouTube's "start at" comes as 90, 90s or 1h2m3s. */
function startSeconds(raw: string | null): number {
  if (!raw) return 0
  if (/^\d+s?$/.test(raw)) return parseInt(raw, 10)
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(raw)
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0
}

export function resolveWebVideo(input: string): WebVideoTarget {
  let u: URL
  try { u = new URL(input) } catch { return { url: input } }
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '')
  const parts = u.pathname.split('/').filter(Boolean)

  let yt: string | null | undefined
  if (host === 'youtu.be') yt = parts[0]
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (parts[0] === 'watch') yt = u.searchParams.get('v')
    else if (['embed', 'live', 'shorts', 'v'].includes(parts[0] ?? '')) yt = parts[1]
  }
  if (yt && /^[\w-]{6,20}$/.test(yt)) {
    const start = startSeconds(u.searchParams.get('t') ?? u.searchParams.get('start'))
    // controls=0: the operator's controls are on the card, and a player bar
    // would be on air every time the page thought the mouse had moved.
    return {
      url: `https://www.youtube.com/embed/${yt}?autoplay=0&controls=0&rel=0&playsinline=1${start ? `&start=${start}` : ''}`,
      referrer: REFERRER,
    }
  }

  if (host === 'vimeo.com' && /^\d+$/.test(parts[0] ?? '')) {
    // The second part is the key of an unlisted video; without it the
    // player says the video does not exist.
    const h = /^[0-9a-f]+$/i.test(parts[1] ?? '') ? `&h=${parts[1]}` : ''
    return { url: `https://player.vimeo.com/video/${parts[0]}?controls=0${h}`, referrer: REFERRER }
  }
  return { url: input }
}

export type WebVideoCommand =
  | { do: 'play' } | { do: 'pause' }
  | { do: 'seek'; to: number }
  | { do: 'volume'; to: number }
  /** Catch up with a live stream that has fallen behind or been paused. */
  | { do: 'live' }

export interface WebVideoState {
  found: boolean
  playing: boolean
  time: number
  /** 0 when unknown, and for a live stream. */
  duration: number
  live: boolean
  volume: number
  title: string
  /** The player's own refusal, such as an owner who has disabled embedding. */
  error?: string
}

/** The largest video on the page: a thumbnail preview is not the one meant. */
const PICK = `const v = [...document.querySelectorAll('video')]
  .sort((a, b) => b.videoWidth * b.videoHeight - a.videoWidth * a.videoHeight)[0];
  const p = document.getElementById('movie_player');`

/** Runs in the page. Numbers are coerced here; nothing else is interpolated. */
export function commandScript(cmd: WebVideoCommand): string {
  const n = 'to' in cmd && Number.isFinite(Number(cmd.to)) ? Math.max(0, Number(cmd.to)) : 0
  const body = {
    play: `if (p && p.playVideo) p.playVideo(); else if (v) v.play().catch(() => {})`,
    pause: `if (p && p.pauseVideo) p.pauseVideo(); else if (v) v.pause()`,
    seek: `if (p && p.seekTo) p.seekTo(${n}, true); else if (v) v.currentTime = ${n}`,
    volume: `if (p && p.setVolume) { p.unMute(); p.setVolume(${Math.min(1, n) * 100}) }
             else if (v) { v.muted = false; v.volume = ${Math.min(1, n)} }`,
    live: `if (p && p.seekTo) { p.seekTo(1e9, true); p.playVideo() }
           else if (v) { if (v.seekable.length) v.currentTime = v.seekable.end(v.seekable.length - 1); v.play().catch(() => {}) }`,
  }[cmd.do]
  return `(() => { ${PICK} ${body ?? ''} })()`
}

/** Reads the player, and on an ordinary page makes its video fill the frame. */
export const STATE_SCRIPT = `(() => {
  ${PICK}
  // Two generations of YouTube's refusal screen; which one appears varies.
  const error = [...document.querySelectorAll(
    '.ytp-error-content-wrap-reason, .interstitialViewModelTextTitle, .interstitialViewModelTextDescription')]
    .map(e => e.textContent.trim()).filter(Boolean).join(': ').slice(0, 160) || undefined;
  if (v && !p && v.videoWidth && !v.dataset.gcFilled) {
    v.dataset.gcFilled = '1';
    for (const [k, x] of Object.entries({ position: 'fixed', inset: '0', width: '100vw', height: '100vh',
      'max-width': 'none', 'max-height': 'none', margin: '0', transform: 'none',
      'object-fit': 'contain', background: '#000', 'z-index': '2147483647' })) v.style.setProperty(k, x, 'important');
    document.documentElement.style.setProperty('overflow', 'hidden', 'important');
  }
  const data = p && p.getVideoData ? p.getVideoData() : null;
  const live = Boolean((data && data.isLive) || (v && v.duration === Infinity));
  const d = p && p.getDuration ? p.getDuration() : v ? v.duration : 0;
  return {
    found: Boolean(v || p), error, live,
    playing: Boolean(v && !v.paused && !v.ended),
    time: v ? v.currentTime : 0,
    duration: !live && Number.isFinite(d) ? d : 0,
    volume: p && p.getVolume ? p.getVolume() / 100 : v ? v.volume : 1,
    title: (data && data.title) || document.title || '',
  };
})()`
