// 봇 대전 스모크 — 7914 프론트 `bot` 방에서 **보드 전환·프롬프트 응답·턴 진행**을 확인한다.
//   node tools/ui-bot-test.mjs [url] [room] [seconds]
// 봇이 먼저 움직이므로, 내 프롬프트가 뜨면 가장 안전한 선택(체인 없음 → 턴 종료)을 눌러
// "내 응답이 서버로 가고 다음 메시지가 오는지"를 관찰한다.
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const url = process.argv[2] ?? 'https://sw20103.synology.me:8451/#online';
const room = process.argv[3] ?? 'bot';
const totalSec = Number(process.argv[4] ?? 60);
const port = 9335;
const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const proc = spawn(chrome, [
  '--headless=new',
  `--remote-debugging-port=${port}`,
  '--user-data-dir=D:\\rea-out\\_tmp\\cdp-profile-bot',
  '--no-first-run',
  'about:blank',
], { stdio: 'ignore' });

const waitJson = async (p) => {
  for (let i = 0; i < 60; i++) {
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
  });
  const send = (method, params = {}) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params })); });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url });
  await delay(4000);

  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) return { error: r.result.exceptionDetails.text };
    return r.result?.result?.value;
  };

  // 덱 주입 (실제 카드 40장 — 블랙 매지션)
  await evalJs(`(() => {
    const text = '#main\\n' + Array(40).fill(46986414).join('\\n') + '\\n#extra\\n!side\\n';
    const dt = new DataTransfer();
    dt.items.add(new File([text], 'bot.ydk', { type: 'text/plain' }));
    const input = document.querySelector('#ol-ydk');
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return 'ok';
  })()`);
  await delay(700);

  await evalJs(`(() => { const el = document.querySelector('#ol-rname'); el.value = ${JSON.stringify(room)}; el.dispatchEvent(new Event('input', { bubbles: true })); return el.value; })()`);
  await evalJs("document.querySelector('#ol-connect').click()");
  await delay(1500);
  await evalJs("document.querySelector('#ol-ready')?.click()");
  await delay(1200);
  await evalJs("document.querySelector('#ol-start')?.click()");

  const clickIf = async (label) => {
    const expr =
      "(() => { const b=[...document.querySelectorAll('#d-prompt button')].find(x=>x.textContent.includes('" +
      label +
      "')); if(!b) return false; b.click(); return true; })()";
    return evalJs(expr);
  };

  const snap = async () => {
    const s = await evalJs(`JSON.stringify({
      panel: document.querySelector('#ol-status')?.textContent,
      slots: document.querySelector('#ol-slots')?.textContent,
      duelHidden: document.querySelector('#tab-duel')?.classList.contains('hidden'),
      turn: (document.querySelector('#d-status')?.innerText||'').split('\\n').slice(-8).join(' | '),
      prompt: (document.querySelector('#d-prompt')?.innerText||'').replace(/\\n/g,' / ').slice(0,200),
      lastLog: (document.querySelector('#d-log')?.innerText||'').split('\\n').slice(-3).join(' / ')
    })`);
    return s;
  };

  const started = Date.now();
  let last = '';
  let answered = 0;
  let phase = 'wait';
  while ((Date.now() - started) / 1000 < totalSec) {
    // 가위바위보 / 선공
    if (await clickIf('바위')) { phase = 'rps'; continue; }
    if (await clickIf('선공')) { phase = 'tp'; continue; }
    // 내 프롬프트: 안전한 선택부터
    if (await clickIf('체인 없음')) { answered++; phase = 'chain-pass'; continue; }
    if (await clickIf('확인')) { answered++; phase = 'ack'; continue; }
    if (await clickIf('턴 종료')) { answered++; phase = 'end-turn'; continue; }
    const s = await snap();
    if (s && s !== last) {
      last = s;
      console.log(`[${Math.round((Date.now() - started) / 1000)}s] ${s}`);
    }
    await delay(600);
  }
  console.log('ANSWERED', answered, 'ERRORS', JSON.stringify(errors));
  await send('Page.navigate', { url: 'about:blank' });
  await delay(400);
  ws.close();
} finally {
  proc.kill();
}
