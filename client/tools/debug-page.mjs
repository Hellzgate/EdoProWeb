// 배포 페이지의 **실제 런타임 오류**를 CDP 로 수집한다.
//   node tools/debug-page.mjs <url>
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const url = process.argv[2] ?? 'http://192.168.0.53:7560/#online';
const port = 9333;
const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const proc = spawn(chrome, [
  '--headless=new',
  `--remote-debugging-port=${port}`,
  '--user-data-dir=D:\\rea-out\\_tmp\\cdp-profile',
  '--no-first-run',
  'about:blank',
], { stdio: 'ignore' });

const waitJson = async (p) => {
  for (let i = 0; i < 50; i++) {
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
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      errors.push(`${d.text} ${d.exception?.description ?? ''}`.slice(0, 600));
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push('console.error: ' + msg.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 400));
    }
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
  await delay(6000);
  const st = await send('Runtime.evaluate', {
    expression: `JSON.stringify({
      url: document.querySelector('#ol-url')?.value,
      proxy: document.querySelector('#ol-proxy')?.textContent,
      usage: document.body.textContent.includes('사용법')
    })`,
    returnByValue: true,
  });
  console.log('STATE', st.result?.result?.value);
  console.log('ERRORS', JSON.stringify(errors, null, 2));
  ws.close();
} finally {
  proc.kill();
}
