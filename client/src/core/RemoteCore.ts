/**
 * RemoteCore — 온라인 대전 (P3). 서버(EDOPro/Multirole/SRVPro)와 WS로 말한다.
 *
 * 설계:
 *  - 전송/프레이밍은 `proto/transport.ts` (반패킷·송신큐·TIME_CONFIRM 자동)
 *  - 프로토콜 해석은 `proto/*` (HostInfo 68B, CTOS/STOC, GAME_MSG 단건/배치)
 *  - 게임 상태는 기존 `engine/state.ts`(`applyPacket`) — 로컬/리플레이와 **같은 상태기계**
 *  - 프롬프트 응답은 기존 `duel/prompts.ts` 인코더 결과를 그대로 `respond()`
 *
 * neos(ocg1103nexus) 분석에서 가져온 **의미론**:
 *  - TIME_LIMIT 은 도착 즉시 확인(애니메이션 대기와 분리)
 *  - "동결된 G1 덱"으로만 재접속(사이드 중 끊겨도 원본 덱 재제출)
 *  - GAME_MSG 는 단건/배치 두 모양 → `splitGameMessages`
 *  - 종료 시 `STOC_REPLAY` 원본을 캡처(해시 중복 제거는 상위 라이브러리 몫)
 *
 * UI 는 이 클래스를 직접 그리지 않는다. `on('state'|'need'|'end')` + `onRoom()` 만 본다.
 */
import { MSG } from '../engine/msg.ts';
import { applyPacket, createState, type DuelState } from '../engine/state.ts';
import { decodePrompt } from '../duel/prompts.ts';
import type { CoreEventMap, ICore } from './ICore.ts';
import {
  CTOS,
  STOC,
  PLAYERCHANGE,
  NAME_UNITS,
  playerInfo,
  joinGame,
  createGame,
  updateDeck,
  chat as encodeChat,
  handResult,
  tpResult,
  rematchResponse,
  splitGameMessages,
  parseJoinGame,
  parseCreateGame,
  parseTypeChange,
  parseHsPlayerEnter,
  parseHsPlayerChange,
  parseHsWatchChange,
  parseTimeLimit,
  parseChat,
  parseChat2,
  parseErrorMsg,
  errorTypeName,
  type HostInfo,
  type ClientVersion,
} from '../proto/index.ts';
import { OnlineTransport, type SocketFactory, type TransportState } from '../proto/transport.ts';

/** 응답이 필요한 메시지 (SELECT_* / SORT_* / CONFIRM_* / ANNOUNCE_*) */
const NEED_TYPES = new Set([
  10, 11, 12, 13, 14, 15, 16, 18, 19, 20, 21, 22, 23, 24, 25, 26,
  30, 31, 42, 132, 140, 141, 142, 143,
]);

export interface RemoteDeck {
  main: number[];
  extra: number[];
  side: number[];
}

export interface CreateRoomOptions {
  host: HostInfo;
  name?: string;
  password?: string;
  notes?: string;
}

export interface RemoteOptions {
  /** wss://host/neos 또는 ws://host:port */
  url: string;
  /** 서버에 보내는 표시 이름. SRVPro 계열은 `닉네임$비밀번호` 관례. */
  name: string;
  /** G1 덱(재접속 때도 이 덱을 다시 보낸다) */
  deck: RemoteDeck;
  /** 방 만들기(없으면 gameId 로 참가) */
  create?: CreateRoomOptions;
  gameId?: number;
  password?: string;
  /** 구형 프로토콜 번호(기본 0x1362) */
  version?: number;
  /** EDOPro 신형 필드(기본 41.0 / core 11.0) */
  version2?: ClientVersion;
  socketFactory?: SocketFactory;
  maxQueue?: number;
}

export type RemoteStatus = 'idle' | 'connecting' | 'lobby' | 'duel' | 'siding' | 'closed' | 'error';

export interface RoomSlot {
  name: string;
  ready: boolean;
}

