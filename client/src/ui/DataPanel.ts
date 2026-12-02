/**
 * 데이터 패널 — ① 카드 DB/스크립트 브라우저 ② 데이터 동기화 상태.
 *
 * 카드 DB는 `public/data/cards.json`(빌드 시 sync-data.py 생성)을 그대로 쓴다.
 * Lua 는 `/data/script/<repo>/<file>`(index.json) 에서 읽어 보여준다.
 */
import { displayDesc, displayName, isExtraDeck, loadCards, search, TYPE, type Card } from '../data/carddb.ts';
import { ScriptCache } from '../data/scripts.ts';

interface StatusResp {
  enabled: boolean;
  state: 'idle' | 'running' | 'done' | 'failed';
  started: number | null;
  finished: number | null;
  code: number | null;
  cooldown: number;
  running: boolean;
  log: string[];
  meta: null | {
    built: string;
    counts: Record<string, number>;
    repos: Array<{ url: string; repo_path?: string; head?: string; error?: string }>;
  };
}

const TYPE_KO = (t: number): string => {
  if (t & TYPE.SPELL) return '마법';
  if (t & TYPE.TRAP) return '함정';
  const parts: string[] = [];
  if (t & TYPE.LINK) parts.push('링크');
  else if (t & TYPE.XYZ) parts.push('엑시즈');
  else if (t & TYPE.SYNCHRO) parts.push('싱크로');
  else if (t & TYPE.FUSION) parts.push('융합');
  else if (t & TYPE.RITUAL) parts.push('의식');
  if (t & TYPE.PENDULUM) parts.push('펜듈럼');
  if (t & TYPE.NORMAL) parts.push('일반');
  else if (t & TYPE.EFFECT) parts.push('효과');
  return `${parts.join(' ')} 몬스터`.trim();
};

const RACE_KO: Record<number, string> = {
  0x1: '전사', 0x2: '마법사', 0x4: '천사', 0x8: '악마', 0x10: '좀비', 0x20: '기계',
  0x40: '물', 0x80: '화염', 0x100: '암석', 0x200: '비행야수', 0x400: '식물', 0x800: '곤충',
  0x1000: '번개', 0x2000: '드래곤', 0x4000: '야수', 0x8000: '야수전사', 0x10000: '공룡',
  0x20000: '어류', 0x40000: '해룡', 0x80000: '파충류', 0x100000: '사이킥',
  0x200000: '신', 0x400000: '창조주', 0x800000: '환룡', 0x1000000: '사이버스', 0x2000000: '환상',
};
const ATTR_KO: Record<number, string> = {
  0x1: '땅', 0x2: '물', 0x4: '화염', 0x8: '바람', 0x10: '빛', 0x20: '어둠', 0x40: '신',
};

export class DataPanel {
  private timer: number | null = null;
  private cards: Card[] = [];
  private results: Card[] = [];
  private selected: Card | null = null;
  private scripts = new ScriptCache();
  private scriptText = '';

