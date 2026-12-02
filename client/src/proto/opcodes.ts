/**
 * EDOPro 41.0.2 네트워크 상수 — **정본은 C++ 헤더**다.
 *
 * 근거: `D:\rea-out\gh\edo9300__edopro\gframe\network.h`
 *   - CTOS_* / STOC_* 매크로 (L268~L333 부근)
 *   - MODE_*, ERRMSG_*, PLAYERCHANGE_*, NETPLAYER_TYPE_*, SERVER_HANDSHAKE
 *
 * 규칙: 값을 **바꾸지 말 것**. 서버·원본 클라이언트와의 계약이다.
 *       새 값이 필요하면 원본 헤더의 주석과 함께 추가한다.
 */

/** 클라이언트 → 서버 패킷 종류 */
export const CTOS = {
  RESPONSE: 0x01,
  UPDATE_DECK: 0x02,
  HAND_RESULT: 0x03,
  TP_RESULT: 0x04,

  PLAYER_INFO: 0x10,
  CREATE_GAME: 0x11,
  JOIN_GAME: 0x12,
  LEAVE_GAME: 0x13,
  SURRENDER: 0x14,
  TIME_CONFIRM: 0x15,
  CHAT: 0x16,

  HS_TODUELIST: 0x20,
  HS_TOOBSERVER: 0x21,
  HS_READY: 0x22,
  HS_NOTREADY: 0x23,
  HS_KICK: 0x24,
  HS_START: 0x25,

  REMATCH_RESPONSE: 0xf0,
} as const;

/** 서버 → 클라이언트 패킷 종류 */
export const STOC = {
  GAME_MSG: 0x01,
  ERROR_MSG: 0x02,
  SELECT_HAND: 0x03,
  SELECT_TP: 0x04,
  HAND_RESULT: 0x05,
  TP_RESULT: 0x06,
  CHANGE_SIDE: 0x07,
  WAITING_SIDE: 0x08,

  CREATE_GAME: 0x11,
  JOIN_GAME: 0x12,
  TYPE_CHANGE: 0x13,
  LEAVE_GAME: 0x14,
  DUEL_START: 0x15,
  DUEL_END: 0x16,
  REPLAY: 0x17,
  TIME_LIMIT: 0x18,
  CHAT: 0x19,

  HS_PLAYER_ENTER: 0x20,
  HS_PLAYER_CHANGE: 0x21,
  HS_WATCH_CHANGE: 0x22,

  CATCHUP: 0xf0,
  REMATCH: 0xf1,
  WAITING_REMATCH: 0xf2,
  CHAT_2: 0xf3,

  NEW_REPLAY: 0x30,
} as const;

/** 방 모드 (`HostInfo.mode`) */
export const MODE = {
  SINGLE: 0x0,
  MATCH: 0x1,
  TAG: 0x2,
  RELAY: 0x3,
  ARBITRARY: 0x4,
} as const;

/** `STOC_ERROR_MSG` 의 첫 바이트(time) — 원본 `enum ERROR_TYPE` */
export const ERROR_TYPE = {
  JOIN: 0x1,
  DECK: 0x2,
  SIDE: 0x3,
  VERSION: 0x4,
  VERSION2: 0x5,
} as const;

/** `JoinError.error` */
export const JOIN_ERROR = {
  UNABLE: 0,
  PASSWORD: 1,
  REFUSED: 2,
} as const;

/** `DeckError.type` (DERR_TYPE) */
export const DECK_ERROR = {
  NONE: 0,
  LFLIST: 1,
  OCGONLY: 2,
  TCGONLY: 3,
  UNKNOWNCARD: 4,
  CARDCOUNT: 5,
  MAINCOUNT: 6,
  EXTRACOUNT: 7,
  SIDECOUNT: 8,
  FORBTYPE: 9,
  UNOFFICIALCARD: 10,
  INVALIDSIZE: 11,
  TOOMANYLEGENDS: 12,
  TOOMANYSKILLS: 13,
} as const;

/** `STOC_HS_PLAYER_CHANGE.status` 의 하위 4비트 */
export const PLAYERCHANGE = {
  OBSERVE: 0x8,
  READY: 0x9,
  NOTREADY: 0xa,
  LEAVE: 0xb,
} as const;

/** `DuelPlayer.type` / `HostInfo.team1·team2` 자리 */
export const PLAYER_TYPE = {
  PLAYER1: 0,
  PLAYER2: 1,
  PLAYER3: 2,
  PLAYER4: 3,
  PLAYER5: 4,
  PLAYER6: 5,
  OBSERVER: 7,
} as const;

/** 원본 `network.h` 의 매크로 값 */
export const NETWORK = {
  SERVER_ID: 0x7428,
  CLIENT_ID: 0xdef6,
  /** `#define SERVER_HANDSHAKE 4043399681u` = 0xF1016201 */
  HANDSHAKE: 0xf1016201,
} as const;

/** 이름/비밀번호 필드 길이(UTF-16 단위). 원본은 `uint16_t name[20]` */
export const NAME_UNITS = 20;

export type CtosOpcode = (typeof CTOS)[keyof typeof CTOS];
export type StocOpcode = (typeof STOC)[keyof typeof STOC];
