/**
 * 클라이언트 → 서버 패킷 인코더.
 *
 * 정본: `gframe/network.h`(구조체) + `gframe/menu_handler.cpp`(덱), `event_handler.cpp`(채팅)
 * 모든 반환값은 **옵코드 뒤의 payload**다. 전송은 `encodePacket(CTOS.X, payload)`.
 */

import { CTOS, NAME_UNITS } from './opcodes.ts';
import { Writer } from './binary.ts';
import type { ClientVersion, HostInfo } from './hostInfo.ts';
import { writeHostInfo } from './hostInfo.ts';

/** `CTOS_PLAYER_INFO` — uint16 name[20] */
export function playerInfo(name: string): Uint8Array {
  return new Writer(NAME_UNITS * 2).utf16Fixed(name, NAME_UNITS).toBytes();
}

export interface JoinGameOptions {
  /** 구형 프로토콜 번호. 대개 서버가 요구하는 값을 그대로 넘긴다. */
  version: number;
  /** 0 = 방 목록에서 선택, 그 외 = 초대 코드 */
  gameId?: number;
  /** 방 비밀번호(없으면 "") */
  password?: string;
  /**
   * EDOPro 신형 필드(4B). 기본 true.
   * 구형 서버는 앞 48바이트만 읽으므로 붙여도 무해하다.
   */
  version2?: ClientVersion;
}

/** `CTOS_JOIN_GAME` — u16 version · pad2 · u32 gameid · u16 pass[20] · (u8×4 version2) */
export function joinGame(opts: JoinGameOptions): Uint8Array {
  const w = new Writer(52);
  w.u16(opts.version);
  w.pad(2); // gameid 정렬용
  w.u32(opts.gameId ?? 0);
  w.utf16Fixed(opts.password ?? '', NAME_UNITS);
  if (opts.version2) {
    w.u8(opts.version2.client.major);
    w.u8(opts.version2.client.minor);
    w.u8(opts.version2.core.major);
    w.u8(opts.version2.core.minor);
  }
  return w.toBytes();
}

export interface CreateGameOptions {
  host: HostInfo;
  name: string;
  password?: string;
  notes?: string;
}

/** `CTOS_CREATE_GAME` — HostInfo(68) · name[20] · pass[20] · char notes[200] */
export function createGame(opts: CreateGameOptions): Uint8Array {
  const w = new Writer(348);
  writeHostInfo(w, opts.host);
  w.utf16Fixed(opts.name, NAME_UNITS);
  w.utf16Fixed(opts.password ?? '', NAME_UNITS);
  const notes = opts.notes ?? '';
  const bytes = new Uint8Array(200);
  for (let i = 0; i < notes.length && i < 199; i++) bytes[i] = notes.charCodeAt(i) & 0xff;
  w.bytes(bytes);
  return w.toBytes();
}

/** `CTOS_UPDATE_DECK`(메인+엑스트라 / 사이드) — u32 mainc, u32 sidec, u32 codes… */
export function updateDeck(main: readonly number[], extra: readonly number[], side: readonly number[] = []): Uint8Array {
  const w = new Writer(8 + (main.length + extra.length + side.length) * 4);
  w.u32(main.length + extra.length);
  w.u32(side.length);
  for (const code of main) w.u32(code);
  for (const code of extra) w.u32(code);
  for (const code of side) w.u32(code);
  return w.toBytes();
}

/** `CTOS_RESPONSE` — 프롬프트 응답 바이트 그대로 */
export function response(answer: Uint8Array): Uint8Array {
  return answer;
}

/** `CTOS_CHAT` — uint16 text[] (NUL 없이 길이만큼) */
export function chat(text: string, maxUnits = 256): Uint8Array {
  const n = Math.min(text.length, maxUnits - 1);
  const w = new Writer(n * 2);
  for (let i = 0; i < n; i++) w.u16(text.charCodeAt(i));
  return w.toBytes();
}

export const handResult = (res: number): Uint8Array => new Uint8Array([res & 0xff]);
export const tpResult = (res: number): Uint8Array => new Uint8Array([res & 0xff]);
export const kick = (pos: number): Uint8Array => new Uint8Array([pos & 0xff]);
export const rematchResponse = (yes: boolean): Uint8Array => new Uint8Array([yes ? 1 : 0]);

/** 본문이 없는 패킷들 — 그대로 CTOS 상수를 쓰면 된다. */
export const NO_PAYLOAD = {
  TIME_CONFIRM: CTOS.TIME_CONFIRM,
  HS_TODUELIST: CTOS.HS_TODUELIST,
  HS_TOOBSERVER: CTOS.HS_TOOBSERVER,
  HS_READY: CTOS.HS_READY,
  HS_NOTREADY: CTOS.HS_NOTREADY,
  HS_START: CTOS.HS_START,
  SURRENDER: CTOS.SURRENDER,
  LEAVE_GAME: CTOS.LEAVE_GAME,
} as const;
