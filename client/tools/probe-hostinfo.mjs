// HostInfo 오프셋 실측 — 서로 다른 값을 넣고 **서버 방 목록 JSON**이 어떻게 읽는지 본다.
//   node tools/probe-hostinfo.mjs <ws-url> <api-rooms-url>
import { OnlineTransport } from '../src/proto/transport.ts';
import { CTOS } from '../src/proto/opcodes.ts';
import { playerInfo, createGame } from '../src/proto/clientPackets.ts';
import { defaultHostInfo } from '../src/proto/hostInfo.ts';

const ws = process.argv[2] ?? 'ws://192.168.0.53:7560/duel-ws/api/servers/nas/connect';
const api = process.argv[3] ?? 'http://192.168.0.4:7922/api/getrooms';
const tag = 'PROBE' + Math.floor(Math.random() * 900 + 100);

const host = defaultHostInfo({
  mode: 1, // 매치
  bestOf: 3,
  timeLimit: 111,
  startLp: 4321,
  startHand: 4,
  drawCount: 2,
  rule: 2,
  noCheckDeckContent: true,
  noShuffleDeck: true,
  sizes: { main: { min: 41, max: 59 }, extra: { min: 2, max: 13 }, side: { min: 3, max: 12 } },
});

const t = new OnlineTransport(ws, { maxQueue: 8 });
t.onState((s) => {
  if (s === 'open') {
    t.send(CTOS.PLAYER_INFO, playerInfo(tag));
    t.send(CTOS.CREATE_GAME, createGame({ host, name: tag, password: '', notes: 'probe' }));
  }
});
t.onPacket(() => {});
t.connect();

await new Promise((r) => setTimeout(r, 1200));
const res = await fetch(api);
const j = await res.json();
const room = (j.rooms || []).find((r) => (r.users || []).some((u) => u.name === tag));
console.log(JSON.stringify(room ?? { error: 'not found', rooms: j.rooms }, null, 1));
t.close();