export interface RoomState {
  status: RemoteStatus;
  host?: HostInfo;
  selfPos: number;
  isHost: boolean;
  slots: (RoomSlot | null)[];
  watchers: number;
  /** 마지막 TIME_LIMIT (초) */
  timeLeft?: number;
  timePlayer?: number;
  /** 재대결 요청을 받았는지 */
  rematch?: boolean;
  /** 마지막 오류(서버 ERROR_MSG 포함) */
  error?: string;
}

export const OBSERVER_POS = 7;

export interface ChatLine {
  /** DUELIST / OBSERVER / SYSTEM / SYSTEM_ERROR / SYSTEM_SHOUT */
  type: number;
  name: string;
  text: string;
}

export class RemoteCore implements ICore {
  readonly mode = 'online' as const;

  private transport: OnlineTransport;
  private state: DuelState = createState();
  private applied = 0;
  private listeners: { [K in keyof CoreEventMap]?: Array<(v: CoreEventMap[K]) => void> } = {};
  private roomListeners = new Set<(r: RoomState) => void>();
  private rawListeners = new Set<(proto: number, len: number, body: Uint8Array) => void>();
  private rpsListeners = new Set<() => void>();
  private orderListeners = new Set<() => void>();
  /** 구독 전에 도착한 요청을 잃지 않도록 보관(늦게 붙는 보드 UI 대비) */
  private rpsPending = false;
  private orderPending = false;
  private chatListeners = new Set<(line: ChatLine) => void>();
  private pending: { type: number; data: Uint8Array } | null = null;
  /** 마지막으로 **상대**에게 간 프롬프트의 자리(UI 에 "상대 차례" 표시) */
  private waiting: number | null = null;
  /** 코어 플레이어 번호(0/1) — MSG_START 의 playertype 으로 확정된다. 모르면 7. */
  private self = OBSERVER_POS;
  /** 필드 카드의 현재 공수/엑시즈 소재(MSG_UPDATE_CARD) — 보드 배지용 */
  private statsMap = new Map<string, { atk: number; def: number; overlays: number; counters: number }>();
  private ended = false;
  private disposed = false;

  private room: RoomState = {
    status: 'idle',
    selfPos: OBSERVER_POS,
    isHost: false,
    slots: [],
    watchers: 0,
  };

  private readonly opts: RemoteOptions;
  private deck: RemoteDeck;
  private replay: Uint8Array | null = null;
  private readonly needHandler = (p: { proto: number; data: Uint8Array }) => this.onPacket(p.proto, p.data);
  private readonly stateHandler = (s: TransportState) => this.onTransportState(s);

  private constructor(opts: RemoteOptions, deck: RemoteDeck) {
    this.opts = opts;
    this.deck = deck;
    this.transport = new OnlineTransport(opts.url, {
      socketFactory: opts.socketFactory,
      maxQueue: opts.maxQueue ?? 64,
    });
    this.transport.onPacket(this.needHandler);
    this.transport.onState(this.stateHandler);
    this.transport.onError((m) => this.fail(m));
  }

  /** 연결을 만들고 자동으로 PLAYER_INFO → (CREATE|JOIN)_GAME 을 보낸다. */
  static connect(opts: RemoteOptions): RemoteCore {
    const core = new RemoteCore(opts, {
      main: [...opts.deck.main],
      extra: [...opts.deck.extra],
      side: [...opts.deck.side],
    });
    core.open();
    return core;
  }

  // ── ICore ──────────────────────────────────────────────
  get length(): number {
    return this.applied;
  }

  get cursor(): number {
    return this.applied;
  }

  get snapshot(): DuelState {
    return this.state;
  }

  get roomState(): RoomState {
    return this.room;
  }

  get pendingRequest(): { kind: string; type: number; payload: Uint8Array } | null {
    return this.pending ? { kind: String(this.pending.type), type: this.pending.type, payload: this.pending.data } : null;
  }

  /** 캡처된 리플레이 원본(STOC_REPLAY). 없으면 null. (복사본 — 여러 번 저장 가능) */
  takeReplay(): Uint8Array | null {
    return this.replay ? this.replay.slice() : null;
  }

  on<K extends keyof CoreEventMap>(ev: K, cb: (v: CoreEventMap[K]) => void): () => void {
    const arr = (this.listeners[ev] ??= [] as never) as Array<(v: CoreEventMap[K]) => void>;
    arr.push(cb);
    return () => {
      const i = arr.indexOf(cb);
      if (i >= 0) arr.splice(i, 1);
    };
  }

