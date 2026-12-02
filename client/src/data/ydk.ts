/**
 * `.ydk` 파서 — 온라인 덱 제출용(main/extra/side 모두 보존).
 *
 * 로컬 듀얼(`DuelScreen.parseYdk`)은 한 덱을 양쪽에 복제하고 사이드를 버리지만,
 * 온라인은 사이드가 필요하므로 여기서 따로 다룬다.
 * 형식: `#주석`, `!side`, 카드 코드 한 줄에 하나. 알 수 없는 `!` 지시자는 무시.
 */

export interface YdkDeck {
  main: number[];
  extra: number[];
  side: number[];
}

export function parseYdkDeck(text: string): YdkDeck {
  const deck: YdkDeck = { main: [], extra: [], side: [] };
  let zone: keyof YdkDeck = 'main';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line === '!side') {
      zone = 'side';
      continue;
    }
    if (line.startsWith('!')) continue;
    const code = Number(line);
    if (!Number.isFinite(code) || code <= 0) continue;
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
