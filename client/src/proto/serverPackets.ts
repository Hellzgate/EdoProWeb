/**
 * 서버 → 클라이언트 패킷 디코더.
 *
 * 정본: `gframe/network.h` 의 STOC_* 구조체 + `gframe/duelclient.cpp` 의 파싱부.
 *
 * 주의 ①: 원본은 `BufferIO::getStruct<T>` = `memcpy(&pkt, data, min(sizeof(T), len))`.
 *          즉 **짧은 페이로드는 0으로 채워** 읽는다. 여기서도 그렇게 관대하게 처리한다.
 * 주의 ②: `STOC_GAME_MSG` 는 서버마다 두 가지 모양이 있다.
 *          - 단건(EDOPro native, SRVPro Neos WS): `[u8 msg][data]`
 *          - 배치(구형 ygopro-server 계열): `[u32 len][u8 msg][data]` 반복
 *          `splitGameMessages()` 가 둘 다 처리한다(기본 auto).
 */

import { ProtoError, Reader } from './binary.ts';
import {
  DECK_ERROR,
  ERROR_TYPE,
  NAME_UNITS,
  STOC,
  PLAYERCHANGE,
  type StocOpcode,
} from './opcodes.ts';
import { HOST_INFO_LEGACY_SIZE, parseHostInfo, type HostInfo } from './hostInfo.ts';
import type { ReplayPacket } from '../engine/yrpx.ts';

/** `STOC_JOIN_GAME` → HostInfo */
export function parseJoinGame(payload: Uint8Array): { host: HostInfo } {
  return { host: parseHostInfo(payload) };
}

/** `STOC_CREATE_GAME` → u32 gameid */
export function parseCreateGame(payload: Uint8Array): { gameId: number } {
  return { gameId: new Reader(payload).u32() };
}

/** `STOC_TIME_LIMIT` → { player, leftTime } (정렬 4B, 구형은 3B) */
export function parseTimeLimit(payload: Uint8Array): { player: number; leftTime: number } {
  if (payload.length >= 4) {
    const r = new Reader(payload);
    const player = r.u8();
    r.skip(1); // padding
    return { player, leftTime: r.u16() };
  }
  if (payload.length >= 3) {
    // packed struct { u8; u16 } (구형 서버)
    return { player: payload[0]!, leftTime: payload[1]! | (payload[2]! << 8) };
  }
  throw new ProtoError(`STOC_TIME_LIMIT too short: ${payload.length}B`);
}

/** `STOC_CHAT` → { player, text } */
export function parseChat(payload: Uint8Array): { player: number; text: string } {
  const r = new Reader(payload);
  const player = r.u16();
  return { player, text: r.utf16(Math.floor(r.remaining / 2)) };
}

/** `STOC_CHAT_2` → { type, isTeam, clientName, text } */
export function parseChat2(payload: Uint8Array): {
  type: number;
  isTeam: boolean;
  clientName: string;
  text: string;
} {
  const r = new Reader(payload);
  const type = r.u8();
  const isTeam = r.u8() !== 0;
  const clientName = r.utf16(NAME_UNITS);
  const text = r.utf16(Math.floor(r.remaining / 2));
  return { type, isTeam, clientName, text };
}

/** `STOC_HS_PLAYER_ENTER` → { name, pos } (정렬 44B / packed 41B 모두 pos 오프셋 40) */
export function parseHsPlayerEnter(payload: Uint8Array): { name: string; pos: number } {
  const r = new Reader(payload);
  const name = r.utf16(NAME_UNITS);
  const pos = r.u8();
  return { name, pos };
}

/** `STOC_HS_PLAYER_CHANGE` → { pos, state } (status = pos<<4 | state) */
export function parseHsPlayerChange(payload: Uint8Array): { pos: number; state: number } {
  const status = payload[0];
  if (status === undefined) throw new ProtoError('STOC_HS_PLAYER_CHANGE empty');
  return { pos: (status >> 4) & 0x0f, state: status & 0x0f };
}

/** `STOC_HS_WATCH_CHANGE` → 관전자 수 */
export function parseHsWatchChange(payload: Uint8Array): { count: number } {
  return { count: new Reader(payload).u16() };
}

/**
 * `STOC_TYPE_CHANGE` — **상위 니블은 호스트 비트**다(실측: Multirole 이 0x10 | pos 를 보낸다).
 *   pos    = type & 0x0f  (0..5 = 플레이어, 7 = 관전)
 *   isHost = (type & 0x10) !== 0
 */
export function parseTypeChange(payload: Uint8Array): { pos: number; isHost: boolean; raw: number } {
  const raw = new Reader(payload).u8();
  return { pos: raw & 0x0f, isHost: (raw & 0x10) !== 0, raw };
}

export interface ErrorInfo {
  /** `ERROR_TYPE` */
  type: number;
  /** JOIN/DECK/SIDE/VERSION 메시지의 상세(있으면) */
  joinError?: number;
  deckError?: {
    type: number;
    current: number;
    minimum: number;
    maximum: number;
    code: number;
  };
  version?: { client: { major: number; minor: number }; core: { major: number; minor: number } };
}

/**
 * `STOC_ERROR_MSG`.
 * C 구조체는 정렬 때문에 `type` 뒤에 3바이트 패딩이 붙는다.
 * packed(5바이트) 서버도 받아들인다.
 */