  onRoom(cb: (r: RoomState) => void): () => void {
    this.roomListeners.add(cb);
    cb(this.room);
    return () => this.roomListeners.delete(cb);
  }

  /** 진단: 수신 패킷 원장(옵코드:길이) */
  onRaw(cb: (proto: number, len: number, body: Uint8Array) => void): () => void {
    this.rawListeners.add(cb);
    return () => this.rawListeners.delete(cb);
  }

  get hasRpsRequest(): boolean {
    return this.rpsPending;
  }

  get hasOrderRequest(): boolean {
    return this.orderPending;
  }

  /** 상대가 선택 중이면 그 자리(0/1), 아니면 null */
  get waitingFor(): number | null {
    return this.waiting;
  }

  /** 코어 플레이어 번호(0/1) — MSG_START 전에는 7(미확정) */
  get selfIndex(): number {
    return this.self;
  }

  /** 보드 배지용 — 존 키(`m0-1`) → 현재 공수/소재 */
  get stats(): Map<string, { atk: number; def: number; overlays: number; counters: number }> {
    return this.statsMap;
  }

  /** 가위바위보 요청(STOC_SELECT_HAND) */
  onRps(cb: () => void): () => void {
    this.rpsListeners.add(cb);
    if (this.rpsPending) queueMicrotask(cb);
    return () => this.rpsListeners.delete(cb);
  }

  /** 선공/후공 선택 요청(STOC_SELECT_TP) */
  onOrder(cb: () => void): () => void {
    this.orderListeners.add(cb);
    if (this.orderPending) queueMicrotask(cb);
    return () => this.orderListeners.delete(cb);
  }

  onChat(cb: (line: ChatLine) => void): () => void {
    this.chatListeners.add(cb);
    return () => this.chatListeners.delete(cb);
  }

  /** 현재 제출할 덱(사이드 교환·재접속에 그대로 쓴다) */
  get currentDeck(): RemoteDeck {
    return { main: [...this.deck.main], extra: [...this.deck.extra], side: [...this.deck.side] };
  }

  /**
   * 재접속 — **동결된 G1 덱**으로 같은 방에 다시 들어간다(neos 분석의 세션 복원 규칙).
   * 사이드 중 끊겨도 덱은 바뀌지 않는다(서버가 다시 요구하면 submitSide 로 제출).
   */
  reconnect(): void {
    if (this.disposed) return;
    this.ended = false;
    this.pending = null;
    this.transport.close();
    this.transport = new OnlineTransport(this.opts.url, {
      socketFactory: this.opts.socketFactory,
      maxQueue: this.opts.maxQueue ?? 64,
    });
    this.transport.onPacket(this.needHandler);
    this.transport.onState(this.stateHandler);
    this.transport.onError((m) => this.fail(m));
    this.setRoom({ status: 'connecting', error: undefined });
    this.open();
  }

  /** 온라인은 되감기 없음 */
  seek(): void {
    /* no-op */
  }

  step(): void {
    /* 서버가 밀어준다 */
  }

  // ── 방 동작 ─────────────────────────────────────────────
  /** 덱(사이드 포함) 제출 + 준비. 서버는 이 순서를 기대한다. */
  ready(deck?: RemoteDeck): void {
    if (deck) this.deck = { main: [...deck.main], extra: [...deck.extra], side: [...deck.side] };
    this.sendDeck();
    this.send(CTOS.HS_READY);
  }

  notReady(): void {
    this.send(CTOS.HS_NOTREADY);
  }

  toDuelist(): void {
    this.send(CTOS.HS_TODUELIST);
  }

  toObserver(): void {
    this.send(CTOS.HS_TOOBSERVER);
  }

  startDuel(): void {
    this.send(CTOS.HS_START);
  }

  /** 사이드 교환 제출 — 덱을 바꿨으면 그 덱으로 UPDATE_DECK + HS_READY. */
  submitSide(side: RemoteDeck): void {
    this.deck = { main: [...side.main], extra: [...side.extra], side: [...side.side] };
    this.sendDeck();
    this.send(CTOS.HS_READY);
  }

