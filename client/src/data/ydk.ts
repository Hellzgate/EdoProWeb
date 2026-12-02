/**
 * `.ydk` 파서 — main/extra/side 보존.
 *
 * EDOPro/EDOPro 계열 `.ydk` 실제 형식(실측: `D:\edopro\deck\Time Wizard 1125.ydk`):
 * ```
 * #created by ...
 * #main
 * 46986414
 * # 카드 이름(주석)
 * #extra
 * 12345678
 * !side
 * 87654321
 * ```
 * 즉 **구역 표시는 `#main` / `#extra` / `!side`** 다. 예전 구현은 `#...` 을 전부 주석으로
 * 넘겨 엑스트라 카드가 메인으로 섞이는 버그가 있었다(2026-12-03 사용자 지적).
 *
 * 규칙:
 * - `#main` · `#extra` · `!side` (대소문자 무시, `#!`/`!` 변형 허용)
 * - 그 외 `#...` 은 주석, `!...` 은 알 수 없는 지시자로 무시
 * - 카드 코드는 정수 한 줄
 */

export interface YdkDeck {
  main: number[];
  extra: number[];
  side: number[];
}

type Zone = keyof YdkDeck;

const ZONE_MARKERS: Record<string, Zone> = {
  '#main': 'main',
  '!main': 'main',
  '#!main': 'main',
  '#extra': 'extra',
  '!extra': 'extra',
  '#!extra': 'extra',
  '!side': 'side',
  '#side': 'side',
  '#!side': 'side',
};

export function parseYdkDeck(text: string): YdkDeck {
  const deck: YdkDeck = { main: [], extra: [], side: [] };
  let zone: Zone = 'main';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;

    const marker = ZONE_MARKERS[line.toLowerCase()];
    if (marker) {
      zone = marker;
      continue;
    }

    if (line.startsWith('#') || line.startsWith('!')) continue;

    const code = Number(line);
    if (!Number.isInteger(code) || code <= 0) continue;
    deck[zone].push(code);
  }
  return deck;
}

/** 덱 요약(로그·UI) */
export function deckSummary(deck: YdkDeck): string {
  return `메인 ${deck.main.length} · 엑스트라 ${deck.extra.length} · 사이드 ${deck.side.length}`;
}

/** 온라인 제출 최소 검증(서버가 최종 판정) */
export function validateDeck(deck: YdkDeck): string | null {
  if (deck.main.length < 40) return `메인 덱이 40장 미만입니다(${deck.main.length})`;
  if (deck.main.length > 60) return `메인 덱이 60장을 넘습니다(${deck.main.length})`;
  if (deck.extra.length > 15) return `엑스트라 덱이 15장을 넘습니다(${deck.extra.length})`;
  if (deck.side.length > 15) return `사이드 덱이 15장을 넘습니다(${deck.side.length})`;
  return null;
}
