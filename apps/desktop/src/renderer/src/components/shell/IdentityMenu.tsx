import { useEffect, useRef, useState } from 'react'
import { ChevronDown, KeyRound, LogOut, Loader2, ShieldCheck, ShieldAlert } from 'lucide-react'
import { useLicence } from '../../hooks/useLicence'
import { LicenceDialog } from '../licence/LicenceDialog'
import { cn } from '../../lib/utils'

/**
 * Who this copy of GloryCast belongs to.
 *
 * There is no account to sign in to: the product is licensed per machine, so
 * the honest identity is the licence holder, and the honest opposite of
 * "sign out" is releasing this machine's seat. What stood here before was a
 * hardcoded "Demo Producer" that belonged to nobody and could not be changed.
 */
export function IdentityMenu({ compact = false }: { compact?: boolean }) {
  const { entitlement, loading, deviceId, deactivate, refresh } = useLicence()
  const [open, setOpen] = useState(false)
  const [dialog, setDialog] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) { setOpen(false); setConfirming(false) }
    }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); setConfirming(false) } }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc) }
  }, [open])

  const lic = entitlement.license
  const holder = lic?.organisation?.trim() || (entitlement.state === 'trial' ? 'Trial' : 'Unlicensed')
  const second = lic?.email?.trim() || entitlement.message
  const initial = holder.charAt(0).toUpperCase()
  const licensed = Boolean(lic)

  const onDeactivate = async () => {
    setBusy(true)
    try {
      await deactivate()
      await refresh()
      setOpen(false)
      setConfirming(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="relative" ref={box}>
        <button
          onClick={() => setOpen(o => !o)}
          title={licensed ? `Licensed to ${holder}` : entitlement.message}
          className={cn(
            'flex items-center gap-2.5 rounded-lg transition-colors hover:bg-white/[0.05]',
            compact ? 'p-0.5' : 'pl-1 pr-2 h-9',
          )}
        >
          <div className={cn(
            'w-[30px] h-[30px] rounded-full flex items-center justify-center text-[11px] font-bold text-white shrink-0',
            licensed
              ? 'bg-gradient-to-br from-[#a855f7] to-[#f97316]'
              : 'bg-white/10 text-white/60',
          )}>
            {loading ? <Loader2 size={13} className="animate-spin" /> : initial}
          </div>
          {!compact && (
            <>
              <div className="text-left leading-tight hidden lg:block max-w-[150px]">
                <div className="text-[11.5px] font-semibold text-white/90 truncate">{holder}</div>
                <div className="text-[9.5px] text-white/40 truncate">
                  {licensed ? `${entitlement.daysRemaining} days left` : entitlement.state}
                </div>
              </div>
              <ChevronDown size={13} className="text-white/35" />
            </>
          )}
        </button>

        {open && (
          <div className="absolute right-0 top-[calc(100%+6px)] w-[270px] rounded-xl border border-white/10 bg-[#15161c] shadow-2xl shadow-black/60 overflow-hidden z-50">
            <div className="px-3.5 py-3 border-b border-white/[0.07]">
              <div className="flex items-start gap-2">
                {licensed
                  ? <ShieldCheck size={14} className="text-emerald-400 mt-0.5 shrink-0" />
                  : <ShieldAlert size={14} className="text-amber-400 mt-0.5 shrink-0" />}
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold text-white/90 truncate">{holder}</div>
                  <div className="text-[10.5px] text-white/45 truncate">{second}</div>
                </div>
              </div>
              {licensed && (
                <div className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1 text-[10px]">
                  <Row label="Seats" value={String(lic!.seats)} />
                  <Row label="Days left" value={String(entitlement.daysRemaining)} />
                  <Row label="Expires" value={String(lic!.expiresAt).slice(0, 10)} />
                  <Row label="Machines" value={String(lic!.devices?.length ?? 1)} />
                </div>
              )}
              {deviceId && (
                <div className="mt-2 text-[9px] font-mono text-white/25 truncate" title={deviceId}>
                  this machine · {deviceId.slice(0, 12)}…
                </div>
              )}
            </div>

            <div className="p-1.5">
              <button
                onClick={() => { setDialog(true); setOpen(false) }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12px] text-white/80 hover:bg-white/[0.06] transition-colors"
              >
                <KeyRound size={13} className="text-white/45" />
                {licensed ? 'Licence details' : 'Enter a licence key'}
              </button>

              {licensed && !confirming && (
                <button
                  onClick={() => setConfirming(true)}
                  className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12px] text-white/80 hover:bg-white/[0.06] transition-colors"
                >
                  <LogOut size={13} className="text-white/45" />
                  Deactivate this machine
                </button>
              )}

              {licensed && confirming && (
                <div className="px-2.5 py-2">
                  {/* Releasing a seat is a real consequence, not a view change:
                      the product stops working here until a key is entered
                      again, so it is never one click away. */}
                  <p className="text-[10.5px] text-white/55 leading-snug mb-2">
                    This frees the seat for another machine. GloryCast stops
                    working here until you enter a licence key again.
                  </p>
                  <div className="flex gap-1.5">
                    <button
                      onClick={onDeactivate}
                      disabled={busy}
                      className="flex-1 h-7 rounded-md bg-red-500/85 hover:bg-red-500 text-[11px] font-semibold text-white disabled:opacity-60 transition-colors"
                    >
                      {busy ? 'Releasing…' : 'Deactivate'}
                    </button>
                    <button
                      onClick={() => setConfirming(false)}
                      disabled={busy}
                      className="flex-1 h-7 rounded-md bg-white/[0.07] hover:bg-white/[0.12] text-[11px] text-white/80 transition-colors"
                    >
                      Keep it
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <LicenceDialog open={dialog} onClose={() => { setDialog(false); void refresh() }} />
    </>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="text-white/35">{label}</span>
      <span className="text-white/70 font-medium tabular-nums truncate">{value}</span>
    </div>
  )
}
