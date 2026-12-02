/**
 * 로컬 듀얼 화면 — ocgcore(WASM) 로 실제 듀얼을 돌린다.
 *
 * - 보드: render/field.ts 좌표 + BoardRenderer(WebGL2) + 2D 오버레이
 * - 진행: LocalCore(ICore) → 상태는 ReplayCore 와 동일
 * - 입력: 프롬프트(duel/prompts.ts) → 버튼/목록 → 응답 인코딩
 * - 상대(P2): autoChoice 로 자동 응답(막히지 않게 하는 최소 정책)
 */
import { phaseName, type DuelState } from '../engine/state.ts';
import { LocalCore, SYSTEM_SCRIPTS, type LocalDeck } from '../core/LocalCore.ts';
import type { RemoteCore } from '../core/RemoteCore.ts';
import { parseYdkDeck } from '../data/ydk.ts';
import { BoardRenderer } from '../render/BoardRenderer.ts';
import { layoutField, mirrorField } from '../render/field.ts';
import { drawBoard } from '../render/board.ts';
import { PHASE_KO } from '../render/hud.ts';
import { handRects } from '../render/cards.ts';
import { onAssetLoad, setFieldMat } from '../render/assets.ts';
import { playSfx, preloadSfx, setSfxEnabled, sfxEnabled } from './sfx.ts';
import { cardById, loadCards, toCardInfo, type Card } from '../data/carddb.ts';
import { ScriptCache } from '../data/scripts.ts';
import { effectText, loadEffectStrings } from '../data/effectstrings.ts';
import {
  autoChoice,
  decodePrompt,
  freeZones,
  encodeAck,
  encodeAttrib,
  encodeBattle,
  encodeCards,
  encodeCounters,
  encodeIdle,
  encodeIndex,
  encodePlaces,
  encodePosition,
  encodeRace,
  encodeSort,
  encodeUnselect,
  encodeYesNo,
  type CardEntry,
  type Prompt,
} from '../duel/prompts.ts';

const LOC_M = 0x04;
const LOC_S = 0x08;

/** 프롬프트가 가리키는 존 키 목록(강조 표시용) */
function promptZones(p: Prompt): string[] {
  const out: string[] = [];
  const add = (e: { ctrl: number; loc: number; seq: number }) => {
    if (e.loc & LOC_M) out.push(`m${e.ctrl & 1}-${e.seq}`);
    else if (e.loc & LOC_S) out.push(`s${e.ctrl & 1}-${e.seq}`);
  };
  switch (p.kind) {
    case 'card':
    case 'tribute':
      p.cards.forEach(add);
      break;
    case 'sum':
      p.must.forEach(add);
      p.cards.forEach(add);
      break;
    case 'unselect':
      p.select.forEach(add);
      p.unselect.forEach(add);
      break;
    case 'chain':
      p.chains.forEach(add);
      break;
    case 'effectyn':
      add(p.card);
      break;
    case 'place':
      // 배치 프롬프트는 **가능한 모든 존**을 강조한다(1개만 고르는 UI 라도 후보는 전부)
      for (const z of freeZones(p.flag, 99, p.player)) {
        out.push(`${z.loc & LOC_M ? 'm' : 's'}${z.ctrl}-${z.seq}`);
      }
      break;
  }
  return out;
}

/** 종족/속성 이름 (ocgapi_constants.h 비트) */
const RACE_NAMES: Record<number, string> = {
  0x1: '전사', 0x2: '마법사', 0x4: '천사', 0x8: '악마', 0x10: '좀비', 0x20: '기계',
  0x40: '물', 0x80: '화염', 0x100: '암석', 0x200: '비행야수', 0x400: '식물',
  0x800: '곤충', 0x1000: '번개', 0x2000: '드래곤', 0x4000: '야수', 0x8000: '야수전사',
  0x10000: '공룡', 0x20000: '어류', 0x40000: '해룡', 0x80000: '파충류',
  0x100000: '사이킥', 0x200000: '신', 0x400000: '창조주', 0x800000: '환룡',
  0x1000000: '사이버스', 0x2000000: '환상',
};
const ATTR_NAMES: Record<number, string> = {
  0x1: '땅', 0x2: '물', 0x4: '화염', 0x8: '바람', 0x10: '빛', 0x20: '어둠', 0x40: '신',
};

export class DuelScreen {
  private core: LocalCore | null = null;
  /** 온라인(RemoteCore). 있으면 로컬 전용 기능(자동/체인/AI)은 꺼진다. */
  private remote: RemoteCore | null = null;
  /** 내 자리(0/1) — 로컬은 항상 0 */
  private myPlayer = 0;
  /** 상대 표시 이름(온라인) */
  private oppName = '';
  private state: DuelState | null = null;
  private readonly scripts = new ScriptCache();
  private readonly cards = new Map<number, Card>();
  private gl?: BoardRenderer;
  private fx?: CanvasRenderingContext2D;
  private log: string[] = [];
  private prompt: Prompt | null = null;
  /** 로컬 상대 덱(선택) — 없으면 내 덱과 같은 덱 */
  private oppDeck: LocalDeck | null = null;
  /** 가위바위보/선공 선택 UI 표시 중 — render 가 덮어쓰지 않게 */
  private choosing = false;
  private sel = new Set<number>();
  private sortOrder: number[] = [];
  private layout: ReturnType<typeof layoutField> | null = null;
  private highlight: string[] = [];
  /** 화면 중앙 페이즈 배너 */
  private banner: { text: string; at: number } | null = null;
  /** 직전 lastEvent(제자리 변경 대응) */
  private lastEvt = '';
  /** 체인 모드 — on: 항상 묻기 / off: 자동 패스 / pause: 이번 턴만 자동 패스 */
  private chainMode: 'on' | 'off' | 'pause' = 'on';
  private pauseTurn = -1;
  private auto = false;
  private started = false;
  private busy = false;
  private missing = new Set<string>();

  private root: HTMLElement;

