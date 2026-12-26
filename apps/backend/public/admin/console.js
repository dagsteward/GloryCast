/* ───────────────────────────────────────────────────────────────────────
   GloryCast business console.

   Plain ES2020, no build step: this is served as a static file by the API,
   and it must keep working when the studio's tooling changes underneath it.

   Everything rendered here comes from /api/v1/admin, which is SUPER_ADMIN
   only. The token lives in sessionStorage rather than localStorage so that
   closing the tab ends the session — this console can revoke a customer's
   licence, and a forgotten tab on a shared machine should not be able to.
   ─────────────────────────────────────────────────────────────────────── */

const API = '/api/v1'
const TOKEN_KEY = 'gc-console-token'

let token = sessionStorage.getItem(TOKEN_KEY) || ''
let licences = []
let licFilter = { q: '', status: '' }

/* ── Helpers ──────────────────────────────────────────────────────────── */

const $ = s => document.querySelector(s)
const el = (tag, cls, text) => {
  const n = document.createElement(tag)
  if (cls) n.className = cls
  if (text !== undefined) n.textContent = text
  return n
}

/** Text, never markup. Everything below renders operator-supplied strings
 *  (organisation names, emails, event detail) and none of it is trusted. */
function cell(row, text, cls) {
  const td = el('td', cls)
  td.textContent = text ?? '—'
  row.appendChild(td)
  return td
}

function date(v) {
  if (!v) return '—'
  return new Date(v).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

function ago(v) {
  const s = (Date.now() - new Date(v).getTime()) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return Math.floor(s / 60) + 'm ago'
  if (s < 86400) return Math.floor(s / 3600) + 'h ago'
  if (s < 604800) return Math.floor(s / 86400) + 'd ago'
  return date(v)
}

function daysUntil(v) {
  return Math.ceil((new Date(v).getTime() - Date.now()) / 86400000)
}

async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(opts.headers || {}),
    },
  })
  if (res.status === 401 || res.status === 403) { signOut(); throw new Error('Session ended') }
  if (!res.ok) {
    let msg = 'Request failed (' + res.status + ')'
    try {
      const j = await res.json()
      const m = j.message ?? j.error ?? j?.data?.message
      if (m) msg = Array.isArray(m) ? m.join(', ') : m
    } catch {}
    throw new Error(msg)
  }
  if (res.status === 204) return null
  const body = await res.json()
  // The API wraps every payload as { success, data }. Unwrap here, once,
  // so no caller has to know — and tolerate a bare payload in case some
  // route is not wrapped.
  return body && typeof body === 'object' && 'success' in body && 'data' in body
    ? body.data
    : body
}

/* ── Session ──────────────────────────────────────────────────────────── */

$('#login-form').addEventListener('submit', async e => {
  e.preventDefault()
  const btn = $('#login-btn'), err = $('#login-error')
  err.textContent = ''
  btn.disabled = true
  btn.textContent = 'Signing in…'
  try {
    const r = await fetch(API + '/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: $('#login-email').value.trim(), password: $('#login-pass').value }),
    })
    if (!r.ok) throw new Error(r.status === 401 ? 'Those details were not recognised.' : 'Sign-in failed (' + r.status + ')')
    const raw = await r.json()
    const data = raw && raw.data ? raw.data : raw
    const t = data.accessToken || data.access_token || data?.tokens?.accessToken
    if (!t) throw new Error('The server signed you in but returned no token.')
    token = t
    sessionStorage.setItem(TOKEN_KEY, token)
    $('#who').textContent = data?.user?.email || $('#login-email').value.trim()
    $('#login-pass').value = ''
    await start()
  } catch (e2) {
    // A wrong password and a server fault must not read the same, or you
    // spend the morning resetting a password that was never the problem.
    err.textContent = e2.message
  } finally {
    btn.disabled = false
    btn.textContent = 'Sign in'
  }
})

function signOut() {
  token = ''
  sessionStorage.removeItem(TOKEN_KEY)
  $('#shell').hidden = true
  $('#auth').hidden = false
}
$('#logout-btn').addEventListener('click', signOut)

/* ── Navigation ───────────────────────────────────────────────────────── */

const PAGES = ['overview', 'licences', 'customers', 'activity']

