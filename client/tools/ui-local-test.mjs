// 로컬 듀얼(WASM) 스모크 — 실제 .ydk 로 시작해 턴이 진행되는지 확인한다.
//   node tools/ui-local-test.mjs [url] [seconds] [deckPath]
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { readFileSync } from 'node:fs';

const url = process.argv[2] ?? 'https://sw20103.synology.me:8451/#duel';
const secs = Number(process.argv[3] ?? 40);
const deck = readFileSync(process.argv[4] ?? 'D:\\edopro\\deck\\Time Wizard 1125.ydk', 'utf8');
const port = 9361;
const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const proc = spawn(chrome, [
  '--headless=new',
  '--window-size=1400,1000',
  `--remote-debugging-port=${port}`,
  '--user-data-dir=D:\\rea-out\\_tmp\\cdp-local',
  '--no-first-run',
  'about:blank',
], { stdio: 'ignore' });

const waitJson = async (p) => {
  for (let i = 0; i < 80; i++) {
    try { return await (await fetch(`http://127.0.0.1:${port}${p}`)).json(); } catch { await delay(200); }
  }
  throw new Error('cdp not ready');
};

try {
  const list = await waitJson('/json/list');
  const target = list.find((t) => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text);
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(m.params.entry.text);
  });
  const send = (method, params = {}) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params })); });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Log.enable');
  await send('Page.navigate', { url });
  await delay(4500);
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) return { error: r.result.exceptionDetails.text };
    return r.result?.result?.value;
  };
  // 자동 체크(양쪽 다 진행)
  await evalJs("(() => { const c=document.querySelector('#d-auto'); c.checked=true; c.dispatchEvent(new Event('change',{bubbles:true})); })()");
  await evalJs(`(() => {
    const dt = new DataTransfer();
    dt.items.add(new File([${JSON.stringify(deck)}], 'deck.ydk', { type: 'text/plain' }));
    const input = document.querySelector('#d-ydk');
    input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }));
    return 'ok';
  })()`);

  const snap = async () => {
    return evalJs(`JSON.stringify({
      hint: document.querySelector('#d-hint')?.textContent,
      status: (document.querySelector('#d-status')?.innerText||'').replace(/\\n/g,' | ').slice(0,320),
      prompt: (document.querySelector('#d-prompt')?.innerText||'').replace(/\\n/g,' / ').slice(0,160),
      log: (document.querySelector('#d-log')?.innerText||'').split('\\n').slice(-6).join(' / ').slice(0,400)
    })`);
  };

  const started = Date.now();
  let last = '';
  while ((Date.now() - started) / 1000 < secs) {
    const s = await snap();
    if (s && s !== last) {
      last = s;
      console.log(`[${Math.round((Date.now() - started) / 1000)}s] ${s}`);
    }
    await delay(1000);
  }
  console.log('ERRORS', JSON.stringify(errors.slice(0, 5)));
  await send('Page.navigate', { url: 'about:blank' });
  await delay(300);
  ws.close();
} finally {
  proc.kill();
}
