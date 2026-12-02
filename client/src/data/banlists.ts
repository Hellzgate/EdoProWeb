/**
 * EDOPro `.lflist.conf` 파서 + **서버가 쓰는 해시** 계산.
 *
 * 해시는 `edo9300/edopro` 의 `deck_manager.cpp LoadLFListSingle` 과 같은 방식이다
 * (`HASH_MAGIC ^ salt(code,count)` 누적). 서버는 이 값으로 금제 파일을 식별하고,
 * 클라이언트가 보낸 `HostInfo.lflist` 와 자기 목록을 대조한다.
 *
 * 참고 구현: `edopro_web`(AGPL-3.0) `lib/protocol/banlist.ts` — 로직만 옮기고 타입/주석은 우리 형식.
 */
export interface Banlist {
  name: string;
  hash: number;
  whitelist: boolean;
  /** card code → 허용 매수(0 금지, 1 제한, 2 준제한, 3 무제한 표기 안 함) */
  limits: Map<number, number>;
}

const HASH_MAGIC = 0x7dfcee6a;

function salt(hash: number, code: number, count: number): number {
  // C++ uint32 시프트(5비트 마스크)와 동일하게
  const a = ((code << 18) | (code >>> 14)) >>> 0;
  const b = ((code << (27 + count)) | (code >>> (5 - count))) >>> 0;
  return (hash ^ a ^ b) >>> 0;
}

export function parseBanlists(text: string): Banlist[] {
  const out: Banlist[] = [];
  let current: Banlist | null = null;
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\r$/, '').replace(/^\uFEFF/, '');
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('!')) {
      if (current) out.push(current);
      current = { name: line.slice(1).trim(), hash: HASH_MAGIC, whitelist: false, limits: new Map() };
      continue;
    }
    if (!current) continue;
    if (line.startsWith('$whitelist')) {
      current.whitelist = true;
      continue;
    }
    const space = line.indexOf(' ');
    if (space < 0) continue;
    const code = Number.parseInt(line.slice(0, space), 10);
    const countMatch = line.slice(space + 1).match(/^\s*(-?\d+)/);
    if (!Number.isFinite(code) || code <= 0 || !countMatch) continue;
    const count = Number.parseInt(countMatch[1], 10);
    current.limits.set(code >>> 0, count);
    current.hash = salt(current.hash, code >>> 0, count);
  }
  if (current) out.push(current);
  return out;
}

/** 금제 요약(로그/UI) — 금지/제한/준제한 장수 */
export function banlistSummary(list: Banlist): string {
  let f = 0;
  let l = 0;
  let s = 0;
  for (const v of list.limits.values()) {
    if (v === 0) f++;
    else if (v === 1) l++;
    else if (v === 2) s++;
  }
  return `금지 ${f} · 제한 ${l} · 준제한 ${s}`;
}
