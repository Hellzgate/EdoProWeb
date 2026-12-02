// 스크린샷 — 온라인 보드가 실제로 어떻게 보이는지 PNG 로 남긴다(에이전트가 직접 확인).
//   node tools/ui-shot.mjs [url] [room] [waitSec] [out.png]
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const url = process.argv[2] ?? 'https://sw20103.synology.me:8451/#online';
const room = process.argv[3] ?? 'bot';
const waitSec = Number(process.argv[4] ?? 18);
const out = process.argv[5] ?? 'D:\\rea-out\\edopro-web\\shots\\bot-board.png';
const deck = readFileSync('D:\\edopro\\deck\\Time Wizard 1125.ydk', 'utf8');
const port = 9351;
const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const proc = spawn(chrome, [
  '--headless=new',
  '--hide-scrollbars',
  '--window-size=1500,1000',
  `--remote-debugging-port=${port}`,
  '--user-data-dir=D:\\rea-out\\_tmp\\cdp-shot',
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
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params })); });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await delay(4500);
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    return r.result?.result?.value;
  };
  await evalJs(`(() => {
    const dt = new DataTransfer();
    dt.items.add(new File([${JSON.stringify(deck)}], 'deck.ydk', { type: 'text/plain' }));
    const input = document.querySelector('#ol-ydk');
    input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }));
    const r = document.querySelector('#ol-rname'); r.value = ${JSON.stringify(room)}; r.dispatchEvent(new Event('input',{bubbles:true}));
    return 'ok';
  })()`);
  await delay(900);
  await evalJs("document.querySelector('#ol-connect').click()");
  await delay(1600);
  await evalJs("document.querySelector('#ol-ready')?.click()");
  await delay(1200);
  await evalJs("document.querySelector('#ol-start')?.click()");
  // RPS/TP 처리 + 잠시 대기(상대 턴 관전)
  const until = Date.now() + waitSec * 1000;
  while (Date.now() < until) {
    await evalJs("(() => { const b=[...document.querySelectorAll('#d-prompt button')].find(x=>/바위|선공/.test(x.textContent)); if(b) b.click(); })()");
    await evalJs("(() => { const b=[...document.querySelectorAll('#d-prompt button')].find(x=>/체인 없음/.test(x.textContent)); if(b) b.click(); })()");
    await delay(700);
  }
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  mkdirSync(out.replace(/[\\/][^\\/]+$/, ''), { recursive: true });
  writeFileSync(out, Buffer.from(r.result.data, 'base64'));
  console.log('saved', out);
  await send('Page.navigate', { url: 'about:blank' });
  await delay(300);
  ws.close();
} finally {
  proc.kill();
}
