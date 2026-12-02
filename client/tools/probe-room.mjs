// 방 문자열 옵션이 서버 HostInfo 에 반영되는지 확인한다(7914 프론트).
//   node tools/probe-room.mjs [ws-url] ["방이름#l=4000,t=300"]
import { OnlineTransport } from '../src/proto/transport.ts';
import { CTOS, STOC } from '../src/proto/opcodes.ts';
import { playerInfo, joinGame } from '../src/proto/clientPackets.ts';
import { parseJoinGame } from '../src/proto/serverPackets.ts';

const url = process.argv[2] ?? 'ws://192.168.0.53:7560/duel-ws/api/servers/nas2/connect';
const room = process.argv[3] ?? 'lobby#l=4000,t=300';
const t = new OnlineTransport(url, { maxQueue: 8 });
t.onState((s) => {
  if (s !== 'open') return;
  t.send(CTOS.PLAYER_INFO, playerInfo('ROOMCHK'));
  t.send(CTOS.JOIN_GAME, joinGame({ version: 0x1362, gameId: 0, password: room }));
  console.log('join', room);
});
t.onPacket((p) => {
  if (p.proto === STOC.JOIN_GAME) {
    const { host } = parseJoinGame(p.data);
    console.log(JSON.stringify({
      name: room,
      lp: host.startLp,
      time: host.timeLimit,
      bestOf: host.bestOf,
      rule: host.duelRule,
      lflist: host.lflist,
      mode: host.mode,
      sizes: host.deckSizes,
    }));
    t.close();
    setTimeout(() => process.exit(0), 100);
  }
});
t.connect();
setTimeout(() => { t.close(); process.exit(1); }, 8000);