$('#nav').addEventListener('click', e => {
  const b = e.target.closest('button[data-page]')
  if (b) show(b.dataset.page)
})

function show(page) {
  for (const p of PAGES) $('#page-' + p).hidden = p !== page
  for (const b of $('#nav').querySelectorAll('button')) {
    if (b.dataset.page === page) b.setAttribute('aria-current', 'page')
    else b.removeAttribute('aria-current')
  }
  if (page === 'customers') loadCustomers()
}

/* ── Overview ─────────────────────────────────────────────────────────── */

function tile(label, value, note, tone) {
  const t = el('div', 'tile' + (tone ? ' ' + tone : ''))
  t.append(el('div', 'tile-k', label), el('div', 'tile-v', String(value)))
  if (note) t.append(el('div', 'tile-n', note))
  return t
}

async function loadOverview() {
  const [o, m] = await Promise.all([api('/admin/overview'), api('/admin/metrics')])
  const c = o.counts || {}

  const tiles = $('#tiles')
  tiles.textContent = ''
  tiles.append(
    tile('Active licences', c.ACTIVE || 0, (c.TRIAL || 0) + ' on trial', 'ok'),
    tile('Seats sold', m.seatsSold, m.seatsInUse + ' machines activated'),
    tile('Seat use', m.utilisation + '%', 'of seats paid for'),
    tile('Expiring in 30 days', o.expiringSoon || 0,
         o.expiringSoon ? 'Worth a renewal note' : 'Nothing to chase',
         o.expiringSoon ? 'warn' : ''),
    tile('Revoked or cancelled', (c.REVOKED || 0) + (c.CANCELLED || 0), 'No longer usable',
         (c.REVOKED || 0) ? 'bad' : ''),
  )

  // Utilisation is the one number worth a bar: a glance should say whether
  // customers are actually installing what they bought.
  const bar = el('div', 'bar')
  const fill = el('i')
  fill.style.width = Math.min(100, m.utilisation) + '%'
  bar.appendChild(fill)
  tiles.children[2].appendChild(bar)

  if (m.emailConfigured === false) {
    const warn = el('div', 'tile bad')
    warn.append(
      el('div', 'tile-k', 'Email is off'),
      el('div', 'tile-n', 'Issued keys are written to the log, not sent. ' +
        'Set RESEND_API_KEY, or send every key by hand.'),
    )
    warn.style.gridColumn = '1 / -1'
    tiles.prepend(warn)
  }

  drawChart(m.series || [])
  feed($('#overview-feed'), (o.recentEvents || []).slice(0, 9))
  feed($('#activity-feed'), o.recentEvents || [])
}

function feed(ul, events) {
  ul.textContent = ''
  if (!events.length) {
    const li = el('li')
    li.appendChild(el('span', 'note', 'Nothing has happened yet.'))
    ul.appendChild(li)
    return
  }
  for (const e of events) {
    const li = el('li')
    li.appendChild(el('span', 'dot ' + tone(e.type)))
    const body = el('div')
    const org = e.license?.organisation || 'Unknown'
    body.appendChild(el('div', null, label(e.type) + ' — ' + org))
    if (e.detail) body.appendChild(el('div', 'note', e.detail))
    li.appendChild(body)
    const t = el('time', null, ago(e.createdAt))
    t.dateTime = e.createdAt
    li.appendChild(t)
    ul.appendChild(li)
  }
}

/** Strip the admin_ prefix so the dot colours match the plain events. */
function tone(type) { return String(type || '').replace(/^admin_/, '') }

function label(type) {
  const m = {
    activate: 'Machine activated', deactivate: 'Machine released',
    refresh: 'Licence refreshed', issued: 'Licence issued',
    renewed: 'Licence renewed',
    // The service writes both a bare status event and an admin_ prefixed
    // one. Showing the raw string tells an operator nothing.
    active: 'Licence reactivated', cancelled: 'Licence cancelled',
    revoked: 'Licence revoked', expired: 'Licence expired',
    admin_active: 'Reactivated by an operator',
    admin_cancelled: 'Cancelled by an operator',
    admin_revoked: 'Revoked by an operator',
    admin_expired: 'Marked expired by an operator',
  }
  if (m[type]) return m[type]
  // Last resort: make an unknown type readable rather than printing a
  // database value at someone.
  return String(type || 'Event').replace(/^admin_/, '').replace(/_/g, ' ')
    .replace(/^./, c => c.toUpperCase())
}

