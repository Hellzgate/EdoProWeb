// 봇 방의 **프롬프트 흐름**을 원시 소켓으로 관찰한다(누가 무슨 선택을 받는지).
//   node tools/probe-need.mjs [ws-url] [room] [seconds]
import { OnlineTransport } from '../src/proto/transport.ts';
import { CTOS, STOC } from '../src/proto/opcodes.ts';
import { playerInfo, joinGame, updateDeck } from '../src/proto/clientPackets.ts';
import { splitGameMessages, parseTypeChange } from '../src/proto/serverPackets.ts';
import { decodePrompt, autoChoice } from '../src/duel/prompts.ts';

const url = process.argv[2] ?? 'ws://192.168.0.53:7560/duel-ws/api/servers/nas2/connect';
const room = process.argv[3] ?? 'bot';
const secs = Number(process.argv[4] ?? 20);
const name = 'P' + Math.floor(Math.random() * 900 + 100);
const main = Array(40).fill(46986414);
const NEED = new Set([10, 11, 12, 13, 14, 15, 16, 18, 19, 20, 21, 22, 23, 24, 25, 26, 30, 31, 42, 140, 141, 142, 143]);

const t0 = Date.now();
const t = new OnlineTransport(url, { maxQueue: 64 });
const log = (m) => console.log(`[${String(Date.now() - t0).padStart(5)}ms] ${m}`);
let self = 7;
let responded = 0;

t.onState((s) => {
  if (s !== 'open') return;
  t.send(CTOS.PLAYER_INFO, playerInfo(name));
  t.send(CTOS.JOIN_GAME, joinGame({ version: 0x1362, gameId: 0, password: room }));
});

t.onPacket((p) => {
  if (p.proto === STOC.TYPE_CHANGE) {
    self = parseTypeChange(p.data).pos;
    log(`TYPE_CHANGE pos=${self}`);
  }
  if (p.proto !== STOC.GAME_MSG) {
    if (p.proto === STOC.SELECT_HAND || p.proto === STOC.SELECT_TP) log(`STOC ${p.proto}`);
    return;
  }
  for (const m of splitGameMessages(p.data)) {
    if (!NEED.has(m.message)) {
      if (m.message === 40) log(`NEW_TURN player=${m.data[0]}`);
      if (m.message === 41) log(`NEW_PHASE ${m.data[0] | (m.data[1] << 8)}`);
      continue;
    }
    const pr = decodePrompt(m.message, m.data);
    log(`NEED ${pr?.kind} msg=${m.message} player=${pr?.player} self=${self} mine=${pr && pr.player === (self & 1)}`);
    if (pr) {
      t.send(CTOS.RESPONSE, autoChoice(pr));
      responded++;
    }
  }
});

t.onPacket((p) => {
  if (p.proto === STOC.JOIN_GAME) {
    setTimeout(() => {
      t.send(CTOS.UPDATE_DECK, updateDeck(main, [], []));
      t.send(CTOS.HS_READY);
      setTimeout(() => t.send(CTOS.HS_START), 900);
    }, 400);
  }
  if (p.proto === STOC.SELECT_HAND) t.send(CTOS.HAND_RESULT, new Uint8Array([1]));
  if (p.proto === STOC.SELECT_TP) t.send(CTOS.TP_RESULT, new Uint8Array([1]));
});

t.connect();
setTimeout(() => {
  log(`done responded=${responded}`);
  t.close();
  process.exit(0);
}, secs * 1000);

