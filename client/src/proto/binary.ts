/**
 * 바이너리 읽기/쓰기 — 리틀엔디언 고정, 경계 검사 포함.
 *
 * 원본(C++)은 구조체를 `memcpy` 로 그대로 주고받는다(`BufferIO::getStruct`).
 * C 규칙상 **패딩 바이트가 실제 전송에 포함**되므로, 여기서도 오프셋을 명시해 읽고 쓴다.
 * (예: `HostInfo` 의 `uint8_t` 5개 뒤 3바이트 패딩 — `hostInfo.ts` 참고)
 */

export class ProtoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProtoError';
  }
}

/** 바이트 배열 위를 앞으로만 이동하는 리더 */
export class Reader {
  readonly bytes: Uint8Array;
  pos = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  get remaining(): number {
    return this.bytes.length - this.pos;
  }

  private need(n: number): void {
    if (this.pos + n > this.bytes.length) {
      throw new ProtoError(`EOF: need ${n}B at ${this.pos}, have ${this.remaining}B`);
    }
  }

  u8(): number {
    this.need(1);
    return this.bytes[this.pos++]!;
  }

  u16(): number {
    this.need(2);
    const p = this.pos;
    this.pos += 2;
    return this.bytes[p]! | (this.bytes[p + 1]! << 8);
  }

  u32(): number {
    this.need(4);
    const p = this.pos;
    this.pos += 4;
    return (
      this.bytes[p]! |
      (this.bytes[p + 1]! << 8) |
      (this.bytes[p + 2]! << 16) |
      (this.bytes[p + 3]! << 24)
    ) >>> 0;
  }

  i32(): number {
    return this.u32() | 0;
  }

  /** 원본 `uint16_t name[20]` 등 — NUL 앞까지 UTF-16LE 로 읽는다. */
  utf16(units: number): string {
    this.need(units * 2);
    let out = '';
    for (let i = 0; i < units; i++) {
      const cu = this.bytes[this.pos]! | (this.bytes[this.pos + 1]! << 8);
      this.pos += 2;
      if (cu === 0) {
        // 남은 단위는 건너뛴다(고정 길이 필드)
        this.pos += (units - i - 1) * 2;
        break;
      }
      out += String.fromCharCode(cu);
    }
    return out;
  }

  take(n: number): Uint8Array {
    this.need(n);
    const out = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  skip(n: number): void {
    this.need(n);
    this.pos += n;
  }
}

/** 필요할 때만 늘어나는 라이터 */
export class Writer {
  private buf: Uint8Array;
  private len = 0;

  constructor(capacity = 64) {
    this.buf = new Uint8Array(capacity);
  }

  get length(): number {
    return this.len;
  }

  private ensure(n: number): void {
    if (this.len + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.len + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  u8(v: number): this {
    this.ensure(1);
    this.buf[this.len++] = v & 0xff;
    return this;
  }

  u16(v: number): this {
    this.ensure(2);
    this.buf[this.len++] = v & 0xff;
    this.buf[this.len++] = (v >>> 8) & 0xff;
    return this;
  }

  u32(v: number): this {
    this.ensure(4);
    this.buf[this.len++] = v & 0xff;
    this.buf[this.len++] = (v >>> 8) & 0xff;
    this.buf[this.len++] = (v >>> 16) & 0xff;
    this.buf[this.len++] = (v >>> 24) & 0xff;
    return this;
  }

  i32(v: number): this {
    return this.u32(v >>> 0);
  }

  bytes(src: Uint8Array): this {
    this.ensure(src.length);
    this.buf.set(src, this.len);
    this.len += src.length;
    return this;
  }

  pad(n: number, fill = 0): this {
    this.ensure(n);
    for (let i = 0; i < n; i++) this.buf[this.len++] = fill;
    return this;
  }

  /**
   * 고정 길이 UTF-16 필드. 원본 `BufferIO::EncodeUTF16` 과 같은 규칙:
   * 최대 `units-1` 코드유닛 + NUL, 나머지는 0.
   */
  utf16Fixed(text: string, units: number): this {
    const max = Math.max(0, units - 1);
    let written = 0;
    for (let i = 0; i < text.length && written < max; i++) {
      this.u16(text.charCodeAt(i));
      written++;
    }
    this.u16(0);
    written++;
    for (let i = written; i < units; i++) this.u16(0);
    return this;
  }

  toBytes(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}