  constructor(root: HTMLElement) {
    this.root = root;
    this.root.innerHTML = `
      <div class="duel-wrap">
        <div>
          <div class="row">
            <button id="d-start" class="primary">기본 덱으로 시작</button>
            <input id="d-ydk" type="file" accept=".ydk" title="내 덱" />
            <input id="d-ydk2" type="file" accept=".ydk" title="상대 덱(선택)" />
            <label class="tag"><input id="d-auto" type="checkbox" /> 내 턴도 자동</label>
            <button id="d-stop">중지</button>
            <button id="d-save" disabled>리플레이 저장</button>
            <button id="d-sfx">소리 켜짐</button>
            <button id="d-surrender" disabled>항복</button>
            <span class="d-seg" id="d-chain">
              <button data-chain="on" class="on">체인 ON</button>
              <button data-chain="pause">일시 정지</button>
              <button data-chain="off">OFF</button>
            </span>
            <select id="d-mat" title="필드 매트">
              <option value="field3">매트 3</option>
              <option value="field">매트 1</option>
              <option value="field2">매트 2</option>
              <option value="field4">매트 4</option>
            </select>
            <span class="tag" id="d-hint">카드 DB·스크립트 준비 중…</span>
          </div>
          <div id="d-stage">
            <canvas id="d-gl"></canvas>
            <canvas id="d-fx"></canvas>
            <img id="d-zoom" alt="" />
          </div>
          <div class="panel" id="d-status" style="margin-top:12px"></div>
        </div>
        <aside class="duel-side">
          <div class="panel"><b>선택</b><div id="d-prompt" class="d-prompt"><span class="tag">아직 시작하지 않았습니다</span></div></div>
          <div class="panel"><b>로그</b><div id="d-log" class="d-log"></div></div>
        </aside>
      </div>`;
    this.bind();
    this.setupCanvas();
    preloadSfx();
    onAssetLoad(() => this.render());
    requestAnimationFrame(() => this.resize());
    const stage = this.root.querySelector('#d-stage') as HTMLElement;
    stage.addEventListener('mousemove', (e) => this.hover(e));
    stage.addEventListener('mouseleave', () => this.showZoom(0));
    stage.addEventListener('click', (e) => this.onClick(e));
  }

  /* ---------------- 보드 클릭 (실제 듀얼처럼) ---------------- */
  private onClick(e: MouseEvent): void {
    if (!this.layout || !this.state || !this.prompt) return;
    if (this.prompt.player !== this.myPlayer) return;
    const stage = this.root.querySelector('#d-stage') as HTMLElement;
    const rect = stage.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const p = this.prompt;
    const zoneAt = (): string | null => {
      for (const [key, r] of Object.entries(this.layout!.zones)) {
        if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return key;
      }
      return null;
    };
    const zoneKey = zoneAt();
    const handIdx = (): number | null => {
      const area = this.myPlayer === 1 ? this.layout!.hand.p1 : this.layout!.hand.p0;
      const cards = this.state!.hand[this.myPlayer];
      const rects = handRects(this.layout!, area, cards.length);
      for (let i = rects.length - 1; i >= 0; i--) {
        const r = rects[i]!;
        if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return i;
      }
      return null;
    };

    /* 1) 메인 페이즈: 패 클릭 → 소환/세트 */
    if (p.kind === 'idle') {
      const hi = handIdx();
      if (hi === null) return;
      const summon = p.summon.findIndex((c) => c.loc & 0x02 && c.seq === hi);
      if (summon >= 0) return this.respond(encodeIdle(0, summon));
      const set = p.mset.findIndex((c) => c.loc & 0x02 && c.seq === hi);
      if (set >= 0) return this.respond(encodeIdle(3, set));
      return;
    }

    /* 2) 존 선택: 클릭으로 토글 */
    if (p.kind === 'place') {
      if (!zoneKey) return;
      const cands = freeZones(p.flag, 99, p.player).map(
        (z) => `${z.loc & LOC_M ? 'm' : 's'}${z.ctrl}-${z.seq}`,
      );
      const i = cands.indexOf(zoneKey);
      if (i < 0) return;
      if (this.sel.has(i)) this.sel.delete(i);
      else if (this.sel.size < p.count) this.sel.add(i);
      this.renderPrompt();
      if (this.sel.size === p.count) {
        const picked = [...this.sel].map((k) => cands[k]!);
        const places = picked.map((k) => {
          const [s, rest] = [k[0] === 'm' ? LOC_M : LOC_S, k.slice(1).split('-')];
          return { ctrl: Number(rest[0]), loc: s, seq: Number(rest[1]) };
        });
        this.respond(encodePlaces(places));
      }
      return;
    }

    /* 3) 카드/제물/소재: 존 클릭으로 선택 */
    if (p.kind === 'card' || p.kind === 'tribute') {
      if (!zoneKey) return;
      const idx = p.cards.findIndex((c) => {
        const key = c.loc & LOC_M ? `m${c.ctrl & 1}-${c.seq}` : c.loc & LOC_S ? `s${c.ctrl & 1}-${c.seq}` : '';
        return key === zoneKey;
      });
      if (idx < 0) return;
      if (this.sel.has(idx)) this.sel.delete(idx);
      else if (this.sel.size < p.max) this.sel.add(idx);
      this.renderPrompt();
      return;
    }
  }

