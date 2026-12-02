/**
 * 덱 편집기 — 가져오기(.ydk) · 검색(이름/ID/효과) · 메인/엑덱/사이드 · 3장 제한 · 미리보기 · 내보내기.
 *
 * 저장은 localStorage(`edopro.deck`) — 로컬 듀얼과 온라인 패널이 같은 덱을 쓴다.
 */
import {
  cardById, displayDesc, displayName, isExtraDeck, loadCards, search, TYPE, type Card,
} from '../data/carddb.ts';
import { parseYdkDeck, validateDeck, type YdkDeck } from '../data/ydk.ts';

type Zone = 'main' | 'extra' | 'side';

const ROW_H = 40;
const DECK_KEY = 'edopro.deck';
const NAME_KEY = 'edopro.deck.name';
const LIMIT = { main: 60, extra: 15, side: 15 } as const;
/** 같은 카드(이름 기준) 3장 제한 — 금제는 서버/로컬 코어가 따로 본다 */
const MAX_COPIES = 3;

export class DeckEditor {
  private cards: Card[] = [];
  private deck: YdkDeck = { main: [], extra: [], side: [] };
  private results: Card[] = [];
  private scrollTop = 0;
  private ready = false;
  private lang: 'ko' | 'en' = 'ko';
  private hovered: Card | null = null;

  constructor(private root: HTMLElement) {
    root.innerHTML = `
      <div class="deck-wrap">
        <div class="deck-pane">
          <div class="deck-bar">
            <input id="dk-name" type="text" placeholder="덱 이름" style="max-width:170px" />
            <input id="dk-q" type="text" placeholder="이름 · ID · 효과 키워드 (예: 묘지, 특수 소환)" />
            <select id="dk-lang">
              <option value="ko">한국어</option>
              <option value="en">English</option>
            </select>
            <select id="dk-kind">
              <option value="all">전체</option>
              <option value="monster">몬스터</option>
              <option value="spell">마법</option>
              <option value="trap">함정</option>
            </select>
            <label class="tag"><input id="dk-onlyko" type="checkbox" /> 번역된 카드만</label>
            <span class="tag" id="dk-count">—</span>
          </div>
          <div class="deck-bar" style="margin-top:-2px">
            <label class="tag" style="cursor:pointer">
              <input id="dk-import" type="file" accept=".ydk" style="display:none" /> .ydk 가져오기
            </label>
            <button id="dk-export">.ydk 내보내기</button>
            <button id="dk-duel" class="primary">이 덱으로 로컬 듀얼</button>
            <button id="dk-online">온라인에서 사용</button>
            <button id="dk-clear">비우기</button>
            <span class="tag" id="dk-valid">—</span>
          </div>
          <div class="deck-list" id="dk-list"><div class="deck-viewport" id="dk-vp"></div></div>
          <div class="muted" id="dk-desc" style="margin-top:8px;font-size:12px;line-height:1.5;min-height:34px"></div>
        </div>
        <div class="deck-side">
          <div id="dk-preview" style="display:flex;gap:10px;align-items:flex-start;margin-bottom:10px">
            <img id="dk-img" alt="" style="width:86px;height:126px;object-fit:cover;border-radius:6px;border:1px solid var(--line);background:#0b0d10" />
            <div style="flex:1;min-width:0">
              <div id="dk-pname" style="font-size:13px;font-weight:600;line-height:1.35">—</div>
              <div id="dk-pstat" class="tag" style="margin-top:4px">—</div>
            </div>
          </div>
          <div class="deck-zone" data-zone="main"><header>메인 <b id="c-main">0</b>/60</header><ul id="l-main"></ul></div>
          <div class="deck-zone" data-zone="extra"><header>엑스트라 <b id="c-extra">0</b>/15</header><ul id="l-extra"></ul></div>
          <div class="deck-zone" data-zone="side"><header>사이드 <b id="c-side">0</b>/15</header><ul id="l-side"></ul></div>
        </div>
      </div>`;
    this.bind();
    void this.init();
  }

  private async init(): Promise<void> {
    try {
      this.cards = await loadCards();
      this.load();
      this.ready = true;
      this.refresh();
    } catch (e) {
      this.root.querySelector('#dk-count')!.textContent = (e as Error).message;
    }
  }

