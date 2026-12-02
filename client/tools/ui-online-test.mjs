// 온라인 패널 **실제 UI E2E** — 파일 주입 → 접속 → 방 생성까지 CDP 로 확인한다.
//   node tools/ui-online-test.mjs [url]
// 브라우저가 미니PC 프록시(7010) → NAS Multirole(7911)로 실제 접속하며,
// 끝나면 탭을 닫아 방을 정리한다.
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { writeFileSync } from 'node:fs';

const url = process.argv[2] ?? 'http://192.168.0.53:7560/#online';
const port = 9334;
const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const proc = spawn(chrome, [
  '--headless=new',
  `--remote-debugging-port=${port}`,
  '--user-data-dir=D:\\rea-out\\_tmp\\cdp-profile-ui',
  '--no-first-run',
  'about:blank',
], { stdio: 'ignore' });

const waitJson = async (p) => {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}${p}`);
      return await r.json();
    } catch {
      await delay(200);
    }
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
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
      return;
    }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text);
  });
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const mid = ++id;
      pending.set(mid, resolve);
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url });
  await delay(4000);

  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    return r.result?.result?.value;
  };

  // 1) 덱 주입(.ydk) — main 40장
  const injected = await evalJs(`(() => {
    const cards = Array(40).fill(46986414).join('\\n');
    const text = '#main\\n' + cards + '\\n!side\\n';
    const file = new File([text], 'ui-test.ydk', { type: 'text/plain' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const input = document.querySelector('#ol-ydk');
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return 'ok';
  })()`);

  // 7914 프론트: 방 문자열을 고유하게(다른 사용자 방에 들어가지 않게)
  const roomTag = 'T' + (Date.now() % 100000);
  await evalJs(
    "(() => { const el = document.querySelector('#ol-rname'); el.value = '" +
      roomTag +
      "'; el.dispatchEvent(new Event('input', { bubbles: true })); return el.value; })()",
  );

  await delay(800);
  const deckInfo = await evalJs(`document.querySelector('#ol-deckinfo')?.textContent`);

  // 2) 접속
  await evalJs(`document.querySelector('#ol-connect').click()`);
  await delay(2500);

  const state = await evalJs(`JSON.stringify({
    status: document.querySelector('#ol-status')?.textContent,
    room: document.querySelector('#ol-roominfo')?.textContent,
    slots: document.querySelector('#ol-slots')?.textContent,
    room: document.querySelector('#ol-roomstr')?.value,\n    log: document.querySelector('#ol-log')?.textContent?.slice(-300),
    lan: (document.querySelector('#ol-lan')?.textContent || ''),
    lanShown: getComputedStyle(document.querySelector('#ol-lan-row')).display !== 'none'
  })`);

  console.log('DECK', deckInfo);
  console.log('STATE', state);
  console.log('ERRORS', JSON.stringify(errors));
  writeFileSync('D:\\rea-out\\_tmp\\ui-online-result.json', String(state ?? ''));

  // 3) 정리 — 탭 닫으면 WS가 끊겨 방이 폐기된다
  await send('Page.navigate', { url: 'about:blank' });
  await delay(500);
  ws.close();
} finally {
  proc.kill();
}


