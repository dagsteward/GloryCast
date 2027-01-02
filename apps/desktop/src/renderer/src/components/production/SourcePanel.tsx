/**
 * One source, large, with every control it has at a readable size.
 *
 * Opened from the magnifier on any source card. For a web page it is also
 * the page: that runs in a hidden window, so nothing it draws is ever
 * under the operator's mouse, and a page you cannot click is no use for a
 * scoreboard you have to log into or a lyrics site you have to search. The
 * picture is the source's own stream - the same frames going to air - and
 * clicks, scrolls and keys are replayed into the page through the main
 * process, scaled from the element to the page's own size.
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ArrowRight, RotateCw, X, Globe, Loader2, Mic } from 'lucide-react'
import { getStream, type MediaSourceMeta } from '../../hooks/useMediaEngine'
import { SourceControls } from './SourceControls'
import { cn } from '../../lib/utils'

interface Props { source: MediaSourceMeta; onClose: () => void }

export default function SourcePanel({ source, onClose }: Props): JSX.Element {
  const videoRef = useRef<HTMLVideoElement>(null)
  const spec = source.spec as { url?: string; width?: number; height?: number } | undefined
  const pageW = spec?.width ?? 1280
  const pageH = spec?.height ?? 720

  const [address, setAddress] = useState(spec?.url ?? '')
  const [nav, setNav] = useState({ canGoBack: false, canGoForward: false, loading: false })
  const [typing, setTyping] = useState(false)
  const page = source.type === 'browser'
  const api = window.glorycast?.browserSource

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])

  useEffect(() => {
    const v = videoRef.current
    const s = getStream(source.id)
    if (v && s) { v.srcObject = s; void v.play().catch(() => { /* autoplay */ }) }
  }, [source.id])

  // The address bar follows the page rather than the other way round, so a
  // link the operator clicked is reflected instead of being overwritten.
  useEffect(() => {
    const off = api?.onNav?.(f => {
      if (f.id !== source.id) return
      setNav({ canGoBack: f.canGoBack, canGoForward: f.canGoForward, loading: f.loading })
      if (!typing && f.url) setAddress(f.url)
    })
    return () => { off?.() }
  }, [api, source.id, typing])

  /** Element coordinates -> page coordinates. */
  function at(e: React.MouseEvent): { x: number; y: number } {
    const r = (e.target as HTMLElement).getBoundingClientRect()
    return {
      x: Math.round(((e.clientX - r.left) / r.width) * pageW),
      y: Math.round(((e.clientY - r.top) / r.height) * pageH),
    }
  }

  const mods = (e: React.MouseEvent | React.KeyboardEvent): string[] => {
    const m: string[] = []
    if (e.shiftKey) m.push('shift')
    if (e.ctrlKey) m.push('control')
    if (e.altKey) m.push('alt')
    if (e.metaKey) m.push('meta')
    return m
  }

  function click(e: React.MouseEvent): void {
    e.preventDefault()
    const p = at(e)
    const base = { ...p, button: 'left' as const, clickCount: 1, modifiers: mods(e) }
    void api?.input?.(source.id, { type: 'mouseDown', ...base })
    void api?.input?.(source.id, { type: 'mouseUp', ...base })
  }

  function move(e: React.MouseEvent): void {
    void api?.input?.(source.id, { type: 'mouseMove', ...at(e) })
  }

  function wheel(e: React.WheelEvent): void {
    // A wheel event alone is ignored by a good many pages when the window has
    // no real focus, so the page is scrolled directly as well.
    void api?.scroll?.(source.id, e.deltaX, e.deltaY)
  }

  function key(e: React.KeyboardEvent): void {
    // The panel's own chrome keeps Escape, or there would be no way out.
    if (e.key === 'Escape') { onClose(); return }
    e.preventDefault()
    const code = e.key
    void api?.input?.(source.id, { type: 'keyDown', keyCode: code, modifiers: mods(e) })
    if (code.length === 1) void api?.input?.(source.id, { type: 'char', keyCode: code })
    void api?.input?.(source.id, { type: 'keyUp', keyCode: code, modifiers: mods(e) })
  }

  function go(e: React.FormEvent): void {
    e.preventDefault()
    setTyping(false)
    if (address.trim()) void api?.navigate?.(source.id, address.trim())
  }

  return createPortal(
    <div className="fixed inset-0 z-[200] grid place-items-center bg-black/80 p-4"
         onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="card-premium flex max-h-full w-full max-w-5xl flex-col overflow-y-auto" role="dialog" aria-label={source.label}>
        <div className="flex items-center gap-2 border-b border-white/10 bg-chrome px-3 py-2">
          <span className="max-w-[16rem] truncate px-1 text-[14px] font-semibold text-white">{source.label}</span>
          {page ? <>
          <button onClick={() => api?.history?.(source.id, 'back')} disabled={!nav.canGoBack}
                  title="Back" className="rounded p-2 text-white/90 hover:bg-white/15 disabled:opacity-30">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <button onClick={() => api?.history?.(source.id, 'forward')} disabled={!nav.canGoForward}
                  title="Forward" className="rounded p-2 text-white/90 hover:bg-white/15 disabled:opacity-30">
            <ArrowRight className="h-4 w-4" />
          </button>
          <button onClick={() => api?.reload?.(source.id)} title="Reload"
                  className="rounded p-2 text-white/90 hover:bg-white/15">
            {nav.loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCw className="h-4 w-4" />}
          </button>
          <form onSubmit={go} className="flex-1">
            <div className="flex items-center gap-2 rounded-md border border-white/10 bg-black/30 px-2.5 py-1.5">
              <Globe className="h-3.5 w-3.5 shrink-0 text-white/40" />
              <input value={address} onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
                     onChange={e => setAddress(e.target.value)}
                     placeholder="Address"
                     className="w-full bg-transparent text-[13px] text-white outline-none placeholder:text-white/50" />
            </div>
          </form>
          </> : <span className="flex-1" />}
          <button onClick={onClose} title="Done (Esc)"
                  className="rounded p-2 text-white/90 hover:bg-white/15">
            <X className="h-4 w-4" />
          </button>
        </div>

        {source.hasVideo ? (
          // Sized by height as well as width, so the controls below it stay
          // on screen on a laptop.
          <div className="relative mx-auto shrink-0 bg-black"
               style={{ aspectRatio: page ? `${pageW} / ${pageH}` : '16 / 9', width: `min(100%, calc(52vh * ${page ? pageW / pageH : 16 / 9}))` }}>
            <video ref={videoRef} autoPlay muted playsInline tabIndex={page ? 0 : -1}
                   {...(page ? { onClick: click, onMouseMove: move, onWheel: wheel, onKeyDown: key } : {})}
                   className={cn('h-full w-full object-contain outline-none', page && 'cursor-pointer focus:ring-2 focus:ring-purple-400')} />
          </div>
        ) : (
          <div className="grid h-32 shrink-0 place-items-center text-white/70"><Mic size={40} /></div>
        )}
        {page && (
          <p className="bg-chrome px-4 pt-2 text-[12px] text-white/70">
            Click the picture to use the page, then type. This is what goes to air.
          </p>
        )}
        <SourceControls source={source} onRemoved={onClose} />
      </div>
    </div>,
    document.body,
  )
}