  /** 가위바위보 결과(1=가위, 2=바위, 3=보 — EDOPro 규약) */
  rps(choice: number): void {
    this.rpsPending = false;
    this.send(CTOS.HAND_RESULT, handResult(choice));
  }

  /** 선공/후공 선택 */
  goFirst(first: boolean): void {
    this.orderPending = false;
    this.send(CTOS.TP_RESULT, tpResult(first ? 1 : 0));
  }

  say(text: string): void {
    this.send(CTOS.CHAT, encodeChat(text));
  }

  surrender(): void {
    this.send(CTOS.SURRENDER);
  }

  /** 매치 종료 후 재대결 응답 */
  rematch(yes: boolean): void {
    this.send(CTOS.REMATCH_RESPONSE, rematchResponse(yes));
    this.setRoom({ rematch: false });
  }

  respond(data: Uint8Array): void {
    if (this.ended || this.disposed) return;
    this.pending = null;
    this.send(CTOS.RESPONSE, data);
  }

  leave(): void {
    this.send(CTOS.LEAVE_GAME);
    this.transport.close();
    this.setRoom({ status: 'closed' });
  }

  dispose(): void {
    this.disposed = true;
    this.listeners = {};
    this.roomListeners.clear();
    this.transport.close();
  }

  // ── 내부 ───────────────────────────────────────────────
  private open(): void {
    this.setRoom({ status: 'connecting', slots: [], selfPos: OBSERVER_POS, watchers: 0, error: undefined });
    this.transport.connect();
    // open 되면 transport 가 큐를 비운다 → 여기서 미리 쌓아둔다
    const version = this.opts.version ?? 0x1362;
    this.send(CTOS.PLAYER_INFO, playerInfo(this.opts.name));
    if (this.opts.create) {
      this.send(
        CTOS.CREATE_GAME,
        createGame({
          host: this.opts.create.host,
          name: this.opts.create.name ?? this.opts.name,
          password: this.opts.create.password ?? '',
          notes: this.opts.create.notes ?? '',
        }),
      );
    } else {
      this.send(
        CTOS.JOIN_GAME,
        joinGame({
          version,
          gameId: this.opts.gameId ?? 0,
          password: this.opts.password ?? '',
          version2: this.opts.version2 ?? { client: { major: 41, minor: 0 }, core: { major: 11, minor: 0 } },
        }),
      );
    }
  }

  private send(proto: number, payload?: Uint8Array): void {
    if (this.disposed) return;
    this.transport.send(proto, payload);
  }

  private sendDeck(): void {
    this.send(CTOS.UPDATE_DECK, updateDeck(this.deck.main, this.deck.extra, this.deck.side));
  }

  private onTransportState(state: TransportState): void {
    if (state === 'closed' && this.room.status !== 'closed') this.setRoom({ status: 'closed' });
    if (state === 'error') this.fail('연결 오류');
  }

