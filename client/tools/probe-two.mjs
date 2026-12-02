// 2인 원시 프로브 — 같은 방에 두 클라이언트를 붙여 RPS/선공/게임 메시지 흐름을 그대로 본다.
//   node tools/probe-two.mjs [ws-url] [room] [seconds]
import { OnlineTransport } from '../src/proto/transport.ts';
import { CTOS, STOC } from '../src/proto/opcodes.ts';
import { playerInfo, joinGame, updateDeck } from '../src/proto/clientPackets.ts';
import { splitGameMessages, parseTypeChange, stocName } from '../src/proto/serverPackets.ts';
import { decodePrompt, autoChoice } from '../src/duel/prompts.ts';
import { readFileSync } from 'node:fs';

const url = process.argv[2] ?? 'ws://192.168.0.53:7560/duel-ws/api/servers/nas2/connect';
const room = process.argv[3] ?? 'probe' + Math.floor(Math.random() * 900 + 100);
const secs = Number(process.argv[4] ?? 30);
const deck = (() => {
  const txt = readFileSync('D:/edopro/deck/Time Wizard 1125.ydk', 'utf8');
  const main = [], extra = [], side = [];
  let cur = main;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) {
      if (line.startsWith('#extra')) cur = extra;
      else if (line.startsWith('!side')) cur = side;
      else if (line.startsWith('#main')) cur = main;
      continue;
    }
    if (/^\d+$/.test(line)) cur.push(Number(line));
  }
  return { main, extra, side };
})();
const NEED = new Set([10, 11, 12, 13, 14, 15, 16, 18, 19, 20, 21, 22, 23, 24, 25, 26, 30, 31, 42, 140, 141, 142, 143]);
const t0 = Date.now();

function client(tag, rps, wantFirst) {
  const t = new OnlineTransport(url, { maxQueue: 64 });
  const log = (m) => console.log(`[${String(Date.now() - t0).padStart(6)}ms] ${tag} ${m}`);
  let self = 7;
  let applied = 0;
  let answered = 0;
  let started = false;
  t.onState((s) => {
    log('state=' + s);
    if (s !== 'open') return;
    t.send(CTOS.PLAYER_INFO, playerInfo('P' + tag));
    t.send(CTOS.JOIN_GAME, joinGame({ version: 0x1362, gameId: 0, password: room }));
  });
  t.onPacket((p) => {
    if (p.proto === STOC.JOIN_GAME) {
      log('JOIN_GAME');
      setTimeout(() => {
        t.send(CTOS.UPDATE_DECK, updateDeck(deck.main, deck.extra, deck.side));
        t.send(CTOS.HS_READY);
        log(`덱 ${deck.main.length}/${deck.extra.length}/${deck.side.length} + READY`);
        if (tag === 'A') setTimeout(() => { t.send(CTOS.HS_START); log('HS_START'); }, 6000);
      }, 400);
      return;
    }
    if (p.proto === STOC.TYPE_CHANGE) {
      self = parseTypeChange(p.data).pos;
      log(`TYPE_CHANGE pos=${self} host=${parseTypeChange(p.data).isHost}`);
      return;
    }
    if (p.proto === STOC.SELECT_HAND) {
      log('SELECT_HAND → ' + rps);
      t.send(CTOS.HAND_RESULT, new Uint8Array([rps]));
      return;
    }
    if (p.proto === STOC.SELECT_TP) {
      log(`SELECT_TP → ${wantFirst ? '선공' : '후공'}`);
      t.send(CTOS.TP_RESULT, new Uint8Array([wantFirst ? 1 : 0]));
      return;
    }
    if (p.proto === STOC.GAME_MSG) {
      if (!started) { started = true; log('GAME_MSG 시작'); }
      for (const m of splitGameMessages(p.data)) {
        applied++;
        if (m.message === 1) { log(`MSG_RETRY (#${applied})`); continue; }
        if (m.message === 40) { log(`NEW_TURN player=${m.data[0]}`); continue; }
        if (m.message === 41) { log(`NEW_PHASE ${m.data[0] | (m.data[1] << 8)}`); continue; }
        if (!NEED.has(m.message)) continue;
        const pr = decodePrompt(m.message, m.data);
        if (!pr) continue;
        const mine = pr.player === (self & 1);
        const choice = pr.kind === 'chain' ? (pr.forced ? new Uint8Array([0, 0, 0, 0]) : new Uint8Array([255, 255, 255, 255])) : pr.kind === 'idle' && pr.toEp ? new Uint8Array([7, 0, 0, 0]) : autoChoice(pr);
        const extra = pr.kind === 'chain' ? ` forced=${pr.forced} chains=${pr.chains.length}` : '';
        log(`NEED ${pr.kind}${extra} player=${pr.player} self=${self} mine=${mine} (#${applied})`);
        if (!mine) continue;
        t.send(CTOS.RESPONSE, choice);
        answered++;
      }
      return;
    }
    if (p.proto !== STOC.CHAT_2 && p.proto !== STOC.CHAT) log(`STOC ${stocName(p.proto)} ${p.data.length}B`);
  });
  t.connect();
  return t;
}

const a = client('A', 1, true);
const b = setTimeout(() => client('B', 2, true), 3000);
setTimeout(() => {
  console.log('--- done', room);
  a.close();
  if (typeof b !== 'number') b.close();
  process.exit(0);
}, secs * 1000);



