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
const click = async (re, label) => {
  const got = await ev(`(() => { const b=[...document.querySelectorAll('button,[role=menuitem],li')]
    .find(x => ${re}.test((x.textContent||'').trim())); if(!b) return 'NOT FOUND'; b.click(); return 'ok'; })()`)
  console.log('  ' + label.padEnd(16) + ':', got); await wait(1800)
}

await ev(`location.reload()`); await wait(7000)
await ev(`location.hash = '#/production'`); await wait(3500)

console.log('  enabled dest    :', await ev(`[...document.querySelectorAll('button')]
  .map(b=>(b.textContent||'').trim()).filter(t=>/Custom RTMP/i.test(t)).join(' ') || '?'`))

// Re-instrument after the reload.
await ev(`(() => { window.__n=0; window.__b=0; window.__e=[];
  const enc=window.glorycast.encoder, real=enc.chunk.bind(enc);
  enc.chunk=(f,d)=>{ try{window.__n++;window.__b+=d.byteLength;return real(f,d);}catch(e){window.__e.push(e.message);} }; })()`)

await click('/^Add Source$/i', 'add source')
await click('/^Test Pattern$/i', 'test pattern')
await click('/^CUT$/', 'cut to program')
await click('/Go Live/i', 'go live')

await wait(16000)
console.log('  chunks sent     :', await ev(`window.__n + ' chunks, ' + (window.__b/1024).toFixed(0) + ' KB'`))
console.log('  chunk errors    :', await ev(`window.__e.length ? window.__e.slice(0,2).join(' | ') : 'none'`))
console.log('  button says     :', await ev(`[...document.querySelectorAll('button')]
  .map(b=>(b.textContent||'').trim()).find(t=>/Connecting|Stop Stream|Go Live/i.test(t)) || '?'`))
ws.close()
