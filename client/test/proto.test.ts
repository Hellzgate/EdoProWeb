/**
 * P3 프로토콜 골든 테스트 — 레이아웃 회귀 방지.
 *
 * 원본 근거: `gframe/network.h`
 *   HostInfo 68B(구형 20B) · CTOS_JOIN_GAME 52B(구형 48B) · CTOS_CREATE_GAME 348B
 *   STOC_TIME_LIMIT 정렬 4B · STOC_HS_PLAYER_ENTER 정렬 44B(pos @40)
 *
 * 이 테스트가 깨지면 **서버와 말이 안 통한다**. 값을 바꾸기 전에 원본 헤더를 다시 확인할 것.
 */
import { describe, expect, it } from 'vitest';

import { Reader, Writer, ProtoError } from '../src/proto/binary.ts';
import {
  MAX_WS_MESSAGE,
  YgoProFramer,
  decodePackets,
  encodePacket,
  encodePackets,
} from '../src/proto/packets.ts';
import {
  HOST_INFO_SIZE,
  defaultHostInfo,
  parseHostInfo,
  writeHostInfo,
  isModernServer,
} from '../src/proto/hostInfo.ts';
import { NETWORK, CTOS, STOC, MODE } from '../src/proto/opcodes.ts';
import { joinGame, createGame, updateDeck, playerInfo, chat } from '../src/proto/clientPackets.ts';
import {
  splitGameMessages,
  parseTimeLimit,
  parseHsPlayerEnter,
  parseErrorMsg,
  parseTypeChange,
  parseHsPlayerChange,
} from '../src/proto/serverPackets.ts';

describe('프레이밍', () => {
  it('헤더 = 길이(1+payload) + 옵코드', () => {
    const bytes = encodePacket(CTOS.PLAYER_INFO, new Uint8Array([1, 2, 3]));
    expect(bytes.length).toBe(6);
    expect(bytes[0]).toBe(4); // 1 + 3
    expect(bytes[1]).toBe(0);
    expect(bytes[2]).toBe(CTOS.PLAYER_INFO);
    expect(Array.from(bytes.subarray(3))).toEqual([1, 2, 3]);
  });

  it('반패킷/붙은 패킷을 모두 재조립한다', () => {
    const a = encodePacket(STOC.DUEL_START, new Uint8Array([0xaa]));
    const b = encodePacket(STOC.CHAT, new Uint8Array([1, 2, 3, 4]));
    const all = new Uint8Array([...a, ...b]);

    const framer = new YgoProFramer();
    // 1바이트씩 넣어도 결과는 같아야 한다
    const out = [];
    for (const byte of all) out.push(...framer.push(new Uint8Array([byte])));
    expect(out.map((p) => p.proto)).toEqual([STOC.DUEL_START, STOC.CHAT]);
    expect(Array.from(out[0]!.data)).toEqual([0xaa]);
    expect(Array.from(out[1]!.data)).toEqual([1, 2, 3, 4]);
    expect(framer.pendingBytes).toBe(0);
  });

  it('잘린 패킷은 보관한다', () => {
    const p = encodePacket(STOC.CHAT, new Uint8Array([9, 9]));
    const framer = new YgoProFramer();
    expect(framer.push(p.subarray(0, 3))).toHaveLength(0);
    expect(framer.pendingBytes).toBe(3);
    expect(framer.push(p.subarray(3))).toHaveLength(1);
    expect(framer.pendingBytes).toBe(0);
  });

  it('길이 0 / 초과 메시지는 거부한다', () => {
    const framer = new YgoProFramer();
    expect(() => framer.push(new Uint8Array([0, 0, 1]))).toThrow(ProtoError);
    expect(() => framer.push(new Uint8Array(MAX_WS_MESSAGE + 1))).toThrow(ProtoError);
  });

  it('decodePackets 는 잔여가 있으면 실패한다', () => {
    const p = encodePacket(STOC.DUEL_START);
    expect(() => decodePackets(p.subarray(0, p.length - 1))).toThrow();
    expect(decodePackets(encodePackets([{ proto: STOC.DUEL_END, data: new Uint8Array() }]))).toHaveLength(1);
  });
});

describe('이름 필드 (uint16 name[20])', () => {
  it('왕복하고 NUL 뒤는 0으로 채운다', () => {
    const bytes = playerInfo('테스터');
    expect(bytes.length).toBe(40);
    const r = new Reader(bytes);
    expect(r.utf16(20)).toBe('테스터');
    // 나머지는 NUL
    const rest = bytes.subarray(2 * 3 + 2);
    expect(rest.every((b) => b === 0)).toBe(true);
  });

  it('19 코드유닛에서 자른다(20번째는 NUL)', () => {
    const bytes = playerInfo('a'.repeat(30));
    expect(bytes.length).toBe(40);
    const r = new Reader(bytes);
    expect(r.utf16(20)).toBe('a'.repeat(19));
  });
});

