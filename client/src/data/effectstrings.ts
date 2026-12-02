/**
 * 효과 문구(desc) 해석 — `aux.Stringid(code, i)` 가 만드는 64비트 값의 정본 표.
 *
 * ocgcore 는 효과 선택 메시지의 `desc` 를 `(code << 4) | index` 로 보낸다.
 * 문구 자체는 카드 DB(`texts.str1..str16`)에만 있고 ocgcore 는 보내지 않는다.
 * 그래서 `public/data/effectstrings.json`(cdb 에서 추출) 을 한 번 받아 캐시한다.
 *
 * 파일 없음/로드 실패는 **치명적이지 않다** — 카드 이름으로 폴백한다.
 */

type Entry = Record<string, string>;

let table: Record<string, Entry> | null = null;
let pending: Promise<void> | null = null;

export function loadEffectStrings(): Promise<void> {
  if (table) return Promise.resolve();
  if (pending) return pending;
  pending = (async () => {
    try {
      const res = await fetch('/data/effectstrings.json');
      if (!res.ok) return;
      table = (await res.json()) as Record<string, Entry>;
    } catch {
      /* 문구 없이 진행 */
    } finally {
      pending = null;
    }
  })();
  return pending;
}

export const effectStringsReady = (): boolean => table !== null;

/** desc(64비트) → 문구. 없으면 null. */
export function effectText(desc: bigint | number): string | null {
  const d = typeof desc === 'bigint' ? desc : BigInt(Math.trunc(desc));
  if (d < 10000n) return null;
  const code = Number(d >> 4n);
  const idx = Number(d & 15n);
  const card = table?.[String(code)];
  return card?.[String(idx)] ?? null;
}

/** 카드 코드로 문구를 찾는다(desc 에 코드가 없을 때 보조). */
export function effectTextFor(code: number, index: number): string | null {
  return table?.[String(code)]?.[String(index)] ?? null;
}
