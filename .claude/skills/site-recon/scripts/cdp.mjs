// Tiny DevTools client for a headless Edge started with --remote-debugging-port=<port>.
//   node cdp.mjs nav <url>                 navigate, wait 4 s
//   node cdp.mjs eval "<js>"               evaluate (awaits promises), print the value
//   node cdp.mjs type "<css>" "<text>"     focus + insert text like a user (React-safe)
//   node cdp.mjs shot <file.png>           screenshot
//   node cdp.mjs net <url> [ms]            navigate and print every /api/ call + response (truncated)
//   node cdp.mjs call <Method> '<json args>'   POST /api/call like auto-rok.pro's own client
// Port: CDP_PORT (default 9333). Wrap eval code in (()=>{...})() to avoid "already declared".
import fs from 'node:fs';
const [, , cmd, a1, a2] = process.argv;
const port = process.env.CDP_PORT || 9333;
const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = list.find(t => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map(); const reqs = new Map(); const out = [];
const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
ws.onmessage = async e => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Network.requestWillBeSent' && m.params.request.url.includes('/api/'))
    reqs.set(m.params.requestId, { url: m.params.request.url, body: m.params.request.postData });
  if (m.method === 'Network.loadingFinished' && reqs.has(m.params.requestId)) {
    const r = await send('Network.getResponseBody', { requestId: m.params.requestId });
    out.push({ ...reqs.get(m.params.requestId), resp: (r.result?.body || '').slice(0, 800) });
  }
};
await new Promise(r => (ws.onopen = r));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ev = async x => {
  const r = await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) return 'EXCEPTION: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  const v = r.result?.result?.value; return typeof v === 'string' ? v : JSON.stringify(v, null, 1);
};
if (cmd === 'nav') { await send('Page.navigate', { url: a1 }); await sleep(4000); console.log(await ev('location.href')); }
else if (cmd === 'eval') console.log(await ev(a1));
else if (cmd === 'type') { await ev(`document.querySelector(${JSON.stringify(a1)}).focus()`); await send('Input.insertText', { text: a2 }); console.log('typed'); }
else if (cmd === 'shot') { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(a1, Buffer.from(r.result.data, 'base64')); console.log('saved ' + a1); }
else if (cmd === 'net') {
  await send('Network.enable'); await send('Page.navigate', { url: a1 }); await sleep(+(a2 || 7000));
  for (const o of out) console.log('\n>>', o.url, o.body || '', '\n<<', o.resp);
}
else if (cmd === 'call') {
  console.log(await ev(`(async () => {
    const r = await fetch('/api/call', { method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Rok': '1', 'X-Rok-Lang': 'en' },
      body: JSON.stringify({ m: ${JSON.stringify(a1)}, a: ${a2 || '[]'} }) });
    return r.status + ' ' + (await r.text()).slice(0, 3000);
  })()`));
}
else console.log('usage: nav|eval|type|shot|net|call');
process.exit(0);
