/**
 * YGOPro 패킷 프레이밍.
 *
 * 와이어 형식(원본 `gframe/netserver.h`, `duelclient.cpp`):
 *   `[u16LE length][u8 opcode][payload]` — length = 1(옵코드) + payload 길이
 *
 * 주의: **WebSocket 메시지 경계 ≠ 패킷 경계**.
 *   한 WS 메시지에 여러 패킷이 붙어 오거나(붙은 패킷), 패킷이 잘려 올 수 있다(반패킷).
 *   `YgoProFramer` 가 그 둘을 모두 처리한다.
 *
 * 한계: 1회 WS 메시지 2MiB 상한(브라우저 측 보호). 누적 큐 상한은 두지 않는다.
 */

import { ProtoError } from './binary.ts';

/** 브라우저가 받아들이는 1회 메시지 상한 */
export const MAX_WS_MESSAGE = 2 * 1024 * 1024;
/** 헤더(길이 2 + 옵코드 1) */
export const PACKET_HEADER = 3;

export interface YgoProPacket {
  /** 옵코드 (`CTOS.*` / `STOC.*`) */
  proto: number;
  /** 옵코드 **뒤**의 본문 */
  data: Uint8Array;
}

/** 패킷 1개를 와이어 바이트로 만든다. */
export function encodePacket(proto: number, data: Uint8Array = new Uint8Array(0)): Uint8Array {
  const len = data.length + 1;
  if (len > 0xffff) throw new ProtoError(`packet too large: ${len}B`);
  const out = new Uint8Array(len + 2);
  out[0] = len & 0xff;
  out[1] = (len >>> 8) & 0xff;
  out[2] = proto & 0xff;
  out.set(data, 3);
  return out;
}

/** 완전한 패킷 묶음을 만든다(디버그·테스트용). */
export function encodePackets(packets: readonly YgoProPacket[]): Uint8Array {
  const parts = packets.map((p) => encodePacket(p.proto, p.data));
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * 스트림 재조립기.
 * `push()` 에 WS 메시지 조각을 넣으면 **완성된 패킷만** 돌려주고, 남은 반패킷은 보관한다.
 */
export class YgoProFramer {
  private pending = new Uint8Array(0);

  get pendingBytes(): number {
    return this.pending.length;
  }

  reset(): void {
    this.pending = new Uint8Array(0);
  }

  push(chunk: ArrayBuffer | Uint8Array): YgoProPacket[] {
    const incoming = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    if (incoming.length > MAX_WS_MESSAGE) {
      throw new ProtoError(`ws message too large: ${incoming.length}B`);
    }

    const data =
      this.pending.length === 0 ? incoming : concat(this.pending, incoming);
    const packets: YgoProPacket[] = [];
    let at = 0;

    while (data.length - at >= PACKET_HEADER) {
      const len = data[at]! | (data[at + 1]! << 8);
      if (len < 1) throw new ProtoError(`invalid packet length 0 at ${at}`);
      const total = len + 2;
      if (data.length - at < total) break;
      packets.push({
        proto: data[at + 2]!,
        data: data.subarray(at + 3, at + total),
      });
      at += total;
    }

    this.pending = at === data.length ? new Uint8Array(0) : data.slice(at);
    return packets;
  }
}

/** 완전한 바이트열을 패킷 배열로(잔여가 있으면 오류). */
export function decodePackets(bytes: Uint8Array): YgoProPacket[] {
  const framer = new YgoProFramer();
  const packets = framer.push(bytes);
  if (framer.pendingBytes !== 0) {
    throw new ProtoError(`incomplete packet: ${framer.pendingBytes}B pending`);
  }
  return packets;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