  constructor(private root: HTMLElement) {
    root.innerHTML = `
      <div class="deck-wrap">
        <div class="deck-pane">
          <div class="deck-bar">
            <input id="db-q" type="text" placeholder="카드 이름 · ID · 효과 키워드" />
            <select id="db-kind">
              <option value="all">전체</option>
              <option value="monster">몬스터</option>
              <option value="spell">마법</option>
              <option value="trap">함정</option>
            </select>
            <span class="tag" id="db-count">—</span>
            <span class="tag" id="db-hint"></span>
          </div>
          <div class="deck-list" id="db-list" style="height:430px">
            <div class="deck-viewport" id="db-vp"></div>
          </div>
        </div>
        <div class="deck-side">
          <div id="db-detail" style="display:flex;gap:10px;align-items:flex-start">
            <img id="db-img" alt="" style="width:112px;height:164px;object-fit:cover;border-radius:8px;border:1px solid var(--line);background:#0b0d10" />
            <div style="flex:1;min-width:0">
              <div id="db-name" style="font-size:14px;font-weight:600;line-height:1.35">카드를 고르세요</div>
              <div id="db-stat" class="tag" style="margin-top:5px">—</div>
              <div id="db-desc" class="muted" style="margin-top:7px;font-size:12px;line-height:1.5;max-height:96px;overflow:auto"></div>
            </div>
          </div>
          <div class="deck-zone" style="margin-top:10px">
            <header>Lua 스크립트 <b id="db-script-name">—</b>
              <button id="db-script-load" style="float:right;min-height:22px;padding:0 8px;font-size:12px">불러오기</button>
            </header>
            <pre id="db-script" class="mono" style="margin:0;height:210px;overflow:auto;background:#090b0e;border:1px solid rgba(255,255,255,.08);border-radius:8px;padding:9px;font-size:11.5px;line-height:1.5;white-space:pre"></pre>
          </div>
          <div class="panel" style="margin-top:10px">
            <div class="kv"><b>데이터 기준</b><span id="d-built">—</span></div>
            <div class="kv"><b>카드 / 스크립트 / 금제 / 퍼즐</b><span id="d-counts">—</span></div>
            <div class="kv"><b>상태</b><span id="d-state">—</span></div>
            <div class="kv"><b>레포</b><span id="d-repos">—</span></div>
            <div class="row" style="margin-top:8px">
              <button id="d-refresh" class="primary">지금 갱신</button>
              <span class="tag" id="d-hint"></span>
            </div>
          </div>
        </div>
      </div>`;

    const $ = <T extends HTMLElement>(id: string) => root.querySelector('#' + id) as T;
    $('db-q').addEventListener('input', () => this.refresh());
    $('db-kind').addEventListener('change', () => this.refresh());
    $('db-script-load').addEventListener('click', () => void this.loadScript());
    $('d-refresh').addEventListener('click', () => void this.refreshData());
    $('db-list').addEventListener('scroll', () => this.renderList());

    void this.init();
    void this.poll();
    this.timer = window.setInterval(() => void this.poll(), 5000);
  }

  dispose(): void {
    if (this.timer !== null) clearInterval(this.timer);
  }

  private async init(): Promise<void> {
    try {
      this.cards = await loadCards();
      await this.scripts.loadIndex();
      this.refresh();
      this.set('#db-hint', '');
    } catch (e) {
      this.set('#db-count', '로드 실패: ' + (e as Error).message);
    }
  }

  private refresh(): void {
    const q = (this.root.querySelector('#db-q') as HTMLInputElement).value;
    const kind = (this.root.querySelector('#db-kind') as HTMLSelectElement).value as 'all' | 'monster' | 'spell' | 'trap';
    if (!q.trim()) {
      this.results = [];
      this.set('#db-count', this.cards.length ? `${this.cards.length.toLocaleString()}장` : '—');
      this.set('#db-hint', '카드 이름 · ID · 키워드로 검색하세요');
      const vp0 = this.root.querySelector('#db-vp') as HTMLElement;
      vp0.style.height = '0px';
      vp0.innerHTML = '';
      return;
    }
    this.results = search(this.cards, q, { kind, limit: 600 });
    this.set('#db-hint', '');
    this.set('#db-count', `${this.results.length.toLocaleString()} / ${this.cards.length.toLocaleString()}`);
    const vp = this.root.querySelector('#db-vp') as HTMLElement;
    vp.style.height = this.results.length * 34 + 'px';
    (this.root.querySelector('#db-list') as HTMLElement).scrollTop = 0;
    this.renderList();
  }

  private renderList(): void {
    const list = this.root.querySelector('#db-list') as HTMLElement;
    const vp = this.root.querySelector('#db-vp') as HTMLElement;
    const rowH = 34;
    const first = Math.max(0, Math.floor(list.scrollTop / rowH) - 3);
    const last = Math.min(this.results.length, Math.ceil((list.scrollTop + list.clientHeight) / rowH) + 3);
    const frag = document.createDocumentFragment();
    for (let i = first; i < last; i++) {
      const c = this.results[i]!;
      const row = document.createElement('div');
      row.className = 'deck-row';
      Object.assign(row.style, {
        position: 'absolute', top: i * rowH + 'px', left: '0', right: '0', height: rowH + 'px',
        display: 'flex', alignItems: 'center', gap: '8px', padding: '0 8px',
      });
      row.innerHTML =
        `<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px">${esc(displayName(c, 'ko'))}</span>` +
        `<span class="tag" style="font-size:11px">${TYPE_KO(c.type)}</span>` +
        `<span style="color:var(--muted);font-size:11px;font-variant-numeric:tabular-nums">${c.id}</span>`;
      row.onclick = () => this.select(c);
      frag.appendChild(row);
    }
    vp.innerHTML = '';
    vp.appendChild(frag);
  }