  private onPacket(proto: number, body: Uint8Array): void {
    for (const cb of this.rawListeners) cb(proto, body.length, body);
    try {
      switch (proto) {
        case STOC.JOIN_GAME: {
          const { host } = parseJoinGame(body);
          this.setRoom({
            status: 'lobby',
            host,
            slots: Array.from({ length: host.team1 + host.team2 }, () => null),
          });
          break;
        }
        case STOC.CREATE_GAME: {
          parseCreateGame(body);
          break;
        }
        case STOC.TYPE_CHANGE: {
          const { pos, isHost } = parseTypeChange(body);
          this.transport.setLocalPlayer(pos);
          this.setRoom({ selfPos: pos, isHost });
          break;
        }
        case STOC.HS_PLAYER_ENTER: {
          const { name, pos } = parseHsPlayerEnter(body);
          const slots = [...this.room.slots];
          if (pos < slots.length) slots[pos] = { name, ready: false };
          this.setRoom({ slots });
          break;
        }
        case STOC.HS_PLAYER_CHANGE: {
          const { pos, state } = parseHsPlayerChange(body);
          const slots = [...this.room.slots];
          if (pos >= slots.length) break;
          if (state < 8) {
            const prev = slots[pos];
            slots[pos] = null;
            if (state < slots.length) slots[state] = prev ? { ...prev, ready: false } : null;
          } else if (state === PLAYERCHANGE.READY || state === PLAYERCHANGE.NOTREADY) {
            const s = slots[pos];
            if (s) slots[pos] = { ...s, ready: state === PLAYERCHANGE.READY };
          } else if (state === PLAYERCHANGE.LEAVE || state === PLAYERCHANGE.OBSERVE) {
            slots[pos] = null;
          }
          this.setRoom({ slots });
          break;
        }
        case STOC.HS_WATCH_CHANGE: {
          this.setRoom({ watchers: parseHsWatchChange(body).count });
          break;
        }
        case STOC.CHAT: {
          const c = parseChat(body);
          this.emitChat({ type: 0, name: this.room.slots[c.player]?.name ?? '', text: c.text });
          break;
        }
        case STOC.CHAT_2: {
          const c = parseChat2(body);
          this.emitChat({ type: c.type, name: c.clientName, text: c.text });
          break;
        }
        case STOC.DUEL_START: {
          this.setRoom({ status: 'duel' });
          break;
        }
        case STOC.SELECT_HAND: {
          this.rpsPending = true;
          for (const cb of this.rpsListeners) cb();
          break;
        }
        case STOC.SELECT_TP: {
          this.orderPending = true;
          for (const cb of this.orderListeners) cb();
          break;
        }
        case STOC.CHANGE_SIDE: {
          this.setRoom({ status: 'siding' });
          break;
        }
        case STOC.WAITING_SIDE: {
          this.setRoom({ status: 'lobby' });
          break;
        }
        case STOC.TIME_LIMIT: {
          // transport 가 내 자리(TYPE_CHANGE 로 지정)면 **도착 즉시** 이미 확인을 보냈다.
          // 여기서는 UI 용 값만 보관한다(중복 전송 금지).
          const t = parseTimeLimit(body);
          this.setRoom({ timeLeft: t.leftTime, timePlayer: t.player });
          break;
        }
        case STOC.REPLAY: {
          this.replay = body.slice();
          break;
        }
        case STOC.ERROR_MSG: {
          const e = parseErrorMsg(body);
          this.fail(`${errorTypeName(e.type)}${e.joinError !== undefined ? ` code=${e.joinError}` : ''}`);
          break;
        }
        case STOC.GAME_MSG: {
          this.handleGameMsg(body);
          break;
        }
        case STOC.DUEL_END: {
          this.setRoom({ status: 'closed' });
          break;
        }
        case STOC.WAITING_REMATCH: {
          this.setRoom({ status: 'lobby' });
          break;
        }
        case STOC.REMATCH: {
          // 매치가 끝나고 서버가 재대결 여부를 묻는다
          this.setRoom({ status: 'lobby', rematch: true });
          break;
        }
        default:
          break;
      }
    } catch (err) {
      this.fail(err instanceof Error ? err.message : String(err));
    }
  }

  private handleGameMsg(body: Uint8Array): void {
    const packets = splitGameMessages(body, 'auto');
    let got = false;
    for (const p of packets) {
      this.applied++;
      got = true;
      applyPacket(this.state, p);
      if (p.message === MSG.UPDATE_CARD) this.updateCardStats(p.data);
      if (p.message === MSG.MOVE || p.message === MSG.SET) this.clearMovedStats(p);
      if (p.message === MSG.SUMMONING || p.message === MSG.SPSUMMONING) this.clearZoneStat(p.data);
      if (p.message === MSG.START) {
        // playertype: 이 스트림 기준 코어 플레이어(0/1), 상위 니블이면 관전
        const pt = p.data[0] ?? 0;
        this.self = (pt & 0xf0) !== 0 ? OBSERVER_POS : pt & 1;
        // 새 듀얼이므로 이전 대기/종료 상태를 버린다(재대결 대비)
        this.pending = null;
        this.waiting = null;
        this.ended = false;
        this.statsMap.clear();
      }
      if (NEED_TYPES.has(p.message)) {
        // EDOPro 계열 서버는 **양쪽 클라이언트에 같은 선택 메시지**를 보낸다.
        // 응답은 그 메시지의 주인만 해야 하므로, 내 자리 프롬프트만 띄운다.
        const prompt = decodePrompt(p.message, p.data);
        const mine = prompt !== null && (this.self === 0 || this.self === 1) && prompt.player === this.self;
        if (mine) {
          this.pending = { type: p.message, data: p.data };
          this.waiting = null;
        } else if (prompt) {
          this.waiting = prompt.player;
        }
      }
      if (p.message === MSG.WIN) {
        this.ended = true;
        this.pending = null;
        this.waiting = null;
        this.emit('state', this.state);
        this.emit('end', { winner: this.state.winner, reason: this.state.winReason });
        return;
      }
    }
    if (!got) return;
    this.emit('state', this.state);
    if (this.pending) {
      this.emit('need', { kind: String(this.pending.type), type: this.pending.type, payload: this.pending.data });
    }
  }

