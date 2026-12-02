/**
 * RemoteCore 골든 테스트 — 실제 서버 없이 "가짜 서버"로 P3 수명주기를 검증한다.
 *
 * 검증 항목:
 *   1) PLAYER_INFO → JOIN_GAME 순서/바이트
 *   2) STOC_JOIN_GAME(68B) → 방 상태
 *   3) ready() → UPDATE_DECK + HS_READY
 *   4) GAME_MSG(단건) → 상태 반영 + need 이벤트 + 응답 전송
 *   5) GAME_MSG(배치, u32 사슬) → 두 메시지 모두 반영
 *   6) TIME_LIMIT(내 자리) → TIME_CONFIRM 1회만
 *   7) STOC_REPLAY 캡처
 *   8) ERROR_MSG → 오류 상태
 */
import { describe, expect, it } from 'vitest';

import { RemoteCore, OBSERVER_POS } from '../src/core/RemoteCore.ts';
import { defaultHostInfo } from '../src/proto/hostInfo.ts';
import { CTOS, STOC } from '../src/proto/opcodes.ts';
import { encodePacket } from '../src/proto/packets.ts';
import { Writer } from '../src/proto/binary.ts';
import { writeHostInfo } from '../src/proto/hostInfo.ts';
import { MSG } from '../src/engine/msg.ts';
import { FakeSocket } from './helpers/fake-socket.ts';

const DECK = { main: [1, 2, 3], extra: [4], side: [5] };

function harness(extra: Partial<Parameters<typeof RemoteCore.connect>[0]> = {}) {
  const sockets: FakeSocket[] = [];
  const core = RemoteCore.connect({
    url: 'ws://test/',
    name: 'TESTER',
    deck: DECK,
    gameId: 42,
    password: 'pw',
    socketFactory: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    ...extra,
  });
  const socket = sockets[0]!;
  return { core, socket };
}

function joinGameFrame(): Uint8Array {
  const w = new Writer();
  writeHostInfo(w, defaultHostInfo({ timeLimit: 300, team1: 1, team2: 1 }));
  return encodePacket(STOC.JOIN_GAME, w.toBytes());
}

function startFrame(lp = 8000): Uint8Array {
  const p = new Uint8Array(17);
  const dv = new DataView(p.buffer);
  p[0] = 0;
  dv.setUint32(1, lp, true);
  dv.setUint32(5, lp, true);
  dv.setUint16(9, 40, true);
  dv.setUint16(11, 15, true);
  dv.setUint16(13, 41, true);
  dv.setUint16(15, 0, true);
  return encodePacket(STOC.GAME_MSG, new Uint8Array([MSG.START, ...p]));
}

