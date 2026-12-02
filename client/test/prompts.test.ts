import { describe, expect, it } from 'vitest';
import { autoChoice, decodePrompt } from '../src/duel/prompts.ts';
import { MSG } from '../src/engine/msg.ts';

/** 리틀엔디언 writer(테스트 전용) */
class W {
  private a: number[] = [];
  u8(v: number): this { this.a.push(v & 0xff); return this; }
  u16(v: number): this { this.a.push(v & 0xff, (v >> 8) & 0xff); return this; }
  u32(v: number): this { for (let i = 0; i < 4; i++) this.a.push((v >>> (8 * i)) & 0xff); return this; }
  u64(v: bigint): this { for (let i = 0; i < 8; i++) this.a.push(Number((v >> BigInt(8 * i)) & 0xffn)); return this; }
  loc(ctrl: number, loc: number, seq: number, pos: number): this { return this.u8(ctrl).u8(loc).u32(seq).u32(pos); }
  bytes(): Uint8Array { return Uint8Array.from(this.a); }
}

/** loc_info 없는 카드 항목(idle summon 등): code+ctrl+loc+seq = 10B */
const cardNoPos = (w: W, code: number): W => w.u32(code).u8(0).u8(4).u32(0);

/** loc_info 없는 효과 항목(idle/battle activate): code+ctrl+loc+seq+desc+mode = 19B */
const effectNoPos = (w: W, code: number, desc: bigint): W =>
  w.u32(code).u8(0).u8(4).u32(0).u64(desc).u8(1);

/** loc_info 있는 효과 항목(chain): code+ctrl+loc+seq+pos+desc+mode = 23B */
const effectLoc = (w: W, code: number, desc: bigint, seq = 0): W =>
  w.u32(code).loc(0, 4, seq, 0xa).u64(desc).u8(1);

describe('decodePrompt', () => {
  it('SELECT_CHAIN — 두 번째 항목부터도 정렬이 맞는다(loc_info 10B)', () => {
    const desc1 = (12345n << 4n) | 0n;
    const desc2 = (67890n << 4n) | 2n;
    const b = new W()
      .u8(0) // player
      .u8(0) // spe_count
      .u8(0) // forced
      .u32(0).u32(0) // hint timings
      .u32(2);
    effectLoc(b, 12345, desc1, 0);
    effectLoc(b, 67890, desc2, 1);
    const p = decodePrompt(MSG.SELECT_CHAIN, b.bytes());
    expect(p?.kind).toBe('chain');
    if (p?.kind !== 'chain') return;
    expect(p.chains.map((c) => c.code)).toEqual([12345, 67890]);
    expect(p.chains[0]!.desc).toBe(desc1);
    expect(p.chains[1]!.desc).toBe(desc2);
    expect(p.chains[1]!.seq).toBe(1);
    expect(p.chains[1]!.pos).toBe(0xa);
  });

  it('SELECT_IDLECMD — activate 항목은 pos 없이 19B (회귀 방지)', () => {
    const desc = (46986414n << 4n) | 1n;
    const b = new W().u8(0); // player
    b.u32(1); cardNoPos(b, 46986414); // summonable
    b.u32(0); // spsummon
    b.u32(0); // poschange
    b.u32(0); // mset
    b.u32(0); // sset
    b.u32(1); effectNoPos(b, 46986414, desc); // activate
    b.u8(1).u8(1).u8(0); // toBp, toEp, canShuffle
    const p = decodePrompt(MSG.SELECT_IDLECMD, b.bytes());
    expect(p?.kind).toBe('idle');
    if (p?.kind !== 'idle') return;
    expect(p.summon[0]!.code).toBe(46986414);
    expect(p.activate[0]!.desc).toBe(desc);
    expect(p.toBp).toBe(true);
    expect(p.toEp).toBe(true);
  });

  it('SELECT_UNSELECT_CARD 응답은 type=1 고정 (0 은 RETRY)', () => {
    const p = {
      kind: 'unselect' as const,
      player: 0,
      finishable: true,
      cancelable: true,
      select: [{ code: 1, ctrl: 0, loc: 2, seq: 0, pos: 0 }],
      unselect: [],
    };
    expect(Array.from(autoChoice(p))).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
  });
});


