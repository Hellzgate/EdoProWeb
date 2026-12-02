// 2인 E2E — 우리 클라이언트 **두 개**로 같은 방에 들어가 실제 턴을 주고받는다.
//   7914 프론트(방 문자열 = 비밀번호 칸) · 실제 .ydk(사용자 덱) · 실제 보드/프롬프트
//   node tools/ui-two-client.mjs [url] [seconds] [deckPath]
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { readFileSync, writeFileSync } from 'node:fs';

const url = process.argv[2] ?? 'https://sw20103.synology.me:8451/#online';
const totalSec = Number(process.argv[3] ?? 90);
const deckPath = process.argv[4] ?? 'D:\\edopro\\deck\\Time Wizard 1125.ydk';
const deckText = readFileSync(deckPath, 'utf8');
const room = 'w' + Math.floor(Math.random() * 9000 + 1000);
const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

class Page {
  constructor(port, profile) {
    this.port = port;
    this.profile = profile;
    this.id = 0;
    this.pending = new Map();
    this.errors = [];
  }
  async start() {
    this.proc = spawn(chrome, [
      '--headless=new',
      `--remote-debugging-port=${this.port}`,
      `--user-data-dir=D:\\rea-out\\_tmp\\${this.profile}`,
      '--no-first-run',
      'about:blank',
    ], { stdio: 'ignore' });
    let list;
    for (let i = 0; i < 80; i++) {
      try { list = await (await fetch(`http://127.0.0.1:${this.port}/json/list`)).json(); break; } catch { await delay(200); }
    }
    if (!list) throw new Error('cdp not ready ' + this.port);
    const target = list.find((t) => t.type === 'page');
    this.ws = new WebSocket(target.webSocketDebuggerUrl);
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) { this.pending.get(m.id)(m); this.pending.delete(m.id); return; }
      if (m.method === 'Runtime.exceptionThrown') this.errors.push(m.params.exceptionDetails.text);
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') this.errors.push(m.params.entry.text);
    });
    await new Promise((r) => this.ws.addEventListener('open', r));
    await this.send('Runtime.enable');
    await this.send('Page.enable');
    await this.send('Log.enable');
    await this.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  }
  send(method, params = {}) {
    return new Promise((res) => { const id = ++this.id; this.pending.set(id, res); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) return { error: r.result.exceptionDetails.text };
    return r.result?.result?.value;
  }
  async click(selector) { return this.eval(`(() => { const e=document.querySelector(${JSON.stringify(selector)}); if(!e) return false; e.click(); return true; })()`); }
  async clickText(label) {
    return this.eval(
      "(() => { const b=[...document.querySelectorAll('#d-prompt button')].find(x=>x.textContent.includes(" +
        JSON.stringify(label) +
        ')); if(!b) return false; b.click(); return true; })()',
    );
  }
  async snap() {
    return this.eval(`JSON.stringify({
      panel: document.querySelector('#ol-status')?.textContent,
      slots: document.querySelector('#ol-slots')?.textContent,
      room: document.querySelector('#ol-roominfo')?.textContent,
      onBoard: !document.querySelector('#tab-duel')?.classList.contains('hidden'),
      status: (document.querySelector('#d-status')?.innerText||'').replace(/\\n/g,' | ').slice(0,300),
      prompt: (document.querySelector('#d-prompt')?.innerText||'').replace(/\\n/g,' / ').slice(0,180),
      need: (window.__need||[]).slice(-6).join(' '),
      pkts: (window.__pkts||[]).slice(-10).join(' '),
      log: (document.querySelector('#d-log')?.innerText||'').split('\\n').slice(-4).join(' / ').slice(0,300)
    })`);
  }
  close() { try { this.ws?.close(); } catch { /* */ } try { this.proc?.kill(); } catch { /* */ } }
}

const A = new Page(9341, 'cdp-2p-a');
const B = new Page(9342, 'cdp-2p-b');
try {
  await A.start();
  await B.start();
  for (const [p, name] of [[A, 'A'], [B, 'B']]) {
    await p.send('Page.navigate', { url });
    await delay(4500);
    await p.eval(`(() => {
      const dt = new DataTransfer();
      dt.items.add(new File([${JSON.stringify(deckText)}], 'deck.ydk', { type: 'text/plain' }));
      const input = document.querySelector('#ol-ydk');
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      const n = document.querySelector('#ol-name'); n.value = ${JSON.stringify('T' + name)}; n.dispatchEvent(new Event('input',{bubbles:true}));
      const r = document.querySelector('#ol-rname'); r.value = ${JSON.stringify(room)}; r.dispatchEvent(new Event('input',{bubbles:true}));
      return 'ok';
    })()`);
  }
  await delay(900);
  await A.click('#ol-connect');
  await delay(1500);
  await B.click('#ol-connect');
  await delay(2500);
  await A.click('#ol-ready');
  await delay(700);
  await B.click('#ol-ready');
  await delay(1200);
  await A.click('#ol-start');
  await delay(1200);
  await B.click('#ol-start');

  const started = Date.now();
  const answers = [0, 0];
  let last = ['', ''];
  const pages = [A, B];
  while ((Date.now() - started) / 1000 < totalSec) {
    for (let i = 0; i < 2; i++) {
      const p = pages[i];
      if (await p.clickText(i === 0 ? '가위' : '바위')) continue;
      if (await p.clickText('선공')) continue;
      if (await p.clickText('체인 없음')) { answers[i]++; continue; }
      if (await p.clickText('확인')) { answers[i]++; continue; }
      if (await p.clickText('소환 완료')) { answers[i]++; continue; }
      if (await p.clickText('선택 완료')) { answers[i]++; continue; }
      if (await p.clickText('확정')) { answers[i]++; continue; }
      if (await p.clickText('턴 종료')) { answers[i]++; continue; }
    }
    for (let i = 0; i < 2; i++) {
      const s = await pages[i].snap();
      if (s && s !== last[i]) {
        last[i] = s;
        console.log(`[${Math.round((Date.now() - started) / 1000)}s] ${i === 0 ? 'A' : 'B'} ${s}`);
      }
    }
    await delay(500);
  }
  console.log('ANSWERS', JSON.stringify(answers));
  console.log('ERRORS A', JSON.stringify(A.errors), 'B', JSON.stringify(B.errors));
  for (const [p, tag] of [[A, '2p-a'], [B, '2p-b']]) {
    const r = await p.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`D:\\rea-out\\edopro-web\\shots\\${tag}.png`, Buffer.from(r.result.data, 'base64'));
    console.log('shot', tag);
  }
  await A.send('Page.navigate', { url: 'about:blank' });
  await B.send('Page.navigate', { url: 'about:blank' });
  await delay(300);
} finally {
  A.close();
  B.close();
}