describe('RemoteCore', () => {
  it('open 전에는 큐에 쌓이고, open 되면 PLAYER_INFO → JOIN_GAME 순서로 나간다', () => {
    const { core, socket } = harness();
    expect(core.roomState.status).toBe('connecting');
    expect(socket.sent).toHaveLength(0);

    socket.open();
    expect(socket.sent.map((p) => p[2])).toEqual([CTOS.PLAYER_INFO, CTOS.JOIN_GAME]);

    // PLAYER_INFO: u16 name[20]
    const name = socket.sent[0]!.subarray(3);
    expect(name.length).toBe(40);
    expect(String.fromCharCode(name[0]!)).toBe('T');

    // JOIN_GAME: version(2) pad(2) gameid(4) pass… version2(4)
    const join = socket.sent[1]!.subarray(3);
    expect(join.length).toBe(52);
    expect(join[4] | (join[5] << 8) | (join[6] << 16) | (join[7] << 24)).toBe(42);
    expect(join[48]).toBe(41); // client major
  });

  it('STOC_JOIN_GAME(68B) → 방 상태(슬롯 2, 시간 300)', () => {
    const { core, socket } = harness();
    socket.open();
    socket.deliver(joinGameFrame());
    expect(core.roomState.status).toBe('lobby');
    expect(core.roomState.host?.timeLimit).toBe(300);
    expect(core.roomState.slots).toHaveLength(2);
  });

  it('ready() 는 UPDATE_DECK → HS_READY 순서', () => {
    const { core, socket } = harness();
    socket.open();
    socket.deliver(joinGameFrame());
    const before = socket.sent.length;

    core.ready();
    const after = socket.sent.slice(before);
    expect(after.map((p) => p[2])).toEqual([CTOS.UPDATE_DECK, CTOS.HS_READY]);

    const deck = after[0]!.subarray(3);
    const dv = new DataView(deck.buffer, deck.byteOffset, deck.byteLength);
    expect(dv.getUint32(0, true)).toBe(4); // main 3 + extra 1
    expect(dv.getUint32(4, true)).toBe(1); // side
  });

  it('GAME_MSG(단건) → 상태 반영 + need + 응답', () => {
    const { core, socket } = harness();
    socket.open();
    socket.deliver(joinGameFrame());
    // 내 자리(P1) — 이게 있어야 자기 프롬프트만 need 로 올라온다
    socket.deliver(encodePacket(STOC.TYPE_CHANGE, new Uint8Array([0])));

    const needs: number[] = [];
    core.on('need', (n) => needs.push(n.type));

    socket.deliver(startFrame(6000));
    expect(core.snapshot.lp).toEqual([6000, 6000]);

    // SELECT_IDLECMD (11)
    socket.deliver(encodePacket(STOC.GAME_MSG, new Uint8Array([MSG.SELECT_IDLECMD, 0, 0])));
    expect(needs).toEqual([MSG.SELECT_IDLECMD]);

    const before = socket.sent.length;
    core.respond(new Uint8Array([1, 2, 3, 4]));
    const sent = socket.sent[before]!;
    expect(sent[2]).toBe(CTOS.RESPONSE);
    expect(Array.from(sent.subarray(3))).toEqual([1, 2, 3, 4]);
  });

  it('상대 프롬프트(player=1)는 need 로 올리지 않고 waitingFor 만 기록한다', () => {
    const { core, socket } = harness();
    socket.open();
    socket.deliver(joinGameFrame());
    socket.deliver(encodePacket(STOC.TYPE_CHANGE, new Uint8Array([0])));

    const needs: number[] = [];
    core.on('need', (n) => needs.push(n.type));

    socket.deliver(startFrame());
    socket.deliver(encodePacket(STOC.GAME_MSG, new Uint8Array([MSG.SELECT_CHAIN, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])));
    expect(needs).toEqual([]);
    expect(core.waitingFor).toBe(1);
    expect(core.pendingRequest).toBe(null);
  });

  it('CHANGE_SIDE → siding, 제출은 UPDATE_DECK + HS_READY, REMATCH 응답', () => {
    const { core, socket } = harness();
    socket.open();
    socket.deliver(joinGameFrame());
    socket.deliver(encodePacket(STOC.CHANGE_SIDE, new Uint8Array(0)));
    expect(core.roomState.status).toBe('siding');

    const n = socket.sent.length;
    core.submitSide({ main: [1, 2], extra: [], side: [9] });
    expect(socket.sent.slice(n).map((p) => p[2])).toEqual([CTOS.UPDATE_DECK, CTOS.HS_READY]);

    socket.deliver(encodePacket(STOC.REMATCH, new Uint8Array(0)));
    expect(core.roomState.rematch).toBe(true);
    const before = socket.sent.length;
    core.rematch(true);
    expect(socket.sent[before]![2]).toBe(CTOS.REMATCH_RESPONSE);
    expect(Array.from(socket.sent[before]!.subarray(3))).toEqual([1]);
  });

  it('MSG_UPDATE_CARD → 공격력/수비력 배지(stats)', () => {
    const { core, socket } = harness();
    socket.open();
    socket.deliver(joinGameFrame());
    socket.deliver(encodePacket(STOC.TYPE_CHANGE, new Uint8Array([0])));
    socket.deliver(startFrame());

    // ctrl 0 · loc MZONE · seq 0 · [size8][flag 0x100][i32 2500] [size8][flag 0x200][i32 2100] [size0]
    const body = new Uint8Array(3 + 10 + 10 + 2);
    const dv = new DataView(body.buffer);
    body[0] = 0;
    body[1] = 0x04;
    body[2] = 0;
    dv.setUint16(3, 8, true);
    dv.setUint32(5, 0x100, true);
    dv.setInt32(9, 2500, true);
    dv.setUint16(13, 8, true);
    dv.setUint32(15, 0x200, true);
    dv.setInt32(19, 2100, true);
    dv.setUint16(23, 0, true);
    socket.deliver(encodePacket(STOC.GAME_MSG, new Uint8Array([MSG.UPDATE_CARD, ...body])));
    expect(core.stats.get('m0-0')).toEqual({ atk: 2500, def: 2100, overlays: 0, counters: 0 });
  });

  it('GAME_MSG(배치) → 두 메시지 모두 반영하고 WIN 에서 end', () => {
    const { core, socket } = harness();
    socket.open();
    socket.deliver(joinGameFrame());

    let ended = false;
    core.on('end', () => {
      ended = true;
    });

    const mk = (message: number, body: number[]) => {
      const size = 1 + body.length;
      const out = new Uint8Array(4 + size);
      out[0] = size & 0xff;
      out[4] = message;
      out.set(body, 5);
      return out;
    };
    const payload = new Uint8Array([...mk(MSG.NEW_TURN, [0]), ...mk(MSG.WIN, [1, 0])]);
    socket.deliver(encodePacket(STOC.GAME_MSG, payload));

    expect(core.snapshot.winner).toBe(1);
    expect(ended).toBe(true);
  });

  it('TYPE_CHANGE 후 내 TIME_LIMIT 에만 TIME_CONFIRM 을 한 번 보낸다', () => {
    const { core, socket } = harness();
    socket.open();
    socket.deliver(joinGameFrame());
    socket.deliver(encodePacket(STOC.TYPE_CHANGE, new Uint8Array([0x11]))); // 내 자리 = 1 (호스트 비트)
    expect(core.roomState.selfPos).toBe(1);

    const limit = (player: number) =>
      encodePacket(STOC.TIME_LIMIT, new Uint8Array([player, 0, 0x2c, 0x01]));
    const before = socket.sent.length;
    socket.deliver(limit(0)); // 상대
    expect(socket.sent.length).toBe(before);

    socket.deliver(limit(1)); // 내 자리
    const confirms = socket.sent.slice(before).filter((p) => p[2] === CTOS.TIME_CONFIRM);
    expect(confirms).toHaveLength(1);
    expect(core.roomState.timeLeft).toBe(300);
  });

  it('STOC_REPLAY 는 원본을 캡처해 takeReplay 로 넘긴다(여러 번 가능)', () => {
    const { core, socket } = harness();
    socket.open();
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    socket.deliver(encodePacket(STOC.REPLAY, bytes));
    expect(Array.from(core.takeReplay()!)).toEqual([1, 2, 3, 4, 5]);
    // 사본을 돌려주므로 두 번째 저장도 가능해야 한다
    expect(Array.from(core.takeReplay()!)).toEqual([1, 2, 3, 4, 5]);
  });

  it('ERROR_MSG(JOIN) → 오류 상태와 메시지', () => {
    const { core, socket } = harness();
    socket.open();
    // etype=1(JOIN), pad3, error=1(비밀번호)
    const body = new Uint8Array([1, 0, 0, 0, 1, 0, 0, 0]);
    socket.deliver(encodePacket(STOC.ERROR_MSG, body));
    expect(core.roomState.status).toBe('error');
    expect(core.roomState.error).toContain('JOIN');
  });

  it('관전 자리(7)에서는 TIME_CONFIRM 을 보내지 않는다', () => {
    const { core, socket } = harness();
    socket.open();
    socket.deliver(joinGameFrame());
    socket.deliver(encodePacket(STOC.TYPE_CHANGE, new Uint8Array([OBSERVER_POS]))); // 관전(0x07)
    const before = socket.sent.length;
    socket.deliver(encodePacket(STOC.TIME_LIMIT, new Uint8Array([0, 0, 0x2c, 0x01])));
    expect(socket.sent.length).toBe(before);
    expect(core.roomState.selfPos).toBe(OBSERVER_POS);
  });
});

