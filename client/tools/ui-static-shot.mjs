// 정적 스크린샷 — 페이지/탭을 열고 기다린 뒤 PNG 로 저장한다.
//   node tools/ui-static-shot.mjs [url] [out.png] [waitSec] [width] [height]
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { writeFileSync, mkdirSync } from 'node:fs';

const url = process.argv[2] ?? 'https://sw20103.synology.me:8451/#online';
const out = process.argv[3] ?? 'D:\\rea-out\\edopro-web\\shots\\page.png';
const wait = Number(process.argv[4] ?? 5);
const width = Number(process.argv[5] ?? 1500);
const height = Number(process.argv[6] ?? 1000);
const port = 9381;
const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const proc = spawn(chrome, [
  '--headless=new', '--hide-scrollbars', `--window-size=${width},${height}`,
  `--remote-debugging-port=${port}`, '--user-data-dir=D:\\rea-out\\_tmp\\cdp-static', '--no-first-run', 'about:blank',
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
  const pend = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise((res) => { const mid = ++id; pend.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params })); });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await delay(wait * 1000);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  mkdirSync(out.replace(/[\\/][^\\/]+$/, ''), { recursive: true });
  writeFileSync(out, Buffer.from(r.result.data, 'base64'));
  console.log('saved', out);
  await send('Page.navigate', { url: 'about:blank' });
  await delay(200);
  ws.close();
} finally {
  proc.kill();
}