describe('HostInfo 레이아웃', () => {
  it('68바이트로 쓰고 그대로 읽는다', () => {
    const h = defaultHostInfo({
      lflist: 0x1234,
      rule: 2,
      mode: MODE.MATCH,
      duelRule: 3,
      noCheckDeckContent: true,
      noShuffleDeck: true,
      startLp: 4000,
      startHand: 4,
      drawCount: 2,
      timeLimit: 480,
      handshake: NETWORK.HANDSHAKE,
      team1: 2,
      team2: 1,
      bestOf: 3,
      duelFlagLow: 0x11,
      forbiddentypes: 0x22,
      extraRules: 0x33,
    });
    const w = new Writer();
    writeHostInfo(w, h);
    const bytes = w.toBytes();
    expect(bytes.length).toBe(HOST_INFO_SIZE);

    const back = parseHostInfo(bytes);
    expect(back.legacy).toBe(false);
    expect(isModernServer(back)).toBe(true);
    expect(back.lflist).toBe(0x1234);
    expect(back.mode).toBe(MODE.MATCH);
    expect(back.startLp).toBe(4000);
    expect(back.startHand).toBe(4);
    expect(back.drawCount).toBe(2);
    expect(back.timeLimit).toBe(480);
    expect(back.team2).toBe(1);
    expect(back.bestOf).toBe(3);
    expect(back.duelFlagLow).toBe(0x11);
    expect(back.forbiddentypes).toBe(0x22);
    expect(back.extraRules).toBe(0x33);
    expect(back.sizes.main).toEqual({ min: 40, max: 60 });
    expect(back.sizes.side).toEqual({ min: 0, max: 15 });
  });

  it('구형 20바이트는 compat 기본값으로 채운다', () => {
    const w = new Writer();
    w.u32(0); // lflist
    w.u8(0); // rule
    w.u8(MODE.MATCH); // mode
    w.u8(4); // duel_rule
    w.u8(0);
    w.u8(0);
    w.pad(3);
    w.i32(8000);
    w.u8(5);
    w.u8(1);
    w.u16(240);
    const bytes = w.toBytes();
    expect(bytes.length).toBe(20);

    const back = parseHostInfo(bytes);
    expect(back.legacy).toBe(true);
    expect(back.startLp).toBe(8000);
    expect(back.bestOf).toBe(3); // MATCH
    expect(back.team1).toBe(1);
    expect(isModernServer(back)).toBe(false);
  });

  it('20바이트 미만은 거부한다', () => {
    expect(() => parseHostInfo(new Uint8Array(19))).toThrow(ProtoError);
  });
});

describe('CTOS 인코더', () => {
  it('JOIN_GAME = 52B(신형) / 48B(구형)', () => {
    const modern = joinGame({
      version: 0x1362,
      password: 'pw',
      version2: { client: { major: 41, minor: 0 }, core: { major: 11, minor: 0 } },
    });
    expect(modern.length).toBe(52);
    expect(modern[0] | (modern[1] << 8)).toBe(0x1362);
    expect(modern[2]).toBe(0); // padding
    expect(modern[3]).toBe(0);
    expect(modern[48]).toBe(41);
    expect(modern[50]).toBe(11);

    const legacy = joinGame({ version: 0x1362, password: '' });
    expect(legacy.length).toBe(48);
  });

  it('CREATE_GAME = 348B 이고 HostInfo 가 앞 68B 에 있다', () => {
    const host = defaultHostInfo({ timeLimit: 300 });
    const bytes = createGame({ host, name: '방', password: 'pw', notes: 'hi' });
    expect(bytes.length).toBe(348);
    const back = parseHostInfo(bytes.subarray(0, HOST_INFO_SIZE));
    expect(back.timeLimit).toBe(300);
  });

  it('UPDATE_DECK = u32 main+extra, u32 side, codes', () => {
    const bytes = updateDeck([1, 2, 3], [4, 5], [6]);
    const r = new Reader(bytes);
    expect(r.u32()).toBe(5); // main + extra
    expect(r.u32()).toBe(1); // side
    expect([r.u32(), r.u32(), r.u32(), r.u32(), r.u32(), r.u32()]).toEqual([1, 2, 3, 4, 5, 6]);
    expect(r.remaining).toBe(0);
  });

  it('CHAT = NUL 없는 UTF-16', () => {
    const bytes = chat('ab');
    expect(Array.from(bytes)).toEqual([0x61, 0x00, 0x62, 0x00]);
  });
});

