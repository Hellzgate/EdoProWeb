// 봇 방 프로토콜 추적 — JOIN(bot) → 덱 → 준비 → 시작 후 **서버가 보내는 모든 패킷**을 기록.
//   node tools/probe-bot.mjs [ws-url] [room]
import { OnlineTransport } from '../src/proto/transport.ts';
import { CTOS, STOC } from '../src/proto/opcodes.ts';
import { playerInfo, joinGame, updateDeck } from '../src/proto/clientPackets.ts';
import { stocName, splitGameMessages } from '../src/proto/serverPackets.ts';

const url = process.argv[2] ?? 'ws://192.168.0.53:7560/duel-ws/api/servers/nas2/connect';
const room = process.argv[3] ?? 'bot';
const name = 'P' + Math.floor(Math.random() * 900 + 100);

const main = Array(40).fill(46986414);
const t0 = Date.now();
const t = new OnlineTransport(url, { maxQueue: 16 });
const log = (m) => console.log(`[${Date.now() - t0}ms] ${m}`);

t.onState((s) => {
  log('state=' + s);
  if (s !== 'open') return;
  t.send(CTOS.PLAYER_INFO, playerInfo(name));
  t.send(CTOS.JOIN_GAME, joinGame({ version: 0x1362, gameId: 0, password: room }));
  log(`-> PLAYER_INFO + JOIN_GAME(pass=${room})`);
});

t.onPacket((p) => {
  let extra = '';
  if (p.proto === STOC.GAME_MSG) {
    const msgs = splitGameMessages(p.data);
    extra = ' msgs=' + msgs.map((m) => m.message).join(',');
  }
  log(`<- ${stocName(p.proto)} (${p.proto}) ${p.data.length}B${extra}`);
  if (p.proto === STOC.JOIN_GAME) {
    setTimeout(() => {
      t.send(CTOS.UPDATE_DECK, updateDeck(main, [], []));
      t.send(CTOS.HS_READY);
      log('-> UPDATE_DECK + HS_READY');
      setTimeout(() => { t.send(CTOS.HS_START); log('-> HS_START'); }, 800);
    }, 500);
  }
  if (p.proto === STOC.SELECT_HAND) t.send(CTOS.HAND_RESULT, new Uint8Array([1]));
  if (p.proto === STOC.SELECT_TP) t.send(CTOS.TP_RESULT, new Uint8Array([1]));
});

t.connect();
setTimeout(() => { t.close(); process.exit(0); }, 12000);