export function parseErrorMsg(payload: Uint8Array): ErrorInfo {
  const r = new Reader(payload);
  const type = r.u8();
  const out: ErrorInfo = { type };

  const aligned = payload.length >= 8;
  const codeAt = aligned ? 4 : 1;

  if (type === ERROR_TYPE.JOIN || type === ERROR_TYPE.SIDE) {
    if (payload.length >= codeAt + 4) out.joinError = readU32At(payload, codeAt);
  } else if (type === ERROR_TYPE.DECK) {
    if (payload.length >= codeAt + 4 + 12 + 4) {
      out.deckError = {
        type: readU32At(payload, codeAt),
        current: readU32At(payload, codeAt + 4),
        minimum: readU32At(payload, codeAt + 8),
        maximum: readU32At(payload, codeAt + 12),
        code: readU32At(payload, codeAt + 16),
      };
    }
  } else if (type === ERROR_TYPE.VERSION || type === ERROR_TYPE.VERSION2) {
    const at = codeAt; // ClientVersion 4바이트
    if (payload.length >= at + 4) {
      out.version = {
        client: { major: payload[at]!, minor: payload[at + 1]! },
        core: { major: payload[at + 2]!, minor: payload[at + 3]! },
      };
    }
  } else if (payload.length >= codeAt + 4) {
    // 알 수 없는 타입: 코드만 보존
    out.joinError = readU32At(payload, codeAt);
  }
  return out;
}

/** `STOC_HAND_RESULT` (가위바위보) */
export function parseHandResult(payload: Uint8Array): { res1: number; res2: number } {
  const r = new Reader(payload);
  return { res1: r.u8(), res2: r.u8() };
}

/** `STOC_TP_RESULT` — 선공/후공 */
export function parseTpResult(payload: Uint8Array): { res: number } {
  return { res: payload[0] ?? 0 };
}

/** 에러 타입 이름(로그·UI 공용) */
export function errorTypeName(type: number): string {
  switch (type) {
    case ERROR_TYPE.JOIN:
      return 'JOIN';
    case ERROR_TYPE.DECK:
      return 'DECK';
    case ERROR_TYPE.SIDE:
      return 'SIDE';
    case ERROR_TYPE.VERSION:
      return 'VERSION';
    case ERROR_TYPE.VERSION2:
      return 'VERSION2';
    default:
      return `ERROR(${type})`;
  }
}

/** 덱 에러 타입 이름 */
export function deckErrorName(type: number): string {
  for (const [name, value] of Object.entries(DECK_ERROR)) {
    if (value === type) return name;
  }
  return `DECK_ERR(${type})`;
}

/** `STOC_HS_PLAYER_CHANGE.state` 이름 */
export function playerChangeName(state: number): string {
  for (const [name, value] of Object.entries(PLAYERCHANGE)) {
    if (value === state) return name;
  }
  return `STATE(${state})`;
}

export type GameMsgMode = 'single' | 'batch' | 'auto';

/**
 * `STOC_GAME_MSG` 본문을 메시지 목록으로 나눈다.
 * - single: `[u8 msg][data]` (EDOPro native · SRVPro Neos WS)
 * - batch : `[u32 len][u8 msg][data]` 반복 (구형 ygopro-server 계열)
 * - auto  : 배치 길이 사슬이 **정확히** 맞을 때만 배치로 본다(기본 single 우선)
 */
export function splitGameMessages(payload: Uint8Array, mode: GameMsgMode = 'auto'): ReplayPacket[] {
  if (payload.length === 0) return [];

  const asBatch = (): ReplayPacket[] | null => {
    const out: ReplayPacket[] = [];
    let at = 0;
    while (at + 5 <= payload.length) {
      const size = readU32At(payload, at);
      if (size < 1 || at + 4 + size > payload.length) return null;
      const message = payload[at + 4]!;
      out.push({ message, data: payload.subarray(at + 5, at + 4 + size) });
      at += 4 + size;
    }
    return at === payload.length && out.length > 0 ? out : null;
  };

  if (mode === 'batch') {
    const batch = asBatch();
    if (!batch) throw new ProtoError('STOC_GAME_MSG is not a valid batch');
    return batch;
  }
  if (mode === 'single') {
    return [{ message: payload[0]!, data: payload.subarray(1) }];
  }

  // auto: 배치 사슬이 완전히 맞으면 배치, 아니면 단건
  const batch = asBatch();
  if (batch) return batch;
  return [{ message: payload[0]!, data: payload.subarray(1) }];
}

/** 옵코드별 라우팅에 쓰는 이름(로그용) */
export function stocName(proto: number): string {
  for (const [name, value] of Object.entries(STOC)) {
    if (value === proto) return name;
  }
  return `STOC(${proto})`;
}

/** 타입 가드용(컴파일 타임) */
export function isStoc(proto: number): proto is StocOpcode {
  return Object.values(STOC).includes(proto as StocOpcode);
}

/** 진단: HostInfo 최소 길이 확인 */
export const HOST_INFO_MIN = HOST_INFO_LEGACY_SIZE;

function readU32At(b: Uint8Array, at: number): number {
  return (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;
}

