/* Shared behaviour for the marketing pages. Plain ES2020, no build step. */

/* ── Scroll reveal ────────────────────────────────────────────────────
   Opt-in via .rise. Anything not revealed within a moment is shown
   anyway, so a visitor never ends up staring at a blank section because
   an observer did not fire. */
(function () {
  const items = document.querySelectorAll('.rise')
  if (!items.length) return

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (reduced || !('IntersectionObserver' in window)) {
    for (const n of items) n.classList.add('in')
    return
  }

  let fired = false
  const io = new IntersectionObserver((entries, obs) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue
      fired = true
      e.target.classList.add('in')
      obs.unobserve(e.target)
    }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 })

  for (const n of items) io.observe(n)

  // A safety net for the case where the observer never works at all. It
  // must not fire on a working page: a visitor who reads the hero for a
  // few seconds before scrolling would otherwise find everything already
  // revealed, and the effect would never be seen by anyone but the hasty.
  setTimeout(() => {
    if (fired) return
    for (const n of items) n.classList.add('in')
  }, 2500)
})();

/* ── Checkout ─────────────────────────────────────────────────────────
   The button asks the API for a Stripe-hosted page and goes there. No
   card field ever exists on this site. */
(function () {
  const buy = document.getElementById('buy')
  if (!buy) return
  const err = document.getElementById('buy-error')
  const original = buy.textContent

  buy.addEventListener('click', async () => {
    err.textContent = ''
    buy.disabled = true
    buy.textContent = 'Opening secure checkout…'
    try {
      const res = await fetch('/api/v1/billing/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'perpetual' }),
      })
      const body = await res.json().catch(() => null)
      const data = body && body.data ? body.data : body
      if (!res.ok || !data || !data.url) {
        // Say what actually happened. "Something went wrong" sends people
        // to support for a problem they could have solved themselves.
        const m = body && (body.message || body.error)
        throw new Error(
          Array.isArray(m) ? m.join(', ')
            : m || 'Checkout is not available right now. Please try again shortly.')
      }
      window.location.assign(data.url)
    } catch (e) {
      err.textContent = e.message
      buy.disabled = false
      buy.textContent = original
    }
  })
})();

/* ── The mobile menu ───────────────────────────────────────────────────
   Below 860px the nav links are hidden by CSS. Until this existed there
   was nothing in their place, so Features, Pricing, Requirements and the
   FAQ could not be reached at all from a phone. */
(function () {
  var toggle = document.getElementById('nav-toggle')
  var drawer = document.getElementById('nav-drawer')
  if (!toggle || !drawer) return

  function setOpen(open) {
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false')
    if (open) drawer.removeAttribute('hidden')
    else drawer.setAttribute('hidden', '')
  }

  toggle.addEventListener('click', function () {
    setOpen(toggle.getAttribute('aria-expanded') !== 'true')
  })

  // Tapping a link should close it; an in-page anchor does not reload, so
  // the drawer would otherwise stay over the section just jumped to.
  drawer.addEventListener('click', function (e) {
    if (e.target.tagName === 'A') setOpen(false)
  })

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') setOpen(false)
  })

  // Rotating a phone to landscape can cross the breakpoint, which would
  // leave an open drawer stranded above a nav that is visible again.
  window.addEventListener('resize', function () {
    if (window.innerWidth > 860) setOpen(false)
  })
})();
