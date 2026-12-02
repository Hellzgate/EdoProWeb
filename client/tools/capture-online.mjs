// 멀티롤/EDOPro 서버와 **실제 바이트**로 대화해 프레이밍을 검증한다.
//
//   node tools/capture-online.mjs <ws-url> [이름]
//
// 하는 일:
//   1) 접속 → PLAYER_INFO + CREATE_GAME(빈 방) 전송
//   2) 서버가 보내는 모든 패킷을 길이/옵코드/앞 48바이트 hex 로 기록
//   3) STOC_JOIN_GAME 이 오면 HostInfo(68B/20B) 파싱 결과를 기록
//   4) 5초 뒤 또는 JOIN_GAME 수신 후 1초 뒤에 접속을 닫는다 (방은 자동 폐기)
//
// 결과: captures/<host>-<시각>.json  (원본 바이트는 hex 로 보관)
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { OnlineTransport } from '../src/proto/transport.ts';
import { CTOS, STOC } from '../src/proto/opcodes.ts';
import { playerInfo, createGame } from '../src/proto/clientPackets.ts';
import { defaultHostInfo, parseHostInfo } from '../src/proto/hostInfo.ts';
import { stocName } from '../src/proto/serverPackets.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(HERE, '..', '..', 'captures');

const url = process.argv[2] ?? 'ws://127.0.0.1:7010/api/servers/nas/connect';
const name = process.argv[3] ?? 'CAPTURE';

const t0 = Date.now();
const packets = [];
const host = defaultHostInfo({ mode: 0, bestOf: 1, timeLimit: 240, startLp: 8000 });
let joined = false;

const transport = new OnlineTransport(url, { maxQueue: 16 });
transport.onState((s) => console.log(`[${Date.now() - t0}ms] state=${s}`));
transport.onError((m) => console.log(`[${Date.now() - t0}ms] error=${m}`));
transport.onPacket((p) => {
  const hex = Buffer.from(p.data.subarray(0, 48)).toString('hex');
  packets.push({
    at: Date.now() - t0,
    proto: p.proto,
    name: stocName(p.proto),
    length: p.data.length,
    hex,
    data: Buffer.from(p.data).toString('hex'),
  });
  console.log(`[${Date.now() - t0}ms] <- ${stocName(p.proto)} (${p.proto}) ${p.data.length}B ${hex.slice(0, 32)}`);

  if (p.proto === STOC.JOIN_GAME) {
    joined = true;
    try {
      const h = parseHostInfo(p.data);
      console.log(
        `   HostInfo: size=${p.data.length}B legacy=${h.legacy} lflist=${h.lflist} rule=${h.rule} mode=${h.mode} ` +
          `MR${h.duelRule} LP=${h.startLp} hand=${h.startHand} draw=${h.drawCount} time=${h.timeLimit} ` +
          `teams=${h.team1}v${h.team2} bestOf=${h.bestOf} handshake=0x${(h.handshake >>> 0).toString(16)} ` +
          `main=${h.sizes.main.min}-${h.sizes.main.max} extra=${h.sizes.extra.min}-${h.sizes.extra.max}`,
      );
    } catch (e) {
      console.log('   HostInfo 파싱 실패: ' + e.message);
    }
    setTimeout(finish, 500);
  }
});

function finish() {
  transport.close();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = join(OUT_DIR, `multirole-${stamp}.json`);
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(
    file,
    JSON.stringify(
      {
        url,
        capturedAt: new Date().toISOString(),
        transport: 'ws->tcp proxy',
        joined,
        hostInfo: joined ? parseHostInfo(Buffer.from(packets.find((p) => p.proto === STOC.JOIN_GAME).data, 'hex')) : null,
        packets,
      },
      (k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v),
      2,
    ),
  );
  console.log(`\n저장: ${file} (패킷 ${packets.length}개, JOIN=${joined})`);
  process.exit(0);
}

transport.connect();
// open 후 PLAYER_INFO → CREATE_GAME (원본 클라이언트와 같은 순서)
transport.onState((s) => {
  if (s !== 'open') return;
  transport.send(CTOS.PLAYER_INFO, playerInfo(name));
  transport.send(CTOS.CREATE_GAME, createGame({ host, name: `${name}의 방`, password: '', notes: '' }));
  console.log(`[${Date.now() - t0}ms] -> PLAYER_INFO + CREATE_GAME`);
});

setTimeout(() => {
  console.log('시간 초과 — 지금까지 수집분 저장');
  finish();
}, 8000);

