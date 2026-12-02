/**
 * `HostInfo` — 방 정보. **바이너리 레이아웃이 곧 계약**이다.
 *
 * 정본: `D:\rea-out\gh\edo9300__edopro\gframe\network.h` (struct HostInfo)
 *
 * C++ 구조체(자연 정렬, `#pragma pack` 없음):
 *   offset  size  field
 *   0       4     uint32 lflist
 *   4       1     uint8  rule
 *   5       1     uint8  mode
 *   6       1     uint8  duel_rule
 *   7       1     uint8  no_check_deck_content
 *   8       1     uint8  no_shuffle_deck
 *   9       3     (padding)
 *   12      4     uint32 start_lp
 *   16      1     uint8  start_hand
 *   17      1     uint8  draw_count
 *   18      2     uint16 time_limit
 *   20      4     uint32 duel_flag_high
 *   24      4     uint32 handshake
 *   28      4     ClientVersion {u8,u8,u8,u8}
 *   32      4     int32  team1
 *   36      4     int32  team2
 *   40      4     int32  best_of
 *   44      4     uint32 duel_flag_low
 *   48      4     uint32 forbiddentypes
 *   52      2     uint16 extra_rules
 *   54      2     (padding)
 *   56      12    DeckSizes { {u16 min,u16 max} × main/extra/side }
 *   = 68 bytes
 *
 * 구형(2017 이전) 서버는 **앞 20바이트만** 보낸다. EDOPro 는 `getStruct` 가
 * 부족분을 0으로 채우고, `handshake != SERVER_HANDSHAKE` 면 compat_mode 로 처리한다.
 * 여기서도 같은 규칙을 쓴다(`legacy: true`).
 */

import { NETWORK } from './opcodes.ts';
import { Reader, Writer, ProtoError } from './binary.ts';

export const HOST_INFO_SIZE = 68;
export const HOST_INFO_LEGACY_SIZE = 20;

export interface ClientVersion {
  client: { major: number; minor: number };
  core: { major: number; minor: number };
}

export interface DeckSizeLimits {
  main: { min: number; max: number };
  extra: { min: number; max: number };
  side: { min: number; max: number };
}

export interface HostInfo {
  lflist: number;
  /** 0 = 싱글, 1 = 매치, 2 = 태그 … (`MODE`) */
  rule: number;
  mode: number;
  duelRule: number;
  noCheckDeckContent: boolean;
  noShuffleDeck: boolean;
  startLp: number;
  startHand: number;
  drawCount: number;
  timeLimit: number;
  duelFlagHigh: number;
  /** 신형 서버는 `NETWORK.HANDSHAKE`. 다르면 compat_mode */
  handshake: number;
  version: ClientVersion;
  team1: number;
  team2: number;
  bestOf: number;
  duelFlagLow: number;
  forbiddentypes: number;
  extraRules: number;
  sizes: DeckSizeLimits;
  /** 20바이트 구형 페이로드였는가 */
  legacy: boolean;
}

/** 원본 `DeckSizes` 기본값(main 40~60, extra 0~15, side 0~15) */
export function defaultDeckSizes(): DeckSizeLimits {
  return {
    main: { min: 40, max: 60 },
    extra: { min: 0, max: 15 },
    side: { min: 0, max: 15 },
  };
}

/** 합리적인 기본 HostInfo(방 만들기 UI 초기값). */
export function defaultHostInfo(overrides: Partial<HostInfo> = {}): HostInfo {
  return {
    lflist: 0,
    rule: 0,
    mode: 1,
    duelRule: 5,
    noCheckDeckContent: false,
    noShuffleDeck: false,
    startLp: 8000,
    startHand: 5,
    drawCount: 1,
    timeLimit: 240,
    duelFlagHigh: 0,
    handshake: NETWORK.HANDSHAKE,
    version: { client: { major: 41, minor: 0 }, core: { major: 11, minor: 0 } },
    team1: 1,
    team2: 1,
    bestOf: 3,
    duelFlagLow: 0,
    forbiddentypes: 0,
    extraRules: 0,
    sizes: defaultDeckSizes(),
    legacy: false,
    ...overrides,
  };
}

