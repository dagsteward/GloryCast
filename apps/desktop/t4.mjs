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
const clickText = async (re) => ev(`(() => {
  const b = [...document.querySelectorAll('button,[role=menuitem],li')]
    .find(x => ${re}.test((x.textContent||'').trim()));
  if (!b) return 'NOT FOUND'; b.click(); return 'clicked ' + (x=>x)((b.textContent||'').trim().slice(0,24));
})()`)

console.log('  test pattern :', await clickText('/^Test Pattern$/i'))
await wait(2500)
console.log('  sources now  :', await ev(`(() => {
  const t = document.body.innerText;
  return (/No Program/.test(t) ? 'NO PROGRAM' : 'programme has content');
})()`))
console.log('  source tiles :', await ev(`[...document.querySelectorAll('button,div')]
  .map(b => (b.textContent||'').trim())
  .filter(t => /test pattern/i.test(t) && t.length < 40).slice(0,3).join(' | ') || 'none'`))
ws.close()
