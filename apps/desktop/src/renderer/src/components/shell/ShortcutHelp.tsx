import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Keyboard, X } from 'lucide-react'
import { SHORTCUTS, SHORTCUT_GROUPS, NAV_SHORTCUTS } from '../../lib/shortcuts'
import { useOverlayStore } from '../../stores/overlayStore'
import { cn } from '../../lib/utils'

/**
 * The shortcuts the shell owns, and the sheet that lists them.
 *
 * Navigation and the overlay bus are bound here rather than in the pages
 * they act on, because both have to work from anywhere: an overlay is
 * punched while watching programme, not while looking at the overlay row,
 * and that is the entire point of having a key for it.
 *
 * Nothing here can put the studio on air or start a recording. See the note
 * in lib/shortcuts.ts.
 */

function isTyping(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null
  if (!node?.tagName) return false
  const tag = node.tagName.toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || node.isContentEditable
}

export function ShortcutHelp() {
  const [open, setOpen] = useState(false)
  const navigate = useNavigate()
  const toggleOverlay = useOverlayStore(s => s.toggle)
  const allOff = useOverlayStore(s => s.allOff)

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (isTyping(e.target)) return

      // Esc closes the sheet before anything else looks at the key, so it
      // cannot also clear a graphic on the way out.
      if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false); return }

      // '?' is Shift+/ on most layouts; match the character, not the code.
      if (e.key === '?') { e.preventDefault(); setOpen(o => !o); return }

      // F1–F4 punch the overlay bus. Shift+F1 pulls everything off, which is
      // the key worth having when something is wrong on air.
      const fn = /^F([1-4])$/.exec(e.key)
      if (fn && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault()
        if (e.shiftKey) allOff()
        else toggleOverlay(Number(fn[1]) - 1)
        return
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        const hit = NAV_SHORTCUTS.find(n => n.key === e.key.toLowerCase())
        if (hit) { e.preventDefault(); navigate(hit.path) }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, navigate, toggleOverlay, allOff])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/55 backdrop-blur-sm"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-[min(640px,92vw)] max-h-[82vh] overflow-y-auto rounded-xl bg-chrome border border-white/12 shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 px-4 py-3 border-b border-white/[0.07] sticky top-0 bg-chrome">
          <Keyboard size={14} className="text-white/55" />
          <h2 className="text-[13px] font-semibold text-white/90">Keyboard shortcuts</h2>
          <button
            onClick={() => setOpen(false)}
            className="ml-auto p-1 rounded text-white/45 hover:text-white/80 hover:bg-white/[0.08] transition-colors"
          ><X size={13} /></button>
        </div>

        <div className="p-4 grid grid-cols-2 gap-x-6 gap-y-4">
          {SHORTCUT_GROUPS.map(group => {
            const items = SHORTCUTS.filter(s => s.group === group)
            if (!items.length) return null
            return (
              <div key={group}>
                <p className="text-[9px] font-bold uppercase tracking-wider text-white/40 mb-1.5">{group}</p>
                <div className="space-y-1">
                  {items.map(s => (
                    <div key={s.keys + s.label} className="flex items-baseline gap-2">
                      <kbd className={cn(
                        'shrink-0 px-1.5 py-0.5 rounded text-[9.5px] font-mono',
                        'bg-white/[0.08] border border-white/12 text-white/80',
                      )}>{s.keys}</kbd>
                      <span className="text-[10.5px] text-white/65 leading-snug">{s.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>

        <p className="px-4 pb-4 text-[9.5px] leading-relaxed text-white/35">
          Going live, recording and Take have no shortcut on purpose. Each is one
          keystroke from a public, irreversible mistake, and none is hard to reach
          with the mouse.
        </p>
      </div>
    </div>
  )
}
