// 방 문자열 검증 — 빠른 설정 버튼 → 옵션/문자열/길이.
//   node tools/roomstr-check.mjs [url]
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const url = process.argv[2] ?? 'https://sw20103.synology.me:8451/#online';
const port = 9391;
const proc = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
  '--headless=new', `--remote-debugging-port=${port}`, '--user-data-dir=D:\\rea-out\\_tmp\\cdp-roomstr',
  '--no-first-run', 'about:blank',
], { stdio: 'ignore' });
const waitJson = async (p) => {
  for (let i = 0; i < 80; i++) {
    try { return await (await fetch(`http://127.0.0.1:${port}${p}`)).json(); } catch { await delay(200); }
  }
  throw new Error('cdp');
};
try {
  const list = await waitJson('/json/list');
  const t = list.find((x) => x.type === 'page');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  let id = 0;
  const pend = new Map();
  ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params = {}) => new Promise((res) => { const mid = ++id; pend.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params })); });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Page.enable');
  await send('Page.navigate', { url });
  await delay(4500);
  const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
  for (const opt of ['b=3', 'l=4000', 'tcg']) {
    await ev(`document.querySelector('[data-opt="${opt}"]').click()`);
    await delay(150);
  }
  console.log(await ev(`JSON.stringify({
    opts: document.querySelector('#ol-opts').value,
    room: document.querySelector('#ol-roomstr').value,
    len: document.querySelector('#ol-roomstr-len').textContent
  })`));
  await ev(`(() => { const p=document.querySelector('#ol-pass'); p.value='1'; p.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  console.log(await ev(`JSON.stringify({
    room2: document.querySelector('#ol-roomstr').value,
    len2: document.querySelector('#ol-roomstr-len').textContent
  })`));
  await send('Page.navigate', { url: 'about:blank' });
  await delay(200);
  ws.close();
} finally {
  proc.kill();
}