  /** `MSG_UPDATE_CARD` — u8 ctrl · u8 loc · u8 seq · [u16 size][u32 flag][value]… */
  private updateCardStats(d: Uint8Array): void {
    if (d.length < 3 + 6) return;
    const key = this.zoneKey(d[0]!, d[1]!, d[2]!);
    if (!key) return;
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    let atk: number | undefined;
    let def: number | undefined;
    let overlays: number | undefined;
    let o = 3;
    while (o + 6 <= d.length) {
      const size = dv.getUint16(o, true);
      if (!size) break;
      const flag = dv.getUint32(o + 2, true);
      if (flag === 0x100) atk = dv.getInt32(o + 6, true);
      else if (flag === 0x200) def = dv.getInt32(o + 6, true);
      else if (flag === 0x10000) overlays = dv.getUint32(o + 6, true);
      o += 2 + size;
    }
    if (atk === undefined && def === undefined && overlays === undefined) return;
    const cur = this.statsMap.get(key) ?? { atk: 0, def: 0, overlays: 0, counters: 0 };
    if (atk !== undefined) cur.atk = atk;
    if (def !== undefined) cur.def = def;
    if (overlays !== undefined) cur.overlays = overlays;
    this.statsMap.set(key, cur);
  }

  private zoneKey(ctrl: number, loc: number, seq: number): string | null {
    if (loc & 0x04) return `m${ctrl & 1}-${seq}`;
    if (loc & 0x08) return `s${ctrl & 1}-${seq}`;
    return null;
  }

  /** 이동/세트 — 목적지·출발지의 배지를 지운다(다음 UPDATE_CARD 가 다시 채운다) */
  private clearMovedStats(p: { message: number; data: Uint8Array }): void {
    const d = p.data;
    if (p.message === MSG.SET) {
      const k = this.zoneKey(d[4] ?? 0, d[5] ?? 0, d[6] ?? 0);
      if (k) this.statsMap.delete(k);
      return;
    }
    const f = this.zoneKey(d[4] ?? 0, d[5] ?? 0, d[6] ?? 0);
    const t = this.zoneKey(d[14] ?? 0, d[15] ?? 0, d[16] ?? 0);
    if (f) this.statsMap.delete(f);
    if (t) this.statsMap.delete(t);
  }

  private clearZoneStat(d: Uint8Array): void {
    const k = this.zoneKey(d[4] ?? 0, d[5] ?? 0, d[6] ?? 0);
    if (k) this.statsMap.delete(k);
  }

  private setRoom(patch: Partial<RoomState>): void {
    this.room = { ...this.room, ...patch };
    for (const cb of this.roomListeners) cb(this.room);
  }

  private emitChat(line: ChatLine): void {
    for (const cb of this.chatListeners) cb(line);
  }

  private fail(message: string): void {
    if (this.disposed) return;
    this.setRoom({ status: 'error', error: message });
    this.emit('error', { message });
  }

  private emit<K extends keyof CoreEventMap>(ev: K, v: CoreEventMap[K]): void {
    const arr = this.listeners[ev];
    if (arr) for (const cb of arr) cb(v);
  }
}

/** `NAME_UNITS` 재노출(테스트/UI 공용) */
export { NAME_UNITS };









