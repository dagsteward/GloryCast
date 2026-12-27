import WebSocket from 'ws'
const t = (await (await fetch('http://127.0.0.1:9404/json/list')).json())
  .find(x => x.type === 'page' && x.url.startsWith('http'))
const ws = new WebSocket(t.webSocketDebuggerUrl); let id = 0
const send = (m, p = {}) => new Promise(r => { const my = ++id
  const h = x => { const d = JSON.parse(x); if (d.id === my) { ws.off('message', h); r(d) } }
  ws.on('message', h); ws.send(JSON.stringify({ id: my, method: m, params: p })) })
await new Promise(r => ws.on('open', r))
const ev = e => send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })
  .then(r => r?.result?.result?.value ?? ('EX: ' + (r?.result?.exceptionDetails?.exception?.description||'').split('\n')[0]))
const wait = ms => new Promise(r => setTimeout(r, ms))

await ev(`[...document.querySelectorAll('button')].find(b => /^CUT$/.test((b.textContent||'').trim()))?.click()`)
await wait(2000)
console.log('  after CUT     :', await ev(`/No Program/.test(document.body.innerText) ? 'STILL NO PROGRAM' : 'programme is live'`))

// Point Custom RTMP at the local sink, in the store the app is actually using.
console.log('  destination   :', await ev(`(() => {
  const raw = localStorage.getItem('glorycast-app'); if (!raw) return 'no store';
  const o = JSON.parse(raw); const d = o.state.destinations;
  for (const x of d) x.enabled = false;
  const c = d.find(x => x.id === 'custom');
  c.rtmpUrl = 'rtmp://127.0.0.1:1935/live/'; c.streamKey = 'testkey'; c.enabled = true; c.feed = 'primary';
  localStorage.setItem('glorycast-app', JSON.stringify(o));
  return 'custom -> ' + c.rtmpUrl + c.streamKey;
})()`))
ws.close()