  /* ---------------- 카드 확대(호버) ---------------- */
  private hover(e: MouseEvent): void {
    if (!this.layout || !this.state) return;
    const stage = this.root.querySelector('#d-stage') as HTMLElement;
    const rect = stage.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    // 내 손패 — 앞면이므로 확대 가능
    const area = this.myPlayer === 1 ? this.layout.hand.p1 : this.layout.hand.p0;
    const hand = this.state.hand[this.myPlayer] ?? [];
    const rects = handRects(this.layout, area, hand.length);
    for (let i = rects.length - 1; i >= 0; i--) {
      const r = rects[i]!;
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) {
        const code = hand[i];
        if (code) return this.showZoom(code, e);
      }
    }
    for (let side = 0; side <= 1; side++) {
      for (let i = 0; i < 7; i++) {
        const r = this.layout.zones[`m${side}-${i}`];
        if (!r || x < r.x || x > r.x + r.w || y < r.y || y > r.y + r.h) continue;
        const code = this.state.mzone[side][i];
        if (code !== null) return this.showZoom(code, e);
      }
      for (let i = 0; i < 6; i++) {
        const r = this.layout.zones[`s${side}-${i}`];
        if (!r || x < r.x || x > r.x + r.w || y < r.y || y > r.y + r.h) continue;
        const code = this.state.szone[side][i];
        if (code !== null) return this.showZoom(code, e);
      }
    }
    this.showZoom(0);
  }

  /** code=0 이면 숨김. 마우스 반대편에 띄운다. */  private showZoom(code: number, e?: MouseEvent): void {
    const img = this.root.querySelector('#d-zoom') as HTMLImageElement;
    if (!img) return;
    if (!code) {
      img.classList.remove('on');
      return;
    }
    img.src = `/data/pics/${code}.jpg`;
    img.classList.add('on');
    const stage = this.root.querySelector('#d-stage') as HTMLElement;
    const rect = stage.getBoundingClientRect();
    const x = (e?.clientX ?? rect.left + rect.width / 2) - rect.left;
    const left = x > rect.width / 2;
    img.style.left = left ? '12px' : `${Math.max(12, rect.width - 208)}px`;
    img.style.top = '50%';
    img.style.transform = 'translateY(-50%)';
  }

  private $<T extends HTMLElement = HTMLElement>(id: string): T {
    return this.root.querySelector(`#${id}`) as T;
  }

  private bind(): void {
    this.$('d-start').addEventListener('click', () => void this.start(null));
    this.$<HTMLInputElement>('d-auto').addEventListener('change', (e) => {
      this.auto = (e.target as HTMLInputElement).checked;
      // 이미 떠 있는 프롬프트도 자동으로 처리 (토글 시점)
      if (this.auto && this.prompt) {
        const p = this.prompt;
        window.setTimeout(() => this.respond(autoChoice(p, this.autoCtx())), 50);
      }
    });
    this.$('d-stop').addEventListener('click', () => {
      const r = this.remote;
      if (r) {
        r.leave();
        this.detachRemote();
        return;
      }
      this.stop();
    });
    const sfxBtn = this.$('d-sfx');
    const sfxSaved = localStorage.getItem('edopro.sfx');
    if (sfxSaved === 'off') setSfxEnabled(false);
    sfxBtn.textContent = sfxEnabled() ? '소리 켜짐' : '소리 꺼짐';
    sfxBtn.addEventListener('click', () => {
      const on = !sfxEnabled();
      setSfxEnabled(on);
      localStorage.setItem('edopro.sfx', on ? 'on' : 'off');
      sfxBtn.textContent = on ? '소리 켜짐' : '소리 꺼짐';
    });
    this.$('d-save').addEventListener('click', () => this.saveReplay());
    this.$('d-surrender').addEventListener('click', () => {
      if (this.remote) {
        this.remote.surrender();
        this.pushLog('항복 — 상대 승');
        this.hint('항복했습니다');
        return;
      }
      if (!this.core) return;
      this.core.surrender();
      this.pushLog('항복 — 상대 승');
      this.hint('항복했습니다');
    });
    this.root.querySelectorAll<HTMLButtonElement>('#d-chain button').forEach((b) => {
      b.addEventListener('click', () => {
        this.chainMode = (b.dataset.chain as 'on' | 'off' | 'pause') ?? 'on';
        this.pauseTurn = this.chainMode === 'pause' ? (this.state?.turn ?? -1) : -1;
        this.root.querySelectorAll('#d-chain button').forEach((x) => x.classList.toggle('on', x === b));
        this.pushLog(`체인 모드: ${b.textContent}`);
        // 이미 떠 있는 체인 프롬프트도 즉시 처리
        if (this.prompt?.kind === 'chain' && this.chainMode !== 'on') this.maybeAutoPass();
      });
    });
    const mat = this.$<HTMLSelectElement>('d-mat');
    const saved = localStorage.getItem('edopro.mat') ?? 'field3';
    mat.value = saved;
    setFieldMat(saved);
    mat.addEventListener('change', () => {
      setFieldMat(mat.value);
      localStorage.setItem('edopro.mat', mat.value);
      this.render();
    });
    this.$<HTMLInputElement>('d-ydk').addEventListener('change', async (e) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (!f) return;
      const txt = await f.text();
      void this.start(parseYdk(txt));
    });
    this.$<HTMLInputElement>('d-ydk2').addEventListener('change', async (e) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (!f) return;
      const txt = await f.text();
      this.oppDeck = parseYdk(txt)[0] ?? null;
      this.pushLog(`상대 덱: ${f.name} (메인 ${this.oppDeck?.main.length ?? 0})`);
      (e.target as HTMLInputElement).value = '';
    });
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !this.prompt) return;
      const p = this.prompt;
      if (p.kind === 'chain' && !p.forced) this.respond(encodeIndex(-1));
      else if ((p.kind === 'card' || p.kind === 'tribute') && p.cancelable && p.min === 0) this.respond(encodeCards([], true));
      else if (p.kind === 'unselect' && (p.finishable || p.cancelable)) this.respond(encodeUnselect(-1, 0));
    });
  }

  /* ---------------- 준비 ---------------- */
  private async ensureData(): Promise<void> {
    if (this.cards.size) return;
    this.hint('카드 DB 로드 중…');
    for (const c of await loadCards()) this.cards.set(c.id, c);
    this.hint('스크립트 인덱스 로드 중…');
    const n = await this.scripts.loadIndex();
    void loadEffectStrings();
    this.hint(`카드 ${this.cards.size.toLocaleString()} · 스크립트 ${n.toLocaleString()}`);
  }

  private cardSource = (code: number) => {
    const c = this.cards.get(code);
    return c ? toCardInfo(c) : undefined;
  };

  private scriptSource = (name: string): string | null => {
    const src = this.scripts.get(name);
    if (!src && !this.missing.has(name)) {
      this.missing.add(name);
      if (this.missing.size <= 6) this.pushLog(`스크립트 없음: ${name}`);
    }
    return src;
  };

  /* ---------------- 시작 ---------------- */
  async start(deck: LocalDeck[] | null): Promise<void> {
    if (this.started) this.stop();
    await this.ensureData();
    this.busy = true;

    const saved = deck ?? savedDeckPair();
    const mine = saved?.[0] ?? defaultDeck(this.cards);
    const foe = deck?.[1] ?? this.oppDeck ?? saved?.[1] ?? defaultDeck(this.cards);
    const decks: [LocalDeck, LocalDeck] = [mine, foe];
    if (saved) {
      this.$('d-start').textContent = `내 덱으로 시작 (${decks[0].main.length}장)`;
      if (decks[0].main.length < 40) this.pushLog(`경고: 메인 덱 ${decks[0].main.length}장 (40장 권장)`);
    }

    const codes = [...decks[0].main, ...(decks[0].extra ?? []), ...decks[1].main, ...(decks[1].extra ?? [])];
    this.hint('스크립트 내려받는 중…');
    await this.scripts.preload(SYSTEM_SCRIPTS as unknown as string[]);
    await this.scripts.preloadCards(codes);

    this.hint(`듀얼 생성 중… (스크립트 ${this.scripts.size})`);
    try {
      this.core = await LocalCore.create({
        decks,
        cards: this.cardSource,
        scripts: this.scriptSource,
        onLog: (msg, type) => {
          if (type === 0) this.pushLog(`[core] ${msg}`);
        },
      });
    } catch (e) {
      this.hint(`실패: ${(e as Error).message}`);
      this.busy = false;
      return;
    }

    this.started = true;
    this.busy = false;
    (this.$('d-save') as HTMLButtonElement).disabled = false;
    (this.$('d-surrender') as HTMLButtonElement).disabled = false;
    this.log = [];
    this.state = this.core.snapshot;
    this.setupCanvas();
    this.wire();
    this.resize();
    this.renderPrompt();
    this.pushLog(`듀얼 시작 · 시스템 스크립트 ${this.core.scriptReport.loaded}/${SYSTEM_SCRIPTS.length}`);
    if (this.core.scriptReport.missing.length) {
      this.pushLog(`시스템 스크립트 누락: ${this.core.scriptReport.missing.join(', ')}`);
    }
    const req = this.core.pendingRequest;
    if (req) this.onNeed(req.type, req.payload);
    this.hint(`진행 중 · 스크립트 ${this.scripts.size} · RETRY ${this.core.retries}`);
    this.render();
  }

  private wire(): void {
    const core = this.core!;
    core.on('state', (st) => {
      // ⚠ LocalCore 는 상태 객체를 **제자리에서** 바꾸므로, 비교용 값을 따로 보관해야 한다
      const prev = this.lastEvt;
      this.lastEvt = st.lastEvent;
      this.state = st;
      if (this.lastEvt !== prev) {
        this.soundFor(this.lastEvt);
        this.eventLog(this.lastEvt);
        this.turnBanner();
      }
      this.render();
    });
    core.on('need', (n) => this.onNeed(n.type, n.payload));
    core.on('end', ({ winner }) => {
      this.pushLog(winner === null ? '듀얼 종료' : `승자 P${winner + 1}`);
      this.render();
    });
    core.on('error', (e) => this.pushLog(`오류: ${e.message}`));
  }

  /**
   * 온라인 코어를 이 화면에 붙인다 — 로컬과 **같은 보드/프롬프트 UI**를 재사용한다.
   *
   * 순서가 중요하다: **배선을 먼저**, 카드 DB 로드는 그 다음.
   * (cards.json 이 커서 로드에 수 초 걸리는데, 그 사이 도착한 프롬프트를 놓치면 턴이 멈춘다)
   */
  async attachRemote(core: RemoteCore): Promise<void> {
    // 이전 방의 소켓이 남아 있으면 서버에 유령 세션이 된다 — 먼저 나간다
    if (this.remote && this.remote !== core) {
      try {
        this.remote.leave();
      } catch {
        /* 이미 닫힘 */
      }
    }
    this.stop();
    this.remote = core;
    this.myPlayer = core.selfIndex === 1 ? 1 : 0;
    this.oppName = core.roomState.slots.find((s, i) => s && i !== this.myPlayer)?.name ?? '';
    this.started = true;
    this.state = core.snapshot;
    this.prompt = null;
    this.log = [];
    this.setOnlineChrome(true);
    (this.$('d-start') as HTMLButtonElement).disabled = true;
    (this.$('d-auto') as HTMLInputElement).disabled = true;
    (this.$('d-save') as HTMLButtonElement).disabled = false;
    (this.$('d-surrender') as HTMLButtonElement).disabled = false;
    this.setupCanvas();
    core.on('state', (st) => {
      const prev = this.lastEvt;
      this.lastEvt = st.lastEvent;
      this.state = st;
      // MSG_START 의 playertype 으로 **코어 자리**가 확정된다(선공이 0). 방 자리와 다를 수 있다.
      if (st.me === 0 || st.me === 1) this.myPlayer = st.me;
      if (this.lastEvt !== prev) {
        this.soundFor(this.lastEvt);
        this.eventLog(this.lastEvt);
        this.turnBanner();
      }
      this.render();
    });
    core.on('need', (n) => this.onNeed(n.type, n.payload));
    core.on('end', ({ winner }) => {
      this.pushLog(winner === null ? '듀얼 종료' : `승자 P${winner + 1}`);
      this.render();
    });
    core.on('error', (e) => this.pushLog(`오류: ${e.message}`));
    core.onRoom(() => {
      if (this.remote !== core) return;
      this.renderStatus();
      if (core.roomState.status === 'closed') this.pushLog('방이 닫혔습니다 — [중지] 로 보드에서 나가세요');
    });
    // ⚠ 값은 EDOPro 규약(1=가위, 2=바위, 3=보). 0 을 보내면 서버가 무시해 RPS 가 멈춘다.
    const askRps = (): void =>
      this.showChoice('가위바위보', [
        ['가위', () => core.rps(1)],
        ['바위', () => core.rps(2)],
        ['보', () => core.rps(3)],
      ]);
    const askOrder = (): void =>
      this.showChoice('선공 / 후공', [
        ['선공', () => core.goFirst(true)],
        ['후공', () => core.goFirst(false)],
      ]);
    core.onRps(askRps);
    core.onOrder(askOrder);
    this.resize();
    this.renderPrompt();
    // 붙기 전에 도착한 요청은 renderPrompt 가 덮어쓸 수 있으므로 **마지막에** 다시 띄운다
    if (core.hasRpsRequest) askRps();
    else if (core.hasOrderRequest) askOrder();
    // 늦게 붙어도 **이미 대기 중인 게임 프롬프트**를 잃지 않는다
    const pending = core.pendingRequest;
    if (pending) this.onNeed(pending.type, pending.payload);
    const lp = core.roomState.host ? `LP ${core.roomState.host.startLp}` : '';
    this.pushLog(`온라인 듀얼 · 내 자리 P${this.myPlayer + 1} ${lp}`);
    this.hint('온라인 진행 중');
    this.render();
    // 카드 이름/이미지는 뒤늦게 와도 된다 — 프롬프트는 이미 뜬 상태로 갱신만 한다
    void this.ensureData().then(() => {
      if (this.remote !== core) return;
      this.render();
      this.renderPrompt();
    });
  }

  /** 단순 선택(가위바위보·선공/후공) — 프롬프트 모델을 쓰지 않고 버튼만 띄운다. */
  private showChoice(title: string, options: Array<[string, () => void]>): void {
    const box = this.$('d-prompt');
    this.choosing = true;
    box.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'prompt-head';
    head.textContent = title;
    box.appendChild(head);
    for (const [label, fn] of options) {
      const b = document.createElement('button');
      b.textContent = label;
      b.addEventListener('click', () => {
        this.choosing = false;
        box.innerHTML = '';
        fn();
      });
      box.appendChild(b);
    }
    this.pushLog(title);
  }

  /** 온라인 코어 분리(패널에서 나갈 때) */
  detachRemote(): void {
    this.remote = null;
    this.setOnlineChrome(false);
    this.stop();
  }

  /** 온라인에서는 로컬 전용 조작(덱 선택·자동·체인 모드)을 숨긴다 */
  private setOnlineChrome(on: boolean): void {
    for (const id of ['d-start', 'd-ydk', 'd-ydk2', 'd-auto', 'd-chain']) {
      const el = this.root.querySelector(`#${id}`) as HTMLElement | null;
      if (el) el.style.display = on ? 'none' : '';
    }
  }

  /** 자동 정책용 컨텍스트(공격력 조회 + 상대 최고 공격력) */
  private autoCtx(): { atk: (c: number) => number; enemyAtk: number } {
    const atk = (code: number) => this.cards.get(code)?.atk ?? 0;
    let enemyAtk = 0;
    const st = this.state;
    if (st) for (const c of st.mzone[1]) if (c !== null) enemyAtk = Math.max(enemyAtk, atk(c));
    return { atk, enemyAtk };
  }

  /** 턴 시작 배너 — "내 차례" 가 한눈에 보이게 */
  private turnBanner(): void {
    const st = this.state;
    if (!st || !this.lastEvt.startsWith('TURN')) return;
    const mine = st.activePlayer === this.myPlayer;
    this.banner = { text: mine ? '내 차례' : `P${st.activePlayer + 1} 차례`, at: performance.now() };
    this.animateBanner();
  }

  /** 상태 이벤트 → 사람이 읽는 로그 한 줄 */
  private eventLog(ev: string): void {
    if (!ev) return;
    const nm = (code: number): string => cardById(code)?.name ?? String(code);
    const m = /^(TURN|PHASE|DRAW|SUMMON|SPSUMMON|SET|CHAIN|POS|DMG|RECOVER|LP|WIN|START|MOVE)\b\s*(.*)$/.exec(ev);
    if (!m) return;
    const [, kind, rest] = m;
    const code = Number(rest);
    const name = Number.isFinite(code) && code > 0 ? nm(code) : '';
    switch (kind) {
      case 'START':
        this.pushLog('— 듀얼 시작 —');
        break;
      case 'TURN':
        this.pushLog(`턴 ${rest}`);
        break;
      case 'PHASE':
        this.pushLog(`— ${PHASE_KO[rest] ?? rest} —`);
        break;
      case 'DRAW':
        this.pushLog(`드로우 ${rest.replace('P', 'P').replace(' x', ' ×')}`);
        break;
      case 'SUMMON':
        this.pushLog(`소환 · ${name}`);
        break;
      case 'SPSUMMON':
        this.pushLog(`특수소환 · ${name}`);
        break;
      case 'SET':
        this.pushLog(`세트 · ${name}`);
        break;
      case 'CHAIN':
        this.pushLog(`발동 · ${name}`);
        break;
      case 'POS':
        this.pushLog(`표시 변경 · ${name}`);
        break;
      case 'DMG':
      case 'RECOVER':
      case 'LP':
        this.pushLog(rest ? `${kind} ${rest}` : kind);
        break;
      case 'WIN':
        this.pushLog(`승부 · ${rest}`);
        break;
      default:
        break;
    }
  }

  /** 상태 이벤트 → 원본 SE */
  private soundFor(ev: string): void {    if (!ev) return;
    if (ev.startsWith('TURN')) return playSfx('nextturn');
    if (ev.startsWith('PHASE')) {
      const key = ev.slice(6).trim();
      this.banner = { text: PHASE_KO[key] ?? key, at: performance.now() };
      this.animateBanner();
      return playSfx('phase');
    }
    if (ev.startsWith('DRAW')) return playSfx('draw');
    if (ev.startsWith('SUMMON') || ev.startsWith('SPSUMMON')) return playSfx('set');
    if (ev.startsWith('SET')) return playSfx('set');
    if (ev.startsWith('CHAIN')) return playSfx('activate');
    if (ev.startsWith('DMG')) return playSfx('damage');
    if (ev.startsWith('RECOVER')) return playSfx('gainlp');
  }

  private stop(): void {
    this.core?.dispose();
    this.core = null;
    this.remote = null;
    this.setOnlineChrome(false);
    this.started = false;
    this.prompt = null;
    this.choosing = false;
    this.sel.clear();
    this.state = null;
    (this.$('d-save') as HTMLButtonElement).disabled = true;
    (this.$('d-surrender') as HTMLButtonElement).disabled = true;
    this.render();
    this.hint('중지됨');
  }

  /** 현재까지의 패킷을 리플레이 뷰어 형식(.json)으로 저장 */
  private saveReplay(): void {
    if (this.remote) {
      const bytes = this.remote.takeReplay();
      if (!bytes) {
        this.pushLog('서버 리플레이를 아직 받지 못했습니다');
        return;
      }
      const blob = new Blob([bytes as BlobPart], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `online-${Date.now()}.yrp`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      this.pushLog('온라인 리플레이 원본을 저장했습니다');
      return;
    }
    if (!this.core) return;
    const packets = this.core.recorded();
    if (!packets.length) {
      this.pushLog('저장할 패킷이 없습니다');
      return;
    }
    const b64 = (u8: Uint8Array): string => {
      let s = '';
      for (let i = 0; i < u8.length; i += 4096) {
        s += String.fromCharCode(...u8.subarray(i, i + 4096));
      }
      return btoa(s);
    };
    const name = `local-${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)}.json`;
    const json = {
      file: name,
      names: ['나', '상대'],
      turns: this.state?.turn ?? 0,
      packets: packets.map((p) => [p.message, b64(p.data)]),
    };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(json)], { type: 'application/json' }));
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
    this.pushLog(`리플레이 저장: ${name} (${packets.length}패킷)`);
  }

  /* ---------------- 입력 ---------------- */
  private onNeed(type: number, payload: Uint8Array): void {
    const p = decodePrompt(type, payload);
    if (!p) return;
    // 온라인: **내 자리 프롬프트만** 처리한다. 서버가 양쪽 스트림을 보내므로
    // 상대 프롬프트에 응답하면 프로토콜이 깨진다.
    if (this.remote && 'player' in p && p.player !== this.myPlayer) {
      this.pushLog(`${p.kind} (P${p.player + 1}) — 상대 처리`);
      return;
    }
    this.prompt = p;
    this.choosing = false;
    this.highlight = promptZones(p);
    this.sel.clear();
    this.sortOrder = [];
    this.pushLog(`${p.kind}${'player' in p ? ` (P${p.player + 1})` : ''}`);
    this.renderPrompt();

    // 체인 모드: off / pause(이번 턴) 이면 내 체인 요청을 자동 패스 (온라인은 자동 금지)
    if (!this.remote && p.kind === 'chain' && p.player === this.myPlayer && !p.forced && this.shouldAutoPass()) {
      window.setTimeout(() => this.respond(encodeIndex(-1)), 40);
      return;
    }

    // 로컬에서만 자동 응답(온라인은 반드시 사람이 응답)
    const autoNow = !this.remote && (p.player !== this.myPlayer || this.auto);
    if (autoNow) {
      this.busy = true;
      window.setTimeout(() => {
        this.busy = false;
        this.respond(autoChoice(p, this.autoCtx()));
      }, p.player === 1 ? 180 : 60);
    }
  }

  private shouldAutoPass(): boolean {
    if (this.chainMode === 'off') return true;
    if (this.chainMode === 'pause') return this.state?.turn === this.pauseTurn;
    return false;
  }

  /** 모드 변경 직후, 이미 떠 있는 체인 프롬프트를 처리 */
  private maybeAutoPass(): void {
    const p = this.prompt;
    if (this.remote) return;
    if (!p || p.kind !== 'chain' || p.player !== this.myPlayer || p.forced) return;
    if (this.shouldAutoPass()) this.respond(encodeIndex(-1));
  }

  private respond(bytes: Uint8Array): void {
    if ((!this.core && !this.remote) || !this.prompt) return;
    const core = this.core;
    const prompt = this.prompt;
    void prompt;
    // ⚠ 순서 중요: core.respond() 가 즉시 다음 need 를 emit 하므로,
    //    먼저 현재 프롬프트를 비우고 나서 응답해야 새 프롬프트가 지워지지 않는다.
    this.prompt = null;
    this.sel.clear();
    this.highlight = [];
    this.renderPrompt();
    if (this.remote) this.remote.respond(bytes);
    else core!.respond(bytes);
    this.render();
  }

  /* ---------------- 프롬프트 UI ---------------- */
  private renderPrompt(): void {
    const box = this.$('d-prompt');
    const p = this.prompt;
    if (!p && this.choosing) return;
    box.innerHTML = '';
    if (!p) {
      const wait = this.remote?.waitingFor;
      const msg = !this.started
        ? '아직 시작하지 않았습니다'
        : wait !== null && wait !== undefined
          ? `P${wait + 1} 선택 중…`
          : '대기 중…';
      box.innerHTML = `<span class="tag">${msg}</span>`;
      return;
    }
    if (this.busy && (p.player === 1 || this.auto)) {
      box.innerHTML = `<span class="tag">자동 처리 중…</span>`;
      return;
    }

    const add = (label: string, fn: () => void, cls = '') => {
      const b = document.createElement('button');
      b.textContent = label;
      if (cls) b.className = cls;
      b.addEventListener('click', fn);
      box.appendChild(b);
      return b;
    };
    const title = (t: string) => {
      const d = document.createElement('div');
      d.className = 'tag';
      d.style.marginBottom = '6px';
      d.textContent = t;
      box.appendChild(d);
    };
    /** 구역 머리글(버튼 줄을 끊어 읽기 쉽게) */
    const section = (t: string) => {
      const d = document.createElement('div');
      d.className = 'tag';
      d.style.flex = '1 0 100%';
      d.style.marginTop = '4px';
      d.style.color = 'var(--fg2)';
      d.textContent = t;
      box.appendChild(d);
    };
    const name = (code: number) => cardById(code)?.name ?? String(code);
    const locTag = (loc: number): string =>
      loc & 0x2 ? '패' : loc & 0x4 ? '필드' : loc & 0x8 ? '마함' : loc & 0x10 ? '묘지' : loc & 0x20 ? '제외' : loc & 0x40 ? '엑덱' : loc & 0x1 ? '덱' : '';
    /** 효과 desc → 사람이 읽는 문구(없으면 null) */
    const eff = (desc: bigint | number): string | null => effectText(desc);
    const withEff = (code: number, desc?: bigint | number): string => {
      const t = desc !== undefined ? eff(desc) : null;
      return t ? `${name(code)} · ${t}` : name(code);
    };

    switch (p.kind) {
      case 'idle': {
        title(`메인 페이즈 · ${p.player === this.myPlayer ? '내 차례' : '상대 차례'}`);
        if (p.summon.length) {
          section('일반 소환');
          p.summon.forEach((c, i) => add(`소환 ${name(c.code)}`, () => this.respond(encodeIdle(0, i))));
        }
        if (p.spsummon.length) {
          section('특수 소환');
          p.spsummon.forEach((c, i) => add(`특수소환 ${name(c.code)}`, () => this.respond(encodeIdle(1, i))));
        }
        if (p.activate.length) {
          section('발동');
          p.activate.forEach((c, i) =>
            add(`▶ ${withEff(c.code, c.desc)}`, () => this.respond(encodeIdle(5, i)), 'primary'),
          );
        }
        if (p.mset.length || p.sset.length) {
          section('세트');
          p.mset.forEach((c, i) => add(`세트 ${name(c.code)}`, () => this.respond(encodeIdle(3, i))));
          p.sset.forEach((c, i) => add(`마함세트 ${name(c.code)}`, () => this.respond(encodeIdle(4, i))));
        }
        if (p.poschange.length) {
          section('표시 변경');
          p.poschange.forEach((c, i) => add(`표시변경 ${name(c.code)}`, () => this.respond(encodeIdle(2, i))));
        }
        section('페이즈');
        if (p.toBp) add('배틀 페이즈 →', () => this.respond(encodeIdle(6, 0)));
        if (p.canShuffle) add('패 셔플', () => this.respond(encodeIdle(8, 0)));
        if (p.toEp) add('턴 종료', () => this.respond(encodeIdle(7, 0)), 'primary');
        break;
      }
      case 'battle': {
        title(`배틀 페이즈 · ${p.player === this.myPlayer ? '내 차례' : '상대 차례'}`);
        if (p.activate.length) {
          section('발동');
          p.activate.forEach((c, i) =>
            add(`▶ ${withEff(c.code, c.desc)}`, () => this.respond(encodeBattle(0, i)), 'primary'),
          );
        }
        if (p.attack.length) {
          section('공격');
          p.attack.forEach((c, i) =>
            add(`공격 ${name(c.code)}${p.direct[i] ? ' (직접)' : ''}`, () => this.respond(encodeBattle(1, i))),
          );
        }
        section('페이즈');
        if (p.toM2) add('메인2 →', () => this.respond(encodeBattle(2, 0)));
        if (p.toEp) add('턴 종료', () => this.respond(encodeBattle(3, 0)), 'primary');
        break;
      }
      case 'card':
      case 'tribute':
      case 'sum': {
        const items: CardEntry[] = p.kind === 'sum' ? [...p.must, ...p.cards] : p.cards;
        const locked = p.kind === 'sum' ? p.must.length : 0;
        const min = p.kind === 'card' ? p.min : p.kind === 'tribute' ? p.min : p.min;
        const max = p.kind === 'card' ? p.max : p.kind === 'tribute' ? p.max : p.max;
        title(`${p.kind === 'tribute' ? '제물' : p.kind === 'sum' ? '소재' : '카드'} 선택 · ${min}~${max}장`);
        items.forEach((c, i) => {
          const isLocked = i < locked;
          const tag = locTag(c.loc);
          const b = add(`${this.sel.has(i) ? '✓ ' : ''}${name(c.code)}${tag ? ` [${tag}]` : ''}`, () => {
            if (isLocked) return;
            if (this.sel.has(i)) this.sel.delete(i);
            else if (this.sel.size < max) this.sel.add(i);
            this.renderPrompt();
          });
          if (isLocked) b.className = 'sel-locked';
        });
        const ok = add(`선택 완료 (${this.sel.size})`, () => {
          const idx = [...this.sel].filter((i) => i >= locked).map((i) => i - locked);
          this.respond(encodeCards(idx));
        }, 'primary');
        ok.toggleAttribute('disabled', this.sel.size < min);
        if (p.cancelable && min === 0) add('취소', () => this.respond(encodeCards([], true)));
        break;
      }
      case 'unselect': {
        title('카드 선택/해제');
        p.select.forEach((c, i) => add(`${name(c.code)}`, () => this.respond(encodeUnselect(0, i))));
        p.unselect.forEach((c, i) =>
          add(`${name(c.code)} (해제)`, () => this.respond(encodeUnselect(1, p.select.length + i))),
        );
        if (p.finishable || p.cancelable) add('완료', () => this.respond(encodeUnselect(-1, 0)), 'primary');
        break;
      }
      case 'chain': {
        title(`체인 ${p.forced ? '(강제)' : ''} — 발동할 효과를 고르세요`);
        p.chains.forEach((c, i) => add(`${withEff(c.code, c.desc)}`, () => this.respond(encodeIndex(i)), 'primary'));
        if (!p.forced) add('체인 없음 (패스)', () => this.respond(encodeIndex(-1)));
        break;
      }
      case 'effectyn': {
        const t = eff(p.desc);
        title(`${name(p.code)}${t ? ` — ${t}` : ' 효과'}${p.desc && !t ? ` (desc ${p.desc})` : ''}`);
        add('발동', () => this.respond(encodeYesNo(true)), 'primary');
        add('하지 않음', () => this.respond(encodeYesNo(false)));
        break;
      }
      case 'yesno': {
        const t = eff(p.desc);
        title(t ? `예 / 아니오 — ${t}` : '예 / 아니오');
        add('예', () => this.respond(encodeYesNo(true)), 'primary');
        add('아니오', () => this.respond(encodeYesNo(false)));
        break;
      }
      case 'option':
      case 'number':
      case 'cardcode':
        title(p.kind === 'cardcode' ? '카드 선언' : p.kind === 'number' ? '숫자 선언' : '옵션 선택');
        p.options.forEach((opt, i) => {
          const txt = p.kind === 'option' ? eff(opt) : null;
          const label =
            p.kind === 'cardcode' ? name(Number(opt)) : p.kind === 'number' ? String(opt) : (txt ?? `옵션 ${i + 1}`);
          add(label, () => this.respond(encodeIndex(i)), 'primary');
        });
        break;
      case 'position':
        title(`${name(p.code)} · 표시 형식`);
        if (p.positions & 0x1) add('앞면 공격', () => this.respond(encodePosition(0x1)), 'primary');
        if (p.positions & 0x2) add('앞면 수비', () => this.respond(encodePosition(0x2)));
        if (p.positions & 0x4) add('뒷면 수비', () => this.respond(encodePosition(0x4)));
        break;
      case 'place': {
        title(`${p.disfield ? '존 지정(금지)' : '존 선택'} · ${p.count}개`);
        const zones: Array<{ ctrl: number; loc: number; seq: number }> = [];
        for (let ctrl = 0; ctrl <= 1; ctrl++) {
          for (let seq = 0; seq < 7; seq++) {
            const bit = (1 << (seq + (ctrl ? 16 : 0))) >>> 0;
            if (p.disfield ? (p.flag & bit) !== 0 : (p.flag & bit) === 0) zones.push({ ctrl, loc: LOC_M, seq });
          }
          for (let seq = 0; seq < 8; seq++) {
            const bit = (1 << (8 + seq + (ctrl ? 16 : 0))) >>> 0;
            if (p.disfield ? (p.flag & bit) !== 0 : (p.flag & bit) === 0) zones.push({ ctrl, loc: LOC_S, seq });
          }
        }
        zones.forEach((z, i) => {
          const who = z.ctrl === this.myPlayer ? '내' : '상대';
          const label = `${who} ${z.loc === LOC_M ? '몬스터' : '마함'} ${z.seq + 1}`;
          add(`${this.sel.has(i) ? '✓ ' : ''}${label}`, () => {
            if (this.sel.has(i)) this.sel.delete(i);
            else if (this.sel.size < p.count) this.sel.add(i);
            this.renderPrompt();
          });
        });
        const ok = add('확정', () => this.respond(encodePlaces([...this.sel].map((i) => zones[i]!))), 'primary');
        ok.toggleAttribute('disabled', this.sel.size !== p.count);
        break;
      }
      case 'sort': {
        if (this.sortOrder.length !== p.cards.length) this.sortOrder = p.cards.map((_, k) => k);
        title('순서 지정 — ▲▼ 로 변경');
        this.sortOrder.forEach((cardIdx, pos) => {
          const row = document.createElement('div');
          row.className = 'sort-row';
          const label = document.createElement('span');
          label.textContent = `${pos + 1}. ${name(p.cards[cardIdx]!.code)}`;
          const up = document.createElement('button');
          up.textContent = '▲';
          up.addEventListener('click', () => this.moveSort(pos, -1));
          const down = document.createElement('button');
          down.textContent = '▼';
          down.addEventListener('click', () => this.moveSort(pos, 1));
          row.append(label, up, down);
          box.appendChild(row);
        });
        add('확정', () => this.respond(encodeSort(this.sortOrder)), 'primary');
        break;
      }
      case 'counter': {
        title(`코인 ${p.count}개 배치`);
        const counts = new Array(p.cards.length).fill(0);
        let left = p.count;
        p.cards.forEach((c, i) => {
          const label = () => `${name(c.code)} (${counts[i]}/${c.counters})`;
          const b = add(label(), () => {
            if (left <= 0 || counts[i] >= c.counters) return;
            counts[i]++;
            left--;
            b.textContent = label();
          });
        });
        add('자동 분배', () => {
          let need = p.count;
          p.cards.forEach((c, i) => {
            const take = Math.max(0, Math.min(need, c.counters));
            counts[i] = take;
            need -= take;
          });
          this.respond(encodeCounters(counts));
        });
        add('확정', () => this.respond(encodeCounters(counts)), 'primary');
        break;
      }
      case 'confirm':
        title(`${p.deckTop ? '덱 위' : '카드'} 확인 · ${p.cards.map((c) => name(c.code)).join(', ') || '—'}`);
        add('확인', () => this.respond(encodeAck()), 'primary');
        break;
      case 'rps':
        title('가위바위보');
        add('가위', () => this.respond(encodeIndex(1)), 'primary');
        add('바위', () => this.respond(encodeIndex(2)));
        add('보', () => this.respond(encodeIndex(3)));
        break;
      case 'race':
      case 'attrib': {        title(`${p.kind === 'race' ? '종족' : '속성'} 선언 (${p.count}개)`);
        const bits = p.kind === 'race' ? 64 : 32;
        for (let i = 0; i < bits; i++) {
          const on = p.kind === 'race' ? ((p.available >> BigInt(i)) & 1n) === 1n : ((p.available >>> i) & 1) === 1;
          if (!on) continue;
          const bit = 1 << i;
          const label = p.kind === 'race' ? (RACE_NAMES[bit] ?? `종족 ${i}`) : (ATTR_NAMES[bit] ?? `속성 ${i}`);
          add(label, () => this.respond(p.kind === 'race' ? encodeRace(1n << BigInt(i)) : encodeAttrib(bit)));
        }
        break;
      }
    }
  }

  /* ---------------- 렌더 ---------------- */
  private moveSort(pos: number, dir: number): void {
    const to = pos + dir;
    if (to < 0 || to >= this.sortOrder.length) return;
    const a = this.sortOrder;
    const tmp = a[pos]!;
    a[pos] = a[to]!;
    a[to] = tmp;
    this.renderPrompt();
  }

  private setupCanvas(): void {
    if (this.gl) return;
    this.gl = new BoardRenderer(this.root.querySelector('#d-gl') as HTMLCanvasElement);
    this.fx = (this.root.querySelector('#d-fx') as HTMLCanvasElement).getContext('2d')!;
  }

  /** 탭이 보일 때 호출 — 캔버스 크기를 다시 잡는다 */
  show(): void {
    this.resize();
  }

  private resize(): void {
    if (!this.gl || !this.fx) return;
    const stage = this.root.querySelector('#d-stage') as HTMLElement;
    if (!stage) return;
    const w = Math.max(360, stage.clientWidth);
    // 화면 안에 들어오게 — 세로가 넘치면 아래 패가 잘린다
    const avail = window.innerHeight - stage.getBoundingClientRect().top - 18;
    const h = Math.round(Math.max(360, Math.min(900, w * 0.8, Math.max(380, avail))));
    stage.style.height = h + 'px';
    this.gl.resize(w, h);
    const c = this.root.querySelector('#d-fx') as HTMLCanvasElement;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    c.style.width = w + 'px';
    c.style.height = h + 'px';
    this.render();
  }

  private render(): void {
    if (!this.fx) return;
    const stage = this.root.querySelector('#d-stage') as HTMLElement;
    if (!stage) return;
    const w = Math.max(360, stage.clientWidth);
    const h = Number(stage.style.height.replace('px', '')) || 420;
    const base = layoutField(w, h);
    const layout = this.myPlayer === 1 ? mirrorField(base) : base;
    this.layout = layout;
    this.gl?.draw([]);

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const fx = this.fx;
    fx.save();
    fx.scale(dpr, dpr);
    const banner = this.banner;
    const alpha = banner ? Math.max(0, 1 - (performance.now() - banner.at) / 1400) : 0;
    const mine = '나';
    const foe = this.oppName || '상대';
    const names: [string, string] = this.myPlayer === 0 ? [mine, foe] : [foe, mine];
    drawBoard(fx, w, h, layout, this.state, {
      names,
      highlight: this.highlight,
      stats: this.core?.stats ?? this.remote?.stats,
      banner: banner && alpha > 0 ? { text: banner.text, alpha } : undefined,
      self: this.myPlayer,
    });
    fx.restore();

    if (!this.prompt) this.renderPrompt();
    this.renderStatus();
  }

  /** 배너 페이드아웃 애니메이션 */
  private animateBanner(): void {
    const step = () => {
      if (!this.banner) return;
      this.render();
      if (performance.now() - this.banner.at < 1450) requestAnimationFrame(step);
      else {
        this.banner = null;
        this.render();
      }
    };
    requestAnimationFrame(step);
  }

  private renderStatus(): void {
    const s = this.state;
    const box = this.$('d-status');
    if (!s) {
      box.innerHTML = '<span class="tag">—</span>';
      return;
    }
    const row = (k: string, v: string) => `<div class="kv"><b>${k}</b><span>${v}</span></div>`;
    const label = (side: number) => (side === this.myPlayer ? '나' : this.oppName || '상대');
    const p1 = `P1 · ${label(0)}`;
    const p2 = `P2 · ${label(1)}`;
    const wait = this.remote?.waitingFor;
    box.innerHTML =
      row(p1, `LP ${s.lp[0]} · 덱 ${s.deck[0]} · 패 ${s.hand[0].length} · 묘지 ${s.grave[0].length} · 제외 ${s.banished[0].length}`) +
      row(p2, `LP ${s.lp[1]} · 덱 ${s.deck[1]} · 패 ${s.hand[1].length} · 묘지 ${s.grave[1].length} · 제외 ${s.banished[1].length}`) +
      row('턴 / 페이즈', `${s.turn} · ${phaseName(s.phase)}${s.turn ? ` · ${s.activePlayer === this.myPlayer ? '내 차례' : '상대 차례'}` : ''}`) +
      row('마지막', s.lastEvent || '—') +
      (wait !== undefined && wait !== null ? row('대기', `P${wait + 1} 선택 중…`) : '') +
      (this.remote
        ? row('진단', `온라인 · 코어 P${this.myPlayer + 1} · 수신 ${this.remote.length} 패킷`)
        : this.core
          ? row('진단', `패킷 ${this.core.length} · RETRY ${this.core.retries} · 스크립트 ${this.scripts.size}`)
          : '') +
      (this.remote?.roomState.timeLeft !== undefined
        ? row('남은 시간', `P${(this.remote.roomState.timePlayer ?? 0) + 1} · ${this.remote.roomState.timeLeft}초`)
        : '');
  }

  private pushLog(msg: string): void {
    this.log.push(msg);
    if (this.log.length > 200) this.log.shift();
    const box = this.root.querySelector('#d-log');
    if (box) box.innerHTML = this.log.slice(-40).map((l) => `<div>${l}</div>`).join('');
    box?.scrollTo({ top: box.scrollHeight });
  }

  private hint(msg: string): void {
    const el = this.root.querySelector('#d-hint');
    if (el) el.textContent = msg;
  }
}