describe('STOC 디코더', () => {
  it('TIME_LIMIT 정렬(4B) / packed(3B)', () => {
    const aligned = new Uint8Array([1, 0, 0x2c, 0x01]); // player 1, left 300
    expect(parseTimeLimit(aligned)).toEqual({ player: 1, leftTime: 300 });
    const packed = new Uint8Array([1, 0x2c, 0x01]);
    expect(parseTimeLimit(packed)).toEqual({ player: 1, leftTime: 300 });
  });

  it('HS_PLAYER_ENTER 정렬 44B / packed 41B', () => {
    const name = 'PLAYER1';
    const aligned = new Uint8Array(44);
    for (let i = 0; i < name.length; i++) aligned[i * 2] = name.charCodeAt(i);
    aligned[40] = 3;
    expect(parseHsPlayerEnter(aligned)).toEqual({ name, pos: 3 });

    const packed = aligned.subarray(0, 41);
    expect(parseHsPlayerEnter(packed)).toEqual({ name, pos: 3 });
  });

  it('HS_PLAYER_CHANGE = pos<<4 | state', () => {
    expect(parseHsPlayerChange(new Uint8Array([(2 << 4) | 9]))).toEqual({ pos: 2, state: 9 });
  });

  it('TYPE_CHANGE = pos + 호스트 비트(0x10)', () => {
    // 실측: Multirole 은 0x10 | pos 를 보낸다
    expect(parseTypeChange(new Uint8Array([0x10]))).toEqual({ pos: 0, isHost: true, raw: 0x10 });
    expect(parseTypeChange(new Uint8Array([0x11]))).toEqual({ pos: 1, isHost: true, raw: 0x11 });
    expect(parseTypeChange(new Uint8Array([0x07]))).toEqual({ pos: 7, isHost: false, raw: 0x07 });
  });

  it('ERROR_MSG(DECK) 정렬 레이아웃', () => {
    const b = new Uint8Array(24);
    b[0] = 2; // DECKERROR
    const u32 = (at: number, v: number) => {
      b[at] = v & 0xff;
      b[at + 1] = (v >>> 8) & 0xff;
      b[at + 2] = (v >>> 16) & 0xff;
      b[at + 3] = (v >>> 24) & 0xff;
    };
    u32(4, 6); // MAINCOUNT
    u32(8, 39); // current
    u32(12, 40); // min
    u32(16, 60); // max
    u32(20, 0); // code
    const info = parseErrorMsg(b);
    expect(info.type).toBe(2);
    expect(info.deckError).toEqual({ type: 6, current: 39, minimum: 40, maximum: 60, code: 0 });
  });
});

describe('STOC_GAME_MSG 분할', () => {
  it('단건(EDOPro · SRVPro Neos WS)', () => {
    const payload = new Uint8Array([40, 0x01, 0x02]); // MSG_NEW_TURN + payload
    const packets = splitGameMessages(payload, 'single');
    expect(packets).toEqual([{ message: 40, data: new Uint8Array([0x01, 0x02]) }]);
  });

  it('배치(구형 ygopro-server) — u32 길이 사슬', () => {
    const make = (message: number, body: number[]) => {
      const size = 1 + body.length;
      const out = new Uint8Array(4 + size);
      out[0] = size & 0xff;
      out[4] = message;
      out.set(body, 5);
      return out;
    };
    const a = make(40, [1]);
    const b = make(90, [2, 3]);
    const payload = new Uint8Array([...a, ...b]);
    expect(splitGameMessages(payload, 'batch')).toEqual([
      { message: 40, data: new Uint8Array([1]) },
      { message: 90, data: new Uint8Array([2, 3]) },
    ]);
    // auto 도 배치로 인식
    expect(splitGameMessages(payload, 'auto')).toHaveLength(2);
  });

  it('auto 는 단건을 단건으로 본다', () => {
    const payload = new Uint8Array([2, 0x51, 0x00, 0x01, 0x02, 0x03]);
    expect(splitGameMessages(payload, 'auto')).toHaveLength(1);
    expect(splitGameMessages(payload, 'auto')[0]!.message).toBe(2);
  });

  it('빈 본문은 빈 배열', () => {
    expect(splitGameMessages(new Uint8Array(0))).toEqual([]);
  });
});