  private select(c: Card): void {
    this.selected = c;
    this.scriptText = '';
    this.set('#db-name', displayName(c, 'ko'));
    const bits: string[] = [TYPE_KO(c.type)];
    if (c.type & TYPE.MONSTER) {
      bits.push(`Lv${c.level}`, `${ATTR_KO[c.attr] ?? c.attr}`, RACE_KO[c.race] ?? String(c.race), `${c.atk}/${c.def}`);
    }
    bits.push(`#${c.id}`);
    this.set('#db-stat', bits.join(' · '));
    const d = displayDesc(c, 'ko');
    this.set('#db-desc', d || '(설명 없음)');
    const img = this.root.querySelector('#db-img') as HTMLImageElement;
    img.src = `/data/pics/${c.id}.jpg`;
    const name = `c${c.id}.lua`;
    this.set('#db-script-name', name);
    const pre = this.root.querySelector('#db-script') as HTMLElement;
    pre.textContent = this.scripts.has(name) ? '(불러오기를 누르세요)' : '(이 카드의 스크립트가 인덱스에 없습니다)';
    pre.dataset.ready = this.scripts.has(name) ? '1' : '';
  }

  private async loadScript(): Promise<void> {
    const c = this.selected;
    if (!c) return;
    const name = `c${c.id}.lua`;
    const pre = this.root.querySelector('#db-script') as HTMLElement;
    pre.textContent = '불러오는 중…';
    try {
      const src = await this.scripts.fetch(name);
      this.scriptText = src ?? '';
      pre.textContent = src ?? `(없음) ${name}`;
    } catch (e) {
      pre.textContent = '실패: ' + (e as Error).message;
    }
  }

  private async poll(): Promise<void> {
    try {
      const r = await fetch('/api/data/status', { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      this.renderStatus((await r.json()) as StatusResp);
    } catch (e) {
      this.set('#d-state', 'API 없음 (' + (e as Error).message + ')');
    }
  }

  private renderStatus(s: StatusResp): void {
    const m = s.meta;
    this.set('#d-built', m ? m.built : '없음');
    this.set('#d-counts', m
      ? `카드 ${(m.counts.cards ?? 0).toLocaleString()} (한 ${m.counts.ko ?? 0}/영 ${m.counts.en ?? 0}) · 스크립트 ${m.counts.script} · 금제 ${m.counts.lflist} · 퍼즐 ${m.counts.puzzle}`
      : '—');
    const stateText = s.state === 'running' ? '갱신 중…'
      : s.state === 'done' ? '완료'
        : s.state === 'failed' ? `실패 (exit ${s.code})` : '대기';
    this.set('#d-state', s.cooldown > 0 ? `${stateText} · ${s.cooldown}초 후 가능` : stateText);
    if (m) {
      const heads = m.repos
        .map((r) => `${(r.repo_path || r.url).split('/').pop()}:${(r.head || r.error || '').slice(0, 7)}`)
        .join('  ');
      this.set('#d-repos', heads.length > 96 ? heads.slice(0, 96) + '…' : heads);
    }
    const btn = this.root.querySelector<HTMLButtonElement>('#d-refresh');
    if (btn) btn.disabled = s.running || s.cooldown > 0;
    this.set('#d-hint', s.running ? '갱신 중…' : s.cooldown > 0 ? `${s.cooldown}초 후 가능` : '카드/스크립트/금제를 새로 받아옵니다(수 분)');
  }

  private async refreshData(): Promise<void> {
    this.set('#d-hint', '요청 중…');
    try {
      const r = await fetch('/api/data/refresh', { method: 'POST' });
      const j = (await r.json()) as { error?: string; retryIn?: number };
      if (r.status === 202) this.set('#d-hint', '시작됨 — 완료되면 자동 반영');
      else if (r.status === 429) this.set('#d-hint', `${j.retryIn ?? 30}초 후에 다시 시도`);
      else this.set('#d-hint', j.error || 'HTTP ' + r.status);
      void this.poll();
    } catch (e) {
      this.set('#d-hint', '실패: ' + (e as Error).message);
    }
  }

  private set(id: string, v: string): void {
    const el = this.root.querySelector(id.startsWith('#') ? id : '#' + id);
    if (el) el.textContent = v;
  }
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[m]!);
}