  private bind(): void {
    const $ = <T extends HTMLElement>(id: string) => this.root.querySelector('#' + id) as T;
    $('dk-q').addEventListener('input', () => this.refresh());
    $('dk-q').addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter' && this.results[0]) this.add(this.results[0], 'main');
    });
    $('dk-kind').addEventListener('change', () => this.refresh());
    $('dk-lang').addEventListener('change', () => {
      this.lang = ($('dk-lang') as HTMLSelectElement).value as 'ko' | 'en';
      this.refresh();
      this.renderZones();
      this.showPreview(this.hovered);
    });
    $('dk-onlyko').addEventListener('change', () => this.refresh());
    $('dk-name').addEventListener('input', () => {
      try { localStorage.setItem(NAME_KEY, ($('dk-name') as HTMLInputElement).value); } catch { /* 무시 */ }
    });

    const list = $('dk-list');
    list.addEventListener('scroll', () => {
      if (Math.abs(list.scrollTop - this.scrollTop) < 2) return;
      this.scrollTop = list.scrollTop;
      this.renderList();
    });

    ($('dk-import') as HTMLInputElement).addEventListener('change', async (e) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (f) await this.importFile(f);
      (e.target as HTMLInputElement).value = '';
    });
    // 끌어다 놓기 — .ydk 를 덱 편집기에 바로
    this.root.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.root.style.outline = '2px solid rgba(232,200,122,0.35)';
    });
    this.root.addEventListener('dragleave', () => {
      this.root.style.outline = '';
    });
    this.root.addEventListener('drop', async (e) => {
      e.preventDefault();
      this.root.style.outline = '';
      const f = (e as DragEvent).dataTransfer?.files?.[0];
      if (f) await this.importFile(f);
    });

    $('dk-export').addEventListener('click', () => this.exportYdk());
    $('dk-duel').addEventListener('click', () => {
      this.save();
      document.querySelector<HTMLButtonElement>('nav .tab[data-tab="duel"]')?.click();
    });
    $('dk-online').addEventListener('click', () => {
      this.save();
      document.querySelector<HTMLButtonElement>('nav .tab[data-tab="online"]')?.click();
    });
    $('dk-clear').addEventListener('click', () => {
      if (!confirm('덱을 모두 비울까요?')) return;
      this.deck = { main: [], extra: [], side: [] };
      this.save();
      this.refresh();
    });
  }

  /** .ydk 읽기 — 파일 선택/끌어다 놓기 공용 */
  private async importFile(f: File): Promise<void> {
    try {
      const parsed = parseYdkDeck(await f.text());
      this.deck = { main: parsed.main, extra: parsed.extra, side: parsed.side };
      (this.root.querySelector('#dk-name') as HTMLInputElement).value = f.name.replace(/\.ydk$/i, '');
      this.save();
      this.refresh();
      this.hint(`가져옴: ${f.name} — 메인 ${parsed.main.length} · 엑스트라 ${parsed.extra.length} · 사이드 ${parsed.side.length}`);
      this.renderZones();
    } catch (err) {
      this.hint(`가져오기 실패: ${(err as Error).message}`);
    }
  }

  /** 덱을 localStorage 에 보관 — 로컬 듀얼/온라인 패널이 그대로 사용한다 */
  private save(): void {
    try {
      localStorage.setItem(DECK_KEY, JSON.stringify(this.deck));
    } catch {
      this.hint('저장 실패(저장 공간 부족?)');
    }
  }

  private load(): void {
    try {
      const name = localStorage.getItem(NAME_KEY);
      if (name) (this.root.querySelector('#dk-name') as HTMLInputElement).value = name;
      const j = JSON.parse(localStorage.getItem(DECK_KEY) ?? 'null') as YdkDeck | null;
      if (j && Array.isArray(j.main)) {
        this.deck = { main: j.main, extra: j.extra ?? [], side: j.side ?? [] };
      }
    } catch {
      /* 손상된 값 무시 */
    }
  }

  private refresh(): void {
    if (!this.ready) return;
    const $ = <T extends HTMLElement>(id: string) => this.root.querySelector('#' + id) as T;
    const q = ($('dk-q') as HTMLInputElement).value;
    const kind = ($('dk-kind') as HTMLSelectElement).value as 'all' | 'monster' | 'spell' | 'trap';
    const translatedOnly = ($('dk-onlyko') as HTMLInputElement).checked;
    if (!q.trim()) {
      this.results = [];
      $('dk-count').textContent = `${this.cards.length.toLocaleString()}장`;
      ($('dk-vp') as HTMLElement).style.height = '0px';
      ($('dk-vp') as HTMLElement).innerHTML = '';
      this.hint('카드 이름 · ID · 효과 키워드로 검색하세요. (예: 블랙 매지션, 46986414, 묘지)');
      this.renderZones();
      return;
    }
    this.results = search(this.cards, q, { lang: this.lang, translatedOnly, kind });
    $('dk-count').textContent = `${this.results.length.toLocaleString()} / ${this.cards.length.toLocaleString()}장`;
    const vp = $('dk-vp');
    vp.style.height = this.results.length * ROW_H + 'px';
    this.scrollTop = 0;
    $('dk-list').scrollTop = 0;
    this.renderList();
    this.renderZones();
  }

  private renderList(): void {
    const $ = <T extends HTMLElement>(id: string) => this.root.querySelector('#' + id) as T;
    const list = $('dk-list');
    const vp = $('dk-vp');
    const viewH = list.clientHeight || 460;
    const first = Math.max(0, Math.floor(this.scrollTop / ROW_H) - 2);
    const last = Math.min(this.results.length, Math.ceil((this.scrollTop + viewH) / ROW_H) + 2);
    const counts = this.counts();

    const frag = document.createDocumentFragment();
    for (let i = first; i < last; i++) {
      const c = this.results[i]!;
      const n = counts.get(c.id) ?? 0;
      const row = document.createElement('div');
      row.className = 'deck-row';
      Object.assign(row.style, {
        position: 'absolute', top: i * ROW_H + 'px', left: '0', right: '0',
        height: ROW_H + 'px', display: 'flex', alignItems: 'center', gap: '8px', padding: '0 8px',
      });
      const extra = isExtraDeck(c);
      row.innerHTML =
        `<span class="t" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(displayName(c, this.lang))}</span>` +
        (n ? `<span class="tag" style="color:#e8c87a">×${n}</span>` : '') +
        `<span class="m" style="color:var(--muted);font-size:11.5px">${c.id}</span>` +
        `<span class="b" style="color:var(--fg2);font-size:11.5px;min-width:74px;text-align:right">${extra ? 'EX' : c.type & TYPE.MONSTER ? `${c.level}★ ${c.atk}/${c.def}` : ''}</span>` +
        `<button data-add="main" title="메인에 추가" style="min-height:24px;padding:0 7px">＋</button>` +
        `<button data-add="side" title="사이드에 추가" style="min-height:24px;padding:0 7px">S</button>` +
        `<img src="/data/pics/${c.id}.jpg" alt="" loading="lazy" style="width:26px;height:36px;object-fit:cover;border-radius:3px;opacity:.9" onerror="this.style.visibility='hidden'" />`;
      row.onmouseenter = () => this.showPreview(c);
      row.querySelector<HTMLButtonElement>('[data-add="main"]')!.onclick = (ev) => {
        ev.stopPropagation();
        this.add(c, extra ? 'extra' : 'main');
      };
      row.querySelector<HTMLButtonElement>('[data-add="side"]')!.onclick = (ev) => {
        ev.stopPropagation();
        this.add(c, 'side');
      };
      row.onclick = () => this.add(c, extra ? 'extra' : 'main');
      frag.appendChild(row);
    }
    vp.innerHTML = '';
    vp.appendChild(frag);
  }

  private showPreview(c: Card | null): void {
    this.hovered = c;
    const $ = <T extends HTMLElement>(id: string) => this.root.querySelector('#' + id) as T;
    const img = $('dk-img') as HTMLImageElement;
    if (!c) {
      img.removeAttribute('src');
      $('dk-pname').textContent = '—';
      $('dk-pstat').textContent = '—';
      $('dk-desc').textContent = '';
      return;
    }
    img.src = `/data/pics/${c.id}.jpg`;
    img.style.visibility = '';
    $('dk-pname').textContent = displayName(c, this.lang);
    const kind = c.type & TYPE.MONSTER ? `Lv${c.level} · ${c.atk}/${c.def}` : c.type & TYPE.SPELL ? '마법' : '함정';
    $('dk-pstat').textContent = `${kind} · ${c.id}`;
    const d = displayDesc(c, this.lang);
    $('dk-desc').textContent = d ? d.slice(0, 400) : '(설명 없음)';
  }

  private add(c: Card, zone: Zone): void {
    if (this.deck[zone].length >= LIMIT[zone]) {
      this.hint(`${zone === 'main' ? '메인' : zone === 'extra' ? '엑스트라' : '사이드'} 덱이 가득 찼습니다.`);
      return;
    }
    const copies = this.deck.main.concat(this.deck.extra, this.deck.side).filter((x) => x === c.id).length;
    if (copies >= MAX_COPIES) {
      this.hint(`"${displayName(c, this.lang)}" 은(는) 3장까지 넣을 수 있습니다.`);
      return;
    }
    this.deck[zone].push(c.id);
    this.save();
    this.renderZones();
    this.renderList();
  }

  private counts(): Map<number, number> {
    const m = new Map<number, number>();
    for (const x of this.deck.main.concat(this.deck.extra, this.deck.side)) m.set(x, (m.get(x) ?? 0) + 1);
    return m;
  }

  private renderZones(): void {
    const $ = <T extends HTMLElement>(id: string) => this.root.querySelector('#' + id) as T;
    (['main', 'extra', 'side'] as Zone[]).forEach((z) => {
      const ci = $('c-' + z);
      ci.textContent = String(this.deck[z].length);
      ci.style.color = this.deck[z].length > LIMIT[z] ? '#ffb4a8' : '';
      const groups = groupCodes(this.deck[z], this.lang);
      const frag = document.createDocumentFragment();
      for (const [code, n] of groups) {
        const c = cardById(code);
        const li = document.createElement('li');
        li.innerHTML = `<span class="t">${esc(c ? displayName(c, this.lang) : '#' + code)}${n > 1 ? ` <span class="tag">×${n}</span>` : ''}</span>`;
        const minus = document.createElement('button');
        minus.textContent = '−';
        minus.title = '한 장 빼기';
        minus.addEventListener('click', () => {
          const i = this.deck[z].lastIndexOf(code);
          if (i >= 0) this.deck[z].splice(i, 1);
          this.save();
          this.renderZones();
          this.renderList();
        });
        li.appendChild(minus);
        li.addEventListener('mouseenter', () => c && this.showPreview(c));
        frag.appendChild(li);
      }
      $('l-' + z).innerHTML = '';
      $('l-' + z).appendChild(frag);
    });
    const warn = validateDeck(this.deck);
    const v = $('dk-valid');
    v.textContent = warn ?? `정상 · 메인 ${this.deck.main.length} · 엑덱 ${this.deck.extra.length} · 사이드 ${this.deck.side.length}`;
    v.style.color = warn ? '#ffb4a8' : '#8fd6a4';
  }

  private hint(text: string): void {
    const el = this.root.querySelector('#dk-desc');
    if (el) el.textContent = text;
  }

  private exportYdk(): void {
    const lines = [`#created by edopro-web-client`, '#main'];
    for (const id of this.deck.main) lines.push(String(id));
    lines.push('#extra');
    for (const id of this.deck.extra) lines.push(String(id));
    lines.push('!side');
    for (const id of this.deck.side) lines.push(String(id));
    const nameEl = this.root.querySelector('#dk-name') as HTMLInputElement | null;
    const name = (nameEl?.value || 'deck').replace(/[\\/:*?"<>|]/g, '_');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], { type: 'text/plain' }));
    a.download = `${name}.ydk`;
    a.click();
    URL.revokeObjectURL(a.href);
  }
}

function groupCodes(codes: number[], lang: 'ko' | 'en'): Array<[number, number]> {
  const m = new Map<number, number>();
  for (const c of codes) m.set(c, (m.get(c) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => {
    const ca = cardById(a[0]);
    const cb = cardById(b[0]);
    return (ca ? displayName(ca, lang) : String(a[0])).localeCompare(cb ? displayName(cb, lang) : String(b[0]), 'ko');
  });
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[m]!);
}
