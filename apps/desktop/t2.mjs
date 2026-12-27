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

const before = await ev(`document.body.innerText.length`)
await ev(`[...document.querySelectorAll('button')].find(b => /^Add Source$/i.test((b.textContent||'').trim()))?.click()`)
await wait(1500)
console.log('  body grew by     :', (await ev(`document.body.innerText.length`)) - before)
console.log('  dialog roles     :', await ev(`[...document.querySelectorAll('[role=dialog],[aria-modal],dialog')].length`))
console.log('  new text         :', await ev(`(() => {
  const t = document.body.innerText.split('\\n').map(s=>s.trim()).filter(Boolean);
  return t.slice(-28).join(' | ');
})()`))
ws.close()