/* ---------------- 덱 ---------------- */
const DECK_KEY = 'edopro.deck';

/** 덱 편집기가 localStorage 에 저장한 덱 (없으면 null) */
export function savedDeckPair(): LocalDeck[] | null {
  try {
    const j = JSON.parse(localStorage.getItem(DECK_KEY) ?? 'null') as
      | { main?: number[]; extra?: number[]; side?: number[] }
      | null;
    if (!j || !Array.isArray(j.main) || j.main.length === 0) return null;
    const deck: LocalDeck = { main: j.main, extra: j.extra ?? [] };
    return [deck, deck];
  } catch {
    return null;
  }
}

export function parseYdk(txt: string): LocalDeck[] {
  // 파서는 `data/ydk.ts` 한 곳 — 로컬 듀얼은 같은 덱을 양쪽에 복제하고 사이드는 버린다.
  const parsed = parseYdkDeck(txt);
  const one: LocalDeck = { main: parsed.main, extra: parsed.extra };
  return [one, { main: [...parsed.main], extra: [...parsed.extra] }];
}

/** 카드 DB 에서 쓸만한 기본 덱(몬스터 위주 40장)을 만든다 */
export function defaultDeck(cards: Map<number, Card>): LocalDeck {
  const pool: number[] = [];
  for (const c of cards.values()) {
    if ((c.type & 0x1) === 0) continue; // 몬스터
    if (c.type & (0x40 | 0x2000 | 0x800000 | 0x4000000 | 0x80000)) continue; // 엑스트라/의식 제외
    if (c.level < 1 || c.level > 4) continue;
    if (c.atk < 1000) continue;
    pool.push(c.id);
    if (pool.length >= 14) break;
  }
  const main: number[] = [];
  for (const code of pool) {
    main.push(code, code, code);
    if (main.length >= 40) break;
  }
  return { main: main.slice(0, 40), extra: [] };
}







