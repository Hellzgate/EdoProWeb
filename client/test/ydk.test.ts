/**
 * `.ydk` 파서 골든 — 실사용 파일과 같은 마커(#main / #extra / !side)를 고정한다.
 * 회귀 배경: 2026-12-03 "메인/엑스트라 구분이 안 된다" 지적(당시 `#extra`를 주석으로 오인).
 */
import { describe, expect, it } from 'vitest';
import { parseYdkDeck, deckSummary, validateDeck } from '../src/data/ydk.ts';

const SAMPLE = `#created by EDOPro
#main
46986414
46986414
# 카드 이름 주석
89631139
#extra
38033121
!side
83764719
`;

describe('parseYdkDeck', () => {
  it('#main / #extra / !side 를 구분한다', () => {
    const d = parseYdkDeck(SAMPLE);
    expect(d.main).toEqual([46986414, 46986414, 89631139]);
    expect(d.extra).toEqual([38033121]);
    expect(d.side).toEqual([83764719]);
    expect(deckSummary(d)).toBe('메인 3 · 엑스트라 1 · 사이드 1');
  });

  it('구형 파일(!side 만 있는 형식)도 메인으로 읽는다', () => {
    const d = parseYdkDeck('123\n456\n!side\n789\n');
    expect(d.main).toEqual([123, 456]);
    expect(d.extra).toEqual([]);
    expect(d.side).toEqual([789]);
  });

  it('CRLF · 대소문자 · 카드명 주석을 견딘다', () => {
    const d = parseYdkDeck('#MAIN\r\n111\r\n# 카드 이름\r\n#EXTRA\r\n222\r\n!SIDE\r\n333\r\n');
    expect(d.main).toEqual([111]);
    expect(d.extra).toEqual([222]);
    expect(d.side).toEqual([333]);
  });

  it('0/음수/비정수 코드는 버린다', () => {
    const d = parseYdkDeck('0\n-1\n1.5\nabc\n42\n');
    expect(d.main).toEqual([42]);
  });
});

describe('validateDeck', () => {
  it('메인 40~60 · 엑스트라/사이드 15 이하', () => {
    expect(validateDeck({ main: Array(39).fill(1), extra: [], side: [] })).toContain('40장 미만');
    expect(validateDeck({ main: Array(41).fill(1), extra: Array(16).fill(1), side: [] })).toContain('엑스트라');
    expect(validateDeck({ main: Array(41).fill(1), extra: [], side: Array(16).fill(1) })).toContain('사이드');
    expect(validateDeck({ main: Array(41).fill(1), extra: Array(15).fill(1), side: Array(15).fill(1) })).toBeNull();
  });
});
