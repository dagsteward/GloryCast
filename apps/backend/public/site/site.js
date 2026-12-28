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

/* ── Buying against a licence you already own ──────────────────────────
   Two cards work this way: renewing, and adding machines. Both take a
   licence key, offer one or more ways to pay, and hand off to Stripe. The
   only differences are which element ids they use and which kinds they
   sell, so they share this rather than keeping two copies of the same
   eighty lines in step. */
(function () {
  // Loose on purpose. Anchoring the exact group count would reject a future
  // key format and tell a paying customer their valid key is wrong.
  const PLAUSIBLE = /^GC-[0-9A-Z-]{8,}$/i

  const wire = ({ field, error, buttons, fallback }) => {
    const f = document.getElementById(field)
    if (!f) return
    const err = document.getElementById(error)

    const labels = new Map()
    for (const [id] of buttons) {
      const el = document.getElementById(id)
      if (el) labels.set(el, el.innerHTML)
    }
    if (!labels.size) return

    const go = async (kind, pressed) => {
      err.textContent = ''
      const key = (f.value || '').trim().toUpperCase()
      if (!key) {
        err.textContent = 'Enter the licence key first.'
        f.focus()
        return
      }
      if (!PLAUSIBLE.test(key)) {
        err.textContent = 'That does not look like a licence key — they begin GC- '
          + 'and you will find yours in Settings, or in the email it arrived in.'
        f.focus()
        return
      }

      // All of them disable: a second click opens a second session.
      labels.forEach((_, b) => { b.disabled = true })
      pressed.textContent = 'Opening secure checkout…'
      try {
        const res = await fetch('/api/v1/billing/checkout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind, licenceKey: key }),
        })
        const body = await res.json().catch(() => null)
        const data = body && body.data ? body.data : body
        if (!res.ok || !data || !data.url) {
          // The API's own wording is better than anything generic: it knows
          // whether the key was unrecognised or checkout is simply down.
          const m = body && (body.message || body.error)
          throw new Error(
            Array.isArray(m) ? m.join(', ')
              : m || 'Checkout is not available right now. Please try again shortly.')
        }
        window.location.assign(data.url)
      } catch (e) {
        err.textContent = e.message
        labels.forEach((html, b) => { b.disabled = false; b.innerHTML = html })
      }
    }

    for (const [id, kind] of buttons) {
      const el = document.getElementById(id)
      if (el) el.addEventListener('click', () => go(kind, el))
    }
    // Enter is what anyone typing a key will press.
    f.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return
      const el = document.getElementById(fallback)
      if (el) go(buttons.find(b => b[0] === fallback)[1], el)
    })
  }

  wire({
    field: 'renew-key',
    error: 'renew-error',
    buttons: [
      ['renew-annual', 'renewal-annual'],
      ['renew-monthly', 'renewal-monthly'],
      ['renew', 'renewal'],
    ],
    // The cheapest option, and the one most people want.
    fallback: 'renew-annual',
  })

  wire({
    field: 'seat-key',
    error: 'seat-error',
    buttons: [['seat-buy', 'seat']],
    fallback: 'seat-buy',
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

/* ── The hero rotator ──────────────────────────────────────────────────
   Cycles the hero photograph through the kinds of show the software is
   for. The dots are built here rather than in the markup so that a
   visitor without JavaScript never sees a control that does nothing. */
(function () {
  var photo = document.getElementById('hero-photo')
  var bar   = document.getElementById('hero-rotator')
  var label = document.getElementById('rot-label')
  var dots  = document.getElementById('rot-dots')
  if (!photo || !bar || !label || !dots) return

  var slides = [].slice.call(photo.querySelectorAll('img'))
  if (slides.length < 2) return

  var i = 0
  var timer = null
  var HOLD = 10000

  slides.forEach(function (sl, n) {
    var b = document.createElement('button')
    b.type = 'button'
    b.setAttribute('role', 'tab')
    b.setAttribute('aria-selected', n === 0 ? 'true' : 'false')
    // The dot is a 22px bar with no text, so it needs a name of its own.
    b.setAttribute('aria-label', sl.getAttribute('data-label') || ('Slide ' + (n + 1)))
    b.addEventListener('click', function () { show(n); restart() })
    dots.appendChild(b)
  })
  var buttons = [].slice.call(dots.children)

  // The copy and the screenshot belong to the slide as much as the photograph
  // does: a hero that changes only its backdrop is saying the same thing five
  // times over a different picture.
  var h1a   = document.getElementById('hero-h1a')
  var h1b   = document.getElementById('hero-h1b')
  var lede  = document.getElementById('hero-lede')
  var shot  = document.getElementById('hero-shot')
  var stitle = document.getElementById('hero-shot-title')

  // Fetch each screenshot once, up front but idly, so a slide change swaps a
  // decoded image instead of showing a gap while the network answers.
  var warmed = false
  function warmShots() {
    if (warmed) return
    warmed = true
    for (var k = 0; k < slides.length; k++) {
      var src = slides[k].getAttribute('data-shot')
      if (src) { var im = new Image(); im.decoding = 'async'; im.src = src }
    }
  }

  function setCopy(el, html) {
    if (el && html != null) el.innerHTML = html
  }

  function show(n) {
    if (n === i) return
    slides[i].classList.remove('is-on')
    buttons[i].setAttribute('aria-selected', 'false')
    i = n
    var s = slides[i]
    s.classList.add('is-on')
    buttons[i].setAttribute('aria-selected', 'true')
    label.textContent = s.getAttribute('data-label') || ''

    setCopy(h1a,  s.getAttribute('data-h1a'))
    setCopy(h1b,  s.getAttribute('data-h1b'))
    setCopy(lede, s.getAttribute('data-lede'))
    setCopy(stitle, s.getAttribute('data-shot-title'))

    var src = s.getAttribute('data-shot')
    if (shot && src && shot.getAttribute('src') !== src) {
      // Cross-fade rather than cut: a screenshot that snaps draws the eye to
      // the swap instead of to the software.
      shot.style.opacity = '0'
      var swap = new Image()
      swap.onload = function () { shot.src = src; shot.style.opacity = '1' }
      swap.onerror = function () { shot.style.opacity = '1' }
      swap.src = src
    }
  }

  function next() { show((i + 1) % slides.length) }

  function start() {
    warmShots()
    if (timer) return
    // Someone who has asked for less motion gets the dots and no cycling.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    timer = setInterval(next, HOLD)
  }
  function stop() { if (timer) { clearInterval(timer); timer = null } }
  function restart() { stop(); start() }

  // A hero that keeps cross-fading in a tab nobody is looking at is pure
  // battery for nothing, and on a phone that is somebody's morning.
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stop(); else start()
  })

  // Likewise once the hero has been scrolled past.
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) start(); else stop() })
    }, { threshold: 0.12 }).observe(photo)
  }

  bar.removeAttribute('hidden')
  start()
})();
