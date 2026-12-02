// 탭 검증 — 리플레이(.yrpX) · 덱 편집(.ydk) · 데이터(카드/Lua) 를 실제 브라우저에서 확인.
//   node tools/ui-tabs-test.mjs [url]
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const url = process.argv[2] ?? 'https://sw20103.synology.me:8451/';
const replay = readFileSync('D:\\edopro\\replay\\_LastReplay.yrpX');
const deck = readFileSync('D:\\edopro\\deck\\Time Wizard 1125.ydk', 'utf8');
const port = 9371;
const outDir = 'D:\\rea-out\\edopro-web\\shots';
const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const proc = spawn(chrome, [
  '--headless=new', '--hide-scrollbars', '--window-size=1500,1000',
  `--remote-debugging-port=${port}`, '--user-data-dir=D:\\rea-out\\_tmp\\cdp-tabs', '--no-first-run', 'about:blank',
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
    if (m.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(m.params.exceptionDetails).slice(0, 400));
  });
  const send = (method, params = {}) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params })); });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await delay(4500);
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    return r.result?.exceptionDetails ? { error: r.result.exceptionDetails.text } : r.result?.result?.value;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    mkdirSync(outDir, { recursive: true });
    writeFileSync(`${outDir}\\${name}.png`, Buffer.from(r.result.data, 'base64'));
    console.log('shot', name);
  };
  const clickTab = (tab) => ev(`document.querySelector('nav .tab[data-tab="${tab}"]').click()`);

  // ---- 리플레이 ----
  await clickTab('replay');
  await delay(500);
  await ev(`(() => {
    const raw = Uint8Array.from(atob(${JSON.stringify(replay.toString('base64'))}), c => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([raw], '_LastReplay.yrpX', { type: 'application/octet-stream' }));
    const input = document.querySelector('#file');
    input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }));
    return 'ok';
  })()`);
  await delay(5000);
  // 마지막 상태로 이동해 보드를 확인
  await ev("(() => { const s=document.querySelector('#seek'); s.value=s.max; s.dispatchEvent(new Event('input',{bubbles:true})); })()");
  await delay(900);
  console.log('REPLAY', await ev(`JSON.stringify({
    file: document.querySelector('#s-file')?.textContent,
    names: document.querySelector('#s-names')?.textContent,
    count: document.querySelector('#s-count')?.textContent,
    lp: document.querySelector('#s-lp')?.textContent,
    hint: document.querySelector('#hint')?.textContent
  })`));
  await shot('tab-replay');

  // ---- 덱 ----
  await clickTab('deck');
  await delay(3000);
  await ev(`(() => {
    const dt = new DataTransfer();
    dt.items.add(new File([${JSON.stringify(deck)}], 'Time Wizard 1125.ydk', { type: 'text/plain' }));
    const input = document.querySelector('#dk-import');
    input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }));
    return 'ok';
  })()`);
  await delay(1500);
  console.log('DECK', await ev(`JSON.stringify({
    main: document.querySelector('#c-main')?.textContent,
    extra: document.querySelector('#c-extra')?.textContent,
    side: document.querySelector('#c-side')?.textContent,
    valid: document.querySelector('#dk-valid')?.textContent,
    count: document.querySelector('#dk-count')?.textContent,
    desc: document.querySelector('#dk-desc')?.textContent?.slice(0,80)
  })`));
  await shot('tab-deck');

  // ---- 데이터 ----
  await clickTab('data');
  await delay(3000);
  await ev(`(() => { const q=document.querySelector('#db-q'); q.value='하루 우라라'; q.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await delay(1200);
  await ev(`document.querySelector('#db-vp .deck-row')?.click()`);
  await delay(800);
  await ev(`document.querySelector('#db-script-load')?.click()`);
  await delay(1500);
  console.log('API', await ev(`fetch('/api/data/status').then(r=>r.text()).then(t=>t.slice(0,240)).catch(e=>'ERR '+e)`));
  console.log('ROWS', await ev(`document.querySelectorAll('#db-vp .deck-row').length`));
  console.log('DATA', await ev(`JSON.stringify({
    count: document.querySelector('#db-count')?.textContent,
    name: document.querySelector('#db-name')?.textContent,
    stat: document.querySelector('#db-stat')?.textContent,
    scriptName: document.querySelector('#db-script-name')?.textContent,
    scriptLen: (document.querySelector('#db-script')?.textContent||'').length,
    scriptHead: (document.querySelector('#db-script')?.textContent||'').slice(0,60)
  })`));
  await shot('tab-data');

  console.log('ERRORS', JSON.stringify(errors.slice(0, 5)));
  await send('Page.navigate', { url: 'about:blank' });
  await delay(300);
  ws.close();
} finally {
  proc.kill();
}

