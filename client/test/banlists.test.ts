/** 금제 파서/해시 골든 — 값이 바뀌면 서버가 방을 거부한다(LFLIST). */
import { describe, expect, it } from 'vitest';
import { parseBanlists, banlistSummary } from '../src/data/banlists.ts';

const SAMPLE = `# comment
!2020.1 OCG
#forbidden
89631139 0
46986414 1
38033121 2
!2020.1 TCG
46986414 0
`;

describe('parseBanlists', () => {
  it('목록을 나누고 해시를 계산한다', () => {
    const lists = parseBanlists(SAMPLE);
    expect(lists).toHaveLength(2);
    expect(lists[0]!.name).toBe('2020.1 OCG');
    expect(lists[0]!.hash).toBeGreaterThan(0);
    // 같은 입력 → 같은 해시(결정적)
    expect(parseBanlists(SAMPLE)[0]!.hash).toBe(lists[0]!.hash);
    // 다른 목록은 다른 해시
    expect(lists[1]!.hash).not.toBe(lists[0]!.hash);
    expect(banlistSummary(lists[0]!)).toBe('금지 1 · 제한 1 · 준제한 1');
  });

  it('$whitelist · BOM · CRLF 를 견딘다', () => {
    const lists = parseBanlists('\uFEFF!WHITE\r\n$whitelist\r\n123 0\r\n');
    expect(lists[0]!.whitelist).toBe(true);
    expect(lists[0]!.limits.get(123)).toBe(0);
  });

  it('금지/제한/준제한 집계', () => {
    const lists = parseBanlists('!A\n1 0\n2 0\n3 1\n4 2\n5 3\n');
    expect(banlistSummary(lists[0]!)).toBe('금지 2 · 제한 1 · 준제한 1');
  });
});
