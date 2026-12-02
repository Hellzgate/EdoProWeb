/**
 * 전송 계층 테스트 — 가짜 소켓으로 브라우저 없이 검증한다.
 * 확인: 송신 큐 · 프레이밍 · TIME_CONFIRM 자동 응답 · 상태 전이 · 오류 처리.
 */
import { describe, expect, it } from 'vitest';

import { CTOS, STOC } from '../src/proto/opcodes.ts';
import { encodePacket } from '../src/proto/packets.ts';
import { OnlineTransport, type WebSocketLike } from '../src/proto/transport.ts';

class FakeSocket implements WebSocketLike {
  binaryType = 'blob';
  readyState = 0;
  readonly sent: Uint8Array[] = [];
  closed = false;
  private listeners = new Map<string, ((ev: unknown) => void)[]>();

  constructor(readonly url: string) {}

  send(data: ArrayBuffer | ArrayBufferView | string): void {
    if (typeof data === 'string') throw new Error('string send not allowed');
    const view = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    this.sent.push(new Uint8Array(view));
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.emit('close', { code: 1000, reason: '' });
  }

  addEventListener(type: string, cb: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }

  emit(type: string, ev: unknown): void {
    for (const cb of this.listeners.get(type) ?? []) cb(ev);
  }

  open(): void {
    this.readyState = 1;
    this.emit('open', {});
  }

  deliver(bytes: Uint8Array): void {
    this.emit('message', { data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });
  }
}

function setup(localPlayer?: number) {
  const sockets: FakeSocket[] = [];
  const t = new OnlineTransport('wss://example.invalid/neos', {
    socketFactory: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    localPlayer,
  });
  return { t, sockets };
}

describe('OnlineTransport', () => {
  it('open 전 송신은 큐에 쌓이고 open 에서 순서대로 나간다', () => {
    const { t, sockets } = setup();
    t.connect();
    const socket = sockets[0]!;
    expect(t.state).toBe('connecting');

    t.send(CTOS.PLAYER_INFO, new Uint8Array([1]));
    t.send(CTOS.JOIN_GAME, new Uint8Array([2]));
    expect(t.queued).toBe(2);
    expect(socket.sent).toHaveLength(0);

    socket.open();
    expect(t.state).toBe('open');
    expect(socket.sent).toHaveLength(2);
    expect(socket.sent[0]![2]).toBe(CTOS.PLAYER_INFO);
    expect(socket.sent[1]![2]).toBe(CTOS.JOIN_GAME);
    expect(t.queued).toBe(0);
  });

  it('WS 메시지가 쪼개져 와도 패킷 단위로 콜백한다', () => {
    const { t, sockets } = setup();
    t.connect();
    sockets[0]!.open();

    const seen: number[] = [];
    t.onPacket((p) => seen.push(p.proto));

    const a = encodePacket(STOC.DUEL_START, new Uint8Array([1]));
    const b = encodePacket(STOC.DUEL_END, new Uint8Array([2]));
    const all = new Uint8Array([...a, ...b]);
    sockets[0]!.deliver(all.subarray(0, 4));
    sockets[0]!.deliver(all.subarray(4));

    expect(seen).toEqual([STOC.DUEL_START, STOC.DUEL_END]);
    expect(t.pendingPackets).toBe(0);
  });

  it('내 자리의 TIME_LIMIT 에만 TIME_CONFIRM 을 보낸다', () => {
    const { t, sockets } = setup(0);
    t.connect();
    const socket = sockets[0]!;
    socket.open();

    const limit = (player: number) => {
      const p = new Uint8Array([player, 0, 0x2c, 0x01]);
      return encodePacket(STOC.TIME_LIMIT, p);
    };
    socket.deliver(limit(1)); // 상대 → 응답 없음
    expect(socket.sent).toHaveLength(0);

    socket.deliver(limit(0)); // 내 자리 → CTOS_TIME_CONFIRM
    expect(socket.sent).toHaveLength(1);
    expect(socket.sent[0]![2]).toBe(CTOS.TIME_CONFIRM);
    expect(socket.sent[0]![0]).toBe(1); // payload 없음
  });

  it('localPlayer 미지정이면 자동 응답하지 않는다', () => {
    const { t, sockets } = setup();
    t.connect();
    const socket = sockets[0]!;
    socket.open();
    socket.deliver(encodePacket(STOC.TIME_LIMIT, new Uint8Array([0, 0, 0x2c, 0x01])));
    expect(socket.sent).toHaveLength(0);
  });

  it('close 상태 전이와 수동 종료', () => {
    const { t, sockets } = setup();
    t.connect();
    sockets[0]!.open();
    const states: string[] = [];
    t.onState((s) => states.push(s));

    t.close();
    expect(t.state).toBe('closed');
    expect(sockets[0]!.closed).toBe(true);
    expect(states).toContain('closed');
  });

  it('깨진 프레임은 오류 상태로 만든다', () => {
    const { t, sockets } = setup();
    t.connect();
    const socket = sockets[0]!;
    socket.open();
    const errors: string[] = [];
    t.onError((m) => errors.push(m));

    socket.deliver(new Uint8Array([0, 0, 1])); // 길이 0 → 잘못된 패킷
    expect(t.state).toBe('error');
    expect(errors[0]).toContain('invalid packet length');
  });

  it('open 전 큐 상한을 넘으면 오류를 알린다', () => {
    const sockets: FakeSocket[] = [];
    const t = new OnlineTransport('wss://x', {
      socketFactory: (url) => {
        const s = new FakeSocket(url);
        sockets.push(s);
        return s;
      },
      maxQueue: 2,
    });
    const errors: string[] = [];
    t.onError((m) => errors.push(m));
    t.connect();
    t.send(CTOS.CHAT, new Uint8Array([1]));
    t.send(CTOS.CHAT, new Uint8Array([2]));
    t.send(CTOS.CHAT, new Uint8Array([3]));
    expect(t.queued).toBe(2);
    expect(errors[0]).toContain('send queue full');
  });
});
