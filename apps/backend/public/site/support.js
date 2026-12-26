/* ───────────────────────────────────────────────────────────────────────
   The support form.

   Kept apart from site.js so a failure in one cannot take the other with
   it: a broken scroll animation must not stop someone reporting that their
   licence will not activate.
   ─────────────────────────────────────────────────────────────────────── */
(function () {
  const form = document.getElementById('ticket-form')
  if (!form) return

  const send = document.getElementById('t-send')
  const note = document.getElementById('t-note')

  function say(text, bad) {
    note.textContent = text
    note.className = 'form-note' + (bad ? ' bad' : '')
  }

  form.addEventListener('submit', async e => {
    e.preventDefault()

    const data = Object.fromEntries(new FormData(form).entries())

    // Check here as well as on the server, so an obvious mistake is caught
    // without a round trip. The server still checks: this is for the
    // person's benefit, not the server's protection.
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test((data.email || '').trim())) {
      say('That email address does not look right — it is where the reply goes.', true)
      document.getElementById('t-email').focus()
      return
    }
    if ((data.subject || '').trim().length < 3) {
      say('Please give it a subject, even a short one.', true)
      document.getElementById('t-subject').focus()
      return
    }
    if ((data.body || '').trim().length < 10) {
      say('Please say a little more about what happened.', true)
      document.getElementById('t-body').focus()
      return
    }

    send.disabled = true
    send.textContent = 'Sending…'
    say('Sending…')

    try {
      const res = await fetch('/api/v1/support/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
      const json = await res.json().catch(() => null)

      if (!res.ok) {
        const msg = json && (json.message || json.error)
        throw new Error(Array.isArray(msg) ? msg.join(', ') : (msg || 'Something went wrong.'))
      }

      const ref = json && json.data && json.data.reference

      // Replace the form rather than clearing it. Someone who has just
      // described a problem at length should not be looking at an empty
      // box wondering whether it sent.
      form.innerHTML = ''
      const done = document.createElement('div')
      done.className = 'sent'
      const h = document.createElement('h3')
      h.textContent = 'Message received'
      const p = document.createElement('p')
      p.textContent = ref
        ? 'Your reference is ' + ref + '. A person will reply to the email address you gave. '
          + 'Keep the reference if you need to chase it.'
        : 'A person will reply to the email address you gave.'
      const back = document.createElement('a')
      back.className = 'btn btn-primary'
      back.href = '/'
      back.textContent = 'Back to GloryCast'
      done.append(h, p, back)
      form.append(done)
      form.scrollIntoView({ behavior: 'smooth', block: 'center' })
    } catch (err) {
      send.disabled = false
      send.textContent = 'Send message'
      // The real reason, not a generic apology. Someone who knows what went
      // wrong can often fix it themselves in one try.
      say(err.message, true)
    }
  })
})();
