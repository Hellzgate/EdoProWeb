/**
 * 테스트용 가짜 WebSocket — 브라우저 없이 프레이밍/전송/RemoteCore 를 돌린다.
 * 실제 `WebSocket` 과 같은 최소 표면만 구현한다(`addEventListener/send/close`).
 */
import type { WebSocketLike } from '../../src/proto/transport.ts';

export class FakeSocket implements WebSocketLike {
  binaryType = 'blob';
  readyState = 0;
  readonly sent: Uint8Array[] = [];
  closed = false;
  private listeners = new Map<string, ((ev: unknown) => void)[]>();

  constructor(readonly url: string) {}

  send(data: ArrayBuffer | ArrayBufferView | string): void {
    if (typeof data === 'string') throw new Error('string send not allowed');
    const view =
      data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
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
    this.emit('message', {
      data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    });
  }
}