/**
 * `STOC_JOIN_GAME` / `CTOS_CREATE_GAME` 의 HostInfo 부분을 읽는다.
 * 20바이트만 있으면 구형으로 보고 나머지는 EDOPro compat_mode 규칙대로 채운다.
 */
export function parseHostInfo(bytes: Uint8Array): HostInfo {
  if (bytes.length < HOST_INFO_LEGACY_SIZE) {
    throw new ProtoError(`HostInfo too short: ${bytes.length}B`);
  }
  const r = new Reader(bytes);
  const base: HostInfo = {
    lflist: r.u32(),
    rule: r.u8(),
    mode: r.u8(),
    duelRule: r.u8(),
    noCheckDeckContent: r.u8() !== 0,
    noShuffleDeck: r.u8() !== 0,
    startLp: 0,
    startHand: 0,
    drawCount: 0,
    timeLimit: 0,
    duelFlagHigh: 0,
    handshake: 0,
    version: { client: { major: 0, minor: 0 }, core: { major: 0, minor: 0 } },
    team1: 1,
    team2: 1,
    bestOf: 1,
    duelFlagLow: 0,
    forbiddentypes: 0,
    extraRules: 0,
    sizes: defaultDeckSizes(),
    legacy: true,
  };

  r.skip(3); // padding
  base.startLp = r.u32() | 0;
  base.startHand = r.u8();
  base.drawCount = r.u8();
  base.timeLimit = r.u16();

  if (bytes.length < HOST_INFO_SIZE) {
    // 구형: 모드로 팀/승부수를 추론(원본 compat_mode 와 동일)
    base.team1 = base.mode === 2 ? 2 : 1;
    base.team2 = base.mode === 2 ? 2 : 1;
    base.bestOf = base.mode === 1 ? 3 : 1;
    return base;
  }

  base.duelFlagHigh = r.u32();
  base.handshake = r.u32();
  base.version = {
    client: { major: r.u8(), minor: r.u8() },
    core: { major: r.u8(), minor: r.u8() },
  };
  base.team1 = r.i32();
  base.team2 = r.i32();
  base.bestOf = r.i32();
  base.duelFlagLow = r.u32();
  base.forbiddentypes = r.u32();
  base.extraRules = r.u16();
  // DeckSizes 는 정렬 2 → extra_rules 바로 뒤(offset 54). (실측: Multirole 방 목록이 54를 min 으로 읽는다)
  base.sizes = {
    main: { min: r.u16(), max: r.u16() },
    extra: { min: r.u16(), max: r.u16() },
    side: { min: r.u16(), max: r.u16() },
  };
  r.skip(2); // 구조체 꼬리 패딩(66..67)
  base.legacy = false;
  return base;
}

/** HostInfo 를 68바이트로 쓴다(신형 레이아웃). */
export function writeHostInfo(w: Writer, h: HostInfo): void {
  w.u32(h.lflist);
  w.u8(h.rule);
  w.u8(h.mode);
  w.u8(h.duelRule);
  w.u8(h.noCheckDeckContent ? 1 : 0);
  w.u8(h.noShuffleDeck ? 1 : 0);
  w.pad(3);
  w.i32(h.startLp);
  w.u8(h.startHand);
  w.u8(h.drawCount);
  w.u16(h.timeLimit);
  w.u32(h.duelFlagHigh);
  w.u32(h.handshake);
  w.u8(h.version.client.major);
  w.u8(h.version.client.minor);
  w.u8(h.version.core.major);
  w.u8(h.version.core.minor);
  w.i32(h.team1);
  w.i32(h.team2);
  w.i32(h.bestOf);
  w.u32(h.duelFlagLow);
  w.u32(h.forbiddentypes);
  w.u16(h.extraRules);
  w.u16(h.sizes.main.min);
  w.u16(h.sizes.main.max);
  w.u16(h.sizes.extra.min);
  w.u16(h.sizes.extra.max);
  w.u16(h.sizes.side.min);
  w.u16(h.sizes.side.max);
  w.pad(2); // 구조체 꼬리 패딩
}

/** 편의: 새 서버(EDOPro)인지 — compat_mode 판정 */
export function isModernServer(h: HostInfo): boolean {
  return h.handshake === NETWORK.HANDSHAKE;
}

