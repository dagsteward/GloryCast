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
console.log('  colour-ish buttons:', await ev(`[...document.querySelectorAll('button,[role=menuitem],li,div[tabindex]')]
  .map(b => (b.textContent||'').trim())
  .filter(t => t && t.length < 30 && /colour|color|solid|camera|screen|media|image|test|bars/i.test(t))
  .slice(0, 14).join(' | ') || 'none matched'`))
console.log('  last 14 clickables:', await ev(`[...document.querySelectorAll('button')]
  .slice(-14).map(b => (b.textContent||'').trim().slice(0,22)).join(' | ')`))
ws.close()
