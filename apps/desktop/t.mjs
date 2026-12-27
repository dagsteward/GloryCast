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

await ev(`location.hash = '#/production'`); await wait(4000)

// Count every chunk the renderer tries to hand over, before anything else.
console.log('  instrument:', await ev(`(() => {
  if (window.__chunkCount !== undefined) return 'already';
  window.__chunkCount = 0; window.__chunkBytes = 0; window.__chunkErr = [];
  const enc = window.glorycast.encoder;
  const real = enc.chunk?.bind(enc);
  if (!real) return 'encoder.chunk MISSING on this build';
  enc.chunk = (feed, data) => { try { window.__chunkCount++; window.__chunkBytes += data.byteLength; return real(feed, data); }
                                catch (e) { window.__chunkErr.push(e.message); throw e; } };
  return 'wrapped encoder.chunk';
})()`))

console.log('  PRIMARY_OUTPUT / outputs:', await ev(`(async () => {
  const m = await import('/node_modules/.vite/deps/@glorycast_media-engine.js').catch(() => null);
  return m ? ('PRIMARY_OUTPUT=' + m.PRIMARY_OUTPUT) : 'could not import media-engine';
})()`))

console.log('  program tile text       :', await ev(`(() => {
  const t = document.body.innerText;
  return /No Program/.test(t) ? 'NO PROGRAM' : 'something is in programme';
})()`))
ws.close()
