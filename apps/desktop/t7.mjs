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

await ev(`location.hash = '#/settings'`); await wait(2500)
await ev(`[...document.querySelectorAll('button,a,li')].find(x => /^Streaming$/i.test((x.textContent||'').trim()))?.click()`)
await wait(2000)
console.log('  inputs on the streaming tab:')
console.log(await ev(`[...document.querySelectorAll('input')].slice(0,14)
  .map((i,n) => '    ' + n + '  ph="' + (i.placeholder||'') + '"  val="' + (i.value||'').slice(0,28) + '"  type=' + i.type).join('\\n')`))
ws.close()