/** A small inline chart. Hand-drawn SVG rather than a charting library:
 *  one dependency fewer on a page that must not break. */
function drawChart(series) {
  const host = $('#chart')
  host.textContent = ''
  const W = 640, H = 170, pad = 8
  const peak = Math.max(1, ...series.map(s => Math.max(s.issued, s.activations)))
  const n = Math.max(1, series.length)
  const bw = (W - pad * 2) / n

  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`)
  svg.setAttribute('preserveAspectRatio', 'none')
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label',
    `Licences issued and machines activated per week over the last ${n} weeks`)

  for (let g = 0; g <= 3; g++) {
    const y = pad + ((H - pad * 2) / 3) * g
    const line = document.createElementNS(ns, 'line')
    line.setAttribute('x1', pad); line.setAttribute('x2', W - pad)
    line.setAttribute('y1', y);   line.setAttribute('y2', y)
    line.setAttribute('stroke', 'rgba(255,255,255,.06)')
    svg.appendChild(line)
  }

  series.forEach((s, i) => {
    const pair = [['issued', '#7c5cff'], ['activations', '#34d399']]
    pair.forEach(([k, colour], j) => {
      const v = s[k] || 0
      const h = (v / peak) * (H - pad * 2)
      const w = (bw - 7) / 2
      const r = document.createElementNS(ns, 'rect')
      r.setAttribute('x', pad + i * bw + 2 + j * (w + 2))
      r.setAttribute('y', H - pad - h)
      r.setAttribute('width', Math.max(2, w))
      r.setAttribute('height', Math.max(v > 0 ? 2 : 0, h))
      r.setAttribute('rx', 2)
      r.setAttribute('fill', colour)
      r.setAttribute('opacity', v ? .92 : 0)
      const title = document.createElementNS(ns, 'title')
      title.textContent = `Week of ${date(s.weekStart)}: ${v} ${k}`
      r.appendChild(title)
      svg.appendChild(r)
    })
  })

  host.appendChild(svg)
}

/* ── Licences ─────────────────────────────────────────────────────────── */

let searchTimer = 0
$('#lic-search').addEventListener('input', e => {
  licFilter.q = e.target.value.trim()
  clearTimeout(searchTimer)
  searchTimer = setTimeout(loadLicences, 220)
})
$('#lic-status').addEventListener('change', e => {
  licFilter.status = e.target.value
  loadLicences()
})

async function loadLicences() {
  const qs = new URLSearchParams()
  if (licFilter.q) qs.set('q', licFilter.q)
  if (licFilter.status) qs.set('status', licFilter.status)
  qs.set('limit', '100')
  const data = await api('/admin/licences?' + qs)
  licences = data.items || data.data || (Array.isArray(data) ? data : [])

  const body = $('#lic-rows'), empty = $('#lic-empty')
  body.textContent = ''
  if (!licences.length) {
    empty.hidden = false
    empty.textContent = ''
    empty.append(
      el('strong', null, licFilter.q || licFilter.status ? 'Nothing matched' : 'No licences yet'),
      el('div', null, licFilter.q || licFilter.status
        ? 'Try a different search, or clear the status filter.'
        : 'Issue the first one and it will appear here.'),
    )
    return
  }
  empty.hidden = true

  for (const l of licences) {
    const tr = el('tr', 'clickable')
    tr.tabIndex = 0

    const org = el('td')
    org.appendChild(el('div', null, l.organisation || '—'))
    org.appendChild(el('div', 'note', l.email || ''))
    tr.appendChild(org)

    cell(tr, l.key, 'mono')

    const st = el('td')
    st.appendChild(el('span', 'pill ' + (l.status || ''), (l.status || '').toLowerCase()))
    tr.appendChild(st)

    cell(tr, l.seats, 'num')

    const d = daysUntil(l.expiresAt)
    const ex = el('td')
    ex.appendChild(el('div', null, date(l.expiresAt)))
    if (l.status === 'ACTIVE' && d >= 0 && d <= 30) {
      ex.appendChild(el('div', 'note', 'in ' + d + ' day' + (d === 1 ? '' : 's')))
    }
    tr.appendChild(ex)

    const open = () => openLicence(l.key)
    tr.addEventListener('click', open)
    tr.addEventListener('keydown', e => { if (e.key === 'Enter') open() })
    body.appendChild(tr)
  }
}

/* ── Licence drawer ───────────────────────────────────────────────────── */

function closeOverlays() { $('#overlays').textContent = '' }

async function openLicence(key) {
  const host = $('#overlays')
  host.textContent = ''
  const scrim = el('div', 'scrim')
  scrim.addEventListener('click', closeOverlays)
  const drawer = el('aside', 'drawer')
  drawer.setAttribute('role', 'dialog')
  drawer.setAttribute('aria-label', 'Licence ' + key)
  const head = el('div', 'drawer-head')
  head.appendChild(el('h3', null, 'Loading…'))
  const body = el('div', 'drawer-body')
  drawer.append(head, body)
  host.append(scrim, drawer)

  let data
  try { data = await api('/admin/licences/' + encodeURIComponent(key)) }
  catch (e) { body.appendChild(el('p', 'err', e.message)); return }

  if (!data.found) {
    head.textContent = ''
    head.appendChild(el('h3', null, 'Not found'))
    body.appendChild(el('p', 'note', 'No licence with that key.'))
    return
  }

  const l = data.licence
  head.textContent = ''
  head.appendChild(el('h3', null, l.organisation || 'Licence'))
  const sub = el('div', 'note')
  sub.textContent = l.email || ''
  head.appendChild(sub)

  body.textContent = ''
  const keyBox = el('div', 'keyout', l.key)
  body.appendChild(keyBox)

  const dl = el('dl', 'kv')
  const add = (k, v) => { dl.append(el('dt', null, k), el('dd', null, v)) }
  add('Status', (l.status || '').toLowerCase())
  add('Seats', data.seatsInUse + ' of ' + l.seats + ' in use')
  add('Issued', date(l.issuedAt))
  add('Expires', date(l.expiresAt) +
      (l.status === 'ACTIVE' && daysUntil(l.expiresAt) >= 0
        ? ' (' + daysUntil(l.expiresAt) + ' days)' : ''))
  if (l.provider) add('Billing', l.provider)
  body.appendChild(dl)

  const actions = el('div', 'row-end')
  actions.style.justifyContent = 'flex-start'

  const resend = el('button', 'btn btn-sm', 'Resend to customer')
  resend.addEventListener('click', async () => {
    resend.disabled = true
    resend.textContent = 'Sending…'
    try {
      const r = await api('/licence/' + encodeURIComponent(l.key) + '/resend', { method: 'POST' })
      // The endpoint reports whether it actually went. Saying "Sent" on a
      // false here would leave a customer waiting for nothing.
      if (r && r.sent === false) {
        resend.textContent = 'Not sent'
        body.appendChild(el('p', 'err',
          'Email is not configured on this deployment, so nothing was sent. ' +
          'Copy the key above and send it yourself.'))
      } else {
        resend.textContent = 'Sent'
      }
    } catch (e) {
      resend.textContent = 'Could not send'
      // Email is not configured in every deployment, so say so rather than
      // leaving the operator thinking the customer has the key.
      body.appendChild(el('p', 'err', e.message))
    }
  })
  actions.appendChild(resend)

  if (l.status === 'ACTIVE' || l.status === 'TRIAL') {
    const revoke = el('button', 'btn btn-sm btn-danger', 'Revoke')
    revoke.addEventListener('click', () => confirmStatus(l, 'REVOKED'))
    actions.appendChild(revoke)
    const cancel = el('button', 'btn btn-sm', 'Cancel')
    cancel.addEventListener('click', () => confirmStatus(l, 'CANCELLED'))
    actions.appendChild(cancel)
  } else {
    const back = el('button', 'btn btn-sm', 'Reactivate')
    back.addEventListener('click', () => confirmStatus(l, 'ACTIVE'))
    actions.appendChild(back)
  }
  body.appendChild(actions)

  body.appendChild(el('div', 'sub', 'Machines'))
  const live = (l.devices || []).filter(d => !d.releasedAt)
  const past = (l.devices || []).filter(d => d.releasedAt)
  if (!l.devices?.length) {
    body.appendChild(el('p', 'note', 'Never activated. The customer has the key but has not installed it.'))
  } else {
    const ul = el('ul', 'feed')
    for (const d of [...live, ...past]) {
      const li = el('li')
      li.appendChild(el('span', 'dot ' + (d.releasedAt ? 'deactivate' : 'activate')))
      const box = el('div')
      box.appendChild(el('div', null, d.deviceName || 'Unnamed machine'))
      box.appendChild(el('div', 'note',
        (d.appVersion ? 'v' + d.appVersion + ' · ' : '') +
        (d.releasedAt ? 'released ' + ago(d.releasedAt) : 'last seen ' + ago(d.lastSeenAt))))
      li.appendChild(box)
      ul.appendChild(li)
    }
    body.appendChild(ul)
  }

  body.appendChild(el('div', 'sub', 'History'))
  const hist = el('ul', 'feed')
  for (const e of l.events || []) {
    const li = el('li')
    li.appendChild(el('span', 'dot ' + tone(e.type)))
    const box = el('div')
    box.appendChild(el('div', null, label(e.type)))
    if (e.detail) box.appendChild(el('div', 'note', e.detail))
    li.appendChild(box)
    const t = el('time', null, ago(e.createdAt))
    t.dateTime = e.createdAt
    li.appendChild(t)
    hist.appendChild(li)
  }
  if (!(l.events || []).length) hist.appendChild(el('li')).appendChild(el('span', 'note', 'No history.'))
  body.appendChild(hist)
}

/* ── Status change ────────────────────────────────────────────────────── */

const CONSEQUENCE = {
  REVOKED:   'Every machine on this licence stops working at its next check. Use this for fraud or a chargeback.',
  CANCELLED: 'The licence runs to the end of its term and is not renewed. Machines keep working until then.',
  ACTIVE:    'The licence works again, on every machine already activated.',
}

function confirmStatus(licence, status) {
  const host = $('#overlays')
  const scrim = el('div', 'scrim')
  const modal = el('div', 'modal')
  const card = el('div', 'modal-card')

  card.appendChild(el('h3', null, status === 'ACTIVE' ? 'Reactivate this licence?' : 'Change this licence?'))
  card.appendChild(el('p', 'note', licence.organisation + ' — ' + licence.key))
  // Say what it does before asking, not after. Revoking is felt by a
  // customer mid-service and there is no undo that gives them that back.
  card.appendChild(el('p', null, CONSEQUENCE[status]))

  const f = el('div', 'field')
  const lab = el('label', null, 'Note for the record (optional)')
  lab.setAttribute('for', 'status-note')
  const note = el('input', 'input')
  note.id = 'status-note'
  note.placeholder = 'Chargeback, duplicate order, support replacement…'
  f.append(lab, note)
  card.appendChild(f)

  const err = el('p', 'err')
  card.appendChild(err)

  const row = el('div', 'row-end')
  const no = el('button', 'btn', 'Keep as is')
  no.addEventListener('click', closeOverlays)
  const yes = el('button', 'btn ' + (status === 'ACTIVE' ? 'btn-primary' : 'btn-danger'),
    status === 'ACTIVE' ? 'Reactivate' : status === 'REVOKED' ? 'Revoke now' : 'Cancel licence')
  yes.addEventListener('click', async () => {
    yes.disabled = true
    yes.textContent = 'Working…'
    try {
      await api('/admin/licences/' + encodeURIComponent(licence.key) + '/status', {
        method: 'POST',
        body: JSON.stringify({ status, note: note.value || undefined }),
      })
      closeOverlays()
      await Promise.all([loadLicences(), loadOverview()])
    } catch (e) {
      err.textContent = e.message
      yes.disabled = false
      yes.textContent = 'Try again'
    }
  })
  row.append(no, yes)
  card.appendChild(row)

  modal.appendChild(card)
  host.append(scrim, modal)
  note.focus()
}

/* ── Issue ────────────────────────────────────────────────────────────── */

for (const b of document.querySelectorAll('[data-issue]')) b.addEventListener('click', issueDialog)

function issueDialog() {
  const host = $('#overlays')
  host.textContent = ''
  const scrim = el('div', 'scrim')
  scrim.addEventListener('click', closeOverlays)
  const modal = el('div', 'modal')
  const card = el('div', 'modal-card')

  card.appendChild(el('h3', null, 'Issue a licence'))
  card.appendChild(el('p', 'note', 'The customer activates with the key this produces.'))

  const mk = (id, labelText, type, value, placeholder) => {
    const f = el('div', 'field')
    const l = el('label', null, labelText)
    l.setAttribute('for', id)
    const i = el('input', 'input')
    i.id = id; i.type = type
    if (value !== undefined) i.value = value
    if (placeholder) i.placeholder = placeholder
    f.append(l, i)
    card.appendChild(f)
    return i
  }
  const org = mk('issue-org', 'Organisation', 'text', '', 'Riverside Media')
  const email = mk('issue-email', 'Email', 'email', '', 'name@example.com')
  const seats = mk('issue-seats', 'Seats', 'number', '2')
  seats.min = '1'
  const term = mk('issue-term', 'Term in days', 'number', '365')
  term.min = '1'; term.max = '3650'

  const err = el('p', 'err')
  card.appendChild(err)

  const row = el('div', 'row-end')
  const no = el('button', 'btn', 'Cancel')
  no.addEventListener('click', closeOverlays)
  const yes = el('button', 'btn btn-primary', 'Issue')
  yes.addEventListener('click', async () => {
    if (!org.value.trim() || !email.value.trim()) {
      err.textContent = 'An organisation and an email are both needed.'
      return
    }
    yes.disabled = true
    yes.textContent = 'Issuing…'
    try {
      const r = await api('/licence/issue', {
        method: 'POST',
        body: JSON.stringify({
          organisation: org.value.trim(),
          email: email.value.trim(),
          seats: Number(seats.value) || 2,
          termDays: Number(term.value) || 365,
        }),
      })
      const key = r.key || r.licence?.key || r.license?.key
      card.textContent = ''
      card.appendChild(el('h3', null, 'Licence issued'))
      card.appendChild(el('p', 'note', org.value.trim() + ' — ' + email.value.trim()))
      card.appendChild(el('div', 'keyout', key || 'issued'))
      // Email is not wired up in every deployment, so never imply it was
      // sent. The operator needs to know whether to copy this by hand.
      card.appendChild(el('p', 'note',
        'Copy this now. If email is configured the customer has it too; if not, send it yourself.'))
      const done = el('div', 'row-end')
      if (key && navigator.clipboard) {
        const copy = el('button', 'btn', 'Copy key')
        copy.addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(key); copy.textContent = 'Copied' }
          catch { copy.textContent = 'Select it by hand' }
        })
        done.appendChild(copy)
      }
      const close = el('button', 'btn btn-primary', 'Done')
      close.addEventListener('click', async () => {
        closeOverlays()
        await Promise.all([loadLicences(), loadOverview()])
      })
      done.appendChild(close)
      card.appendChild(done)
    } catch (e) {
      err.textContent = e.message
      yes.disabled = false
      yes.textContent = 'Try again'
    }
  })
  row.append(no, yes)
  card.appendChild(row)

  modal.appendChild(card)
  host.append(scrim, modal)
  org.focus()
}

/* ── Customers ────────────────────────────────────────────────────────── */

async function loadCustomers() {
  const rows = await api('/admin/churches')
  const body = $('#cust-rows'), empty = $('#cust-empty')
  body.textContent = ''
  if (!rows.length) {
    empty.hidden = false
    empty.textContent = ''
    empty.append(el('strong', null, 'No organisations yet'),
                 el('div', null, 'They appear here once someone creates an account.'))
    return
  }
  empty.hidden = true
  for (const c of rows) {
    const tr = el('tr')
    cell(tr, c.name)
    cell(tr, c.slug, 'mono')
    cell(tr, c.country)
    cell(tr, c.subscriptionTier)
    cell(tr, c._count?.users ?? 0, 'num')
    cell(tr, c._count?.streams ?? 0, 'num')
    cell(tr, date(c.createdAt))
    body.appendChild(tr)
  }
}

/* ── Boot ─────────────────────────────────────────────────────────────── */

document.addEventListener('keydown', e => { if (e.key === 'Escape') closeOverlays() })

async function start() {
  $('#auth').hidden = true
  $('#shell').hidden = false
  show('overview')
  try {
    await Promise.all([loadOverview(), loadLicences()])
  } catch (e) {
    if (token) console.error(e)
  }
}

if (token) start()
