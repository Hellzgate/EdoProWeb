/**
 * 온라인 전송 계층 — WebSocket + 프레이밍 + 송신 큐.
 *
 * 책임만 지킨다(게임 로직·UI 없음):
 *   · 연결 상태(idle → connecting → open → closed/error)
 *   · 패킷 재조립(`YgoProFramer`)
 *   · open 전 `send()` 큐잉
 *   · `STOC_TIME_LIMIT` 자동 확인(`CTOS_TIME_CONFIRM`) — 원본 `duelclient.cpp` 와 동일 규칙
 *
 * 테스트는 `WebSocketLike` 를 가짜로 넣어 브라우저 없이 돌린다.
 */

import { CTOS, STOC } from './opcodes.ts';
import { YgoProFramer, encodePacket, type YgoProPacket } from './packets.ts';
import { parseTimeLimit } from './serverPackets.ts';

export type TransportState = 'idle' | 'connecting' | 'open' | 'closed' | 'error';

/** 브라우저 WebSocket 과 테스트용 가짜 소켓의 공통 부분 */
export interface WebSocketLike {
  binaryType: string;
  readyState: number;
  send(data: ArrayBuffer | ArrayBufferView | string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (ev: unknown) => void): void;
}

export type SocketFactory = (url: string) => WebSocketLike;

export interface TransportOptions {
  socketFactory?: SocketFactory;
  /** 내 자리(0/1) — 지정하면 TIME_LIMIT 자동 확인을 켠다 */
  localPlayer?: number;
  /** open 전에 보낸 패킷을 몇 개까지 들고 있을지(기본 64) */
  maxQueue?: number;
}

const READY_OPEN = 1;

export class OnlineTransport {
  readonly url: string;

  private socket: WebSocketLike | null = null;
  private readonly framer = new YgoProFramer();
  private readonly queue: Uint8Array[] = [];
  private readonly packetHandlers = new Set<(p: YgoProPacket) => void>();
  private readonly stateHandlers = new Set<(s: TransportState, detail?: string) => void>();
  private readonly errorHandlers = new Set<(message: string) => void>();

  private _state: TransportState = 'idle';
  private localPlayer: number | undefined;
  private readonly maxQueue: number;

  constructor(url: string, opts: TransportOptions = {}) {
    this.url = url;
    this.localPlayer = opts.localPlayer;
    this.maxQueue = opts.maxQueue ?? 64;
    this.factory = opts.socketFactory ?? defaultFactory;
  }

  private readonly factory: SocketFactory;

  get state(): TransportState {
    return this._state;
  }

  get pendingPackets(): number {
    return this.framer.pendingBytes;
  }

  get queued(): number {
    return this.queue.length;
  }

  onPacket(cb: (p: YgoProPacket) => void): () => void {
    this.packetHandlers.add(cb);
    return () => this.packetHandlers.delete(cb);
  }

  onState(cb: (s: TransportState, detail?: string) => void): () => void {
    this.stateHandlers.add(cb);
    return () => this.stateHandlers.delete(cb);
  }

  onError(cb: (message: string) => void): () => void {
    this.errorHandlers.add(cb);
    return () => this.errorHandlers.delete(cb);
  }

  /** 내 자리 지정(로그인 후 `STOC_TYPE_CHANGE` 로 알게 되면 호출). */
  setLocalPlayer(index: number | undefined): void {
    this.localPlayer = index;
  }

  connect(): void {
    if (this._state === 'connecting' || this._state === 'open') return;
    this.setState('connecting');
    try {
      const ws = this.factory(this.url);
      ws.binaryType = 'arraybuffer';
      this.socket = ws;

      ws.addEventListener('open', () => {
        this.setState('open');
        this.flush();
      });
      ws.addEventListener('message', (ev) => this.onMessage(ev));
      ws.addEventListener('close', (ev) => {
        const e = ev as { code?: number; reason?: string };
        this.setState('closed', `${e.code ?? 0} ${e.reason ?? ''}`.trim());
      });
      ws.addEventListener('error', () => {
        this.setState('error');
        this.emitError('WebSocket error');
      });
    } catch (err) {
      this.setState('error', String(err));
      this.emitError(err instanceof Error ? err.message : String(err));
    }
  }

  /** 패킷 1개 전송(open 전이면 큐에 쌓는다). */
  send(proto: number, payload: Uint8Array = new Uint8Array(0)): void {
    const bytes = encodePacket(proto, payload);
    if (this._state === 'open' && this.socket && this.socket.readyState === READY_OPEN) {
      this.socket.send(bytes);
      return;
    }
    if (this.queue.length >= this.maxQueue) {
      this.emitError(`send queue full (${this.maxQueue})`);
      return;
    }
    this.queue.push(bytes);
  }

  close(code = 1000, reason = ''): void {
    this.queue.length = 0;
    try {
      this.socket?.close(code, reason);
    } catch {
      /* 이미 닫힘 */
    }
    this.socket = null;
    this.setState('closed', 'manual');
  }

  private onMessage(ev: unknown): void {
    const data = (ev as { data?: unknown }).data;
    let chunk: Uint8Array;
    if (data instanceof ArrayBuffer) chunk = new Uint8Array(data);
    else if (data instanceof Uint8Array) chunk = data;
    else {
      // Blob/문자열은 이 프로토콜에서 오지 않는다 — 조용히 무시하지 않고 알린다
      this.emitError(`unexpected ws payload: ${Object.prototype.toString.call(data)}`);
      return;
    }

    let packets: YgoProPacket[];
    try {
      packets = this.framer.push(chunk);
    } catch (err) {
      this.emitError(err instanceof Error ? err.message : String(err));
      this.setState('error');
      return;
    }

    for (const packet of packets) {
      if (this.shouldConfirmTime(packet)) {
        this.send(CTOS.TIME_CONFIRM);
      }
      for (const cb of this.packetHandlers) cb(packet);
    }
  }

  /** 원본 규칙: TIME_LIMIT 의 player 가 나면 즉시 확인 패킷을 보낸다. */
  private shouldConfirmTime(packet: YgoProPacket): boolean {
    if (packet.proto !== STOC.TIME_LIMIT) return false;
    if (this.localPlayer === undefined) return false;
    try {
      return parseTimeLimit(packet.data).player === this.localPlayer;
    } catch {
      return false;
    }
  }

  private flush(): void {
    const ws = this.socket;
    if (!ws) return;
    while (this.queue.length > 0) {
      const bytes = this.queue.shift()!;
      ws.send(bytes);
    }
  }

  private setState(next: TransportState, detail?: string): void {
    if (this._state === next) return;
    this._state = next;
    for (const cb of this.stateHandlers) cb(next, detail);
  }

  private emitError(message: string): void {
    for (const cb of this.errorHandlers) cb(message);
  }
}

function defaultFactory(url: string): WebSocketLike {
  return new WebSocket(url) as unknown as WebSocketLike;
}
