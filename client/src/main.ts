/**
 * 뷰어 — ICore(ReplayCore) + WebGL2 필드(표준 배치) + 2D 텍스트 오버레이 + 덱 편집 탭.
 * 필드 좌표는 render/field.ts 가 단일 소스(docs/YGO-FIELD-LAYOUT.md).
 */
import { phaseName, type DuelState } from './engine/state.ts';
import type { ReplayPacket } from './engine/yrpx.ts';
import { ReplayCore } from './core/ReplayCore.ts';
import { BoardRenderer } from './render/BoardRenderer.ts';
import { layoutField, mirrorField } from './render/field.ts';
import { drawBoard } from './render/board.ts';
import { onAssetLoad } from './render/assets.ts';
import { DeckEditor } from './ui/DeckEditor.ts';
import { DataPanel } from './ui/DataPanel.ts';
import { DuelScreen } from './ui/DuelScreen.ts';
import { OnlinePanel } from './ui/OnlinePanel.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

interface ReplayJson {
  file: string;
  names: string[];
  turns: number;
  packets: Array<[number, string]>;
}

function b64ToU8(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

let gl: BoardRenderer;
let fx: CanvasRenderingContext2D;
let core: ReplayCore | null = null;
let state: DuelState | null = null;
let names: string[] = [];
let fileName = '';
let timer: number | null = null;
let speed = 20;
/** 턴 시작 패킷 위치(MSG_NEW_TURN 다음 인덱스) */
let turnAt: number[] = [];
/** 마지막 렌더의 레이아웃/자리 — 호버 확대용 */
let lastLayout: ReturnType<typeof layoutField> | null = null;
let lastSelf = 0;

function stageSize(): { w: number; h: number } {
  const el = $('stage');
  const parent = el.parentElement?.clientWidth ?? el.clientWidth;
  const avail = window.innerHeight - el.getBoundingClientRect().top - 18;
  // 필드는 10:8 — 가로로 넓은 화면에서도 **매트 비율에 맞춰** 가운데에 둔다
  const w = Math.max(380, Math.min(parent, Math.max(420, avail) * 1.25));
  return { w, h: Math.round(w * 0.8) };
}

function setup(): void {
  gl = new BoardRenderer($<HTMLCanvasElement>('gl'));
  fx = $<HTMLCanvasElement>('fx').getContext('2d')!;
  window.addEventListener('resize', resize);
  resize();

  // 카드 확대 — 필드 카드 위에 마우스를 올리면 원본 이미지
  const stage = $('stage');
  const zoom = document.createElement('img');
  zoom.id = 'zoom';
  zoom.alt = '';
  zoom.style.cssText =
    'position:absolute;width:196px;max-height:78%;object-fit:contain;border-radius:8px;' +
    'border:1px solid rgba(232,200,122,.5);box-shadow:0 8px 28px rgba(0,0,0,.6);' +
    'pointer-events:none;opacity:0;transition:opacity 90ms ease;background:#0a0b0d';
  stage.appendChild(zoom);
  stage.addEventListener('mousemove', (e) => hoverCard(e, zoom));
  stage.addEventListener('mouseleave', () => {
    zoom.style.opacity = '0';
  });
}

function hoverCard(e: MouseEvent, img: HTMLImageElement): void {
  if (!lastLayout || !state) return;
  const r = $('stage').getBoundingClientRect();
  const x = e.clientX - r.left;
  const y = e.clientY - r.top;
  const show = (code: number, side: number, i: number, rect: { x: number; y: number; w: number; h: number }, set: boolean) => {
    // 상대의 뒷면 카드는 정체를 숨긴다
    if (set && side !== lastSelf) return false;
    if (code <= 0) return false;
    img.src = `/data/pics/${code}.jpg`;
    img.style.left = x > r.width / 2 ? '12px' : `${Math.max(12, r.width - 212)}px`;
    img.style.top = '50%';
    img.style.transform = 'translateY(-50%)';
    img.style.opacity = '1';
    void rect;
    return true;
  };
  for (let side = 0; side <= 1; side++) {
    for (let i = 0; i < 7; i++) {
      const z = lastLayout.zones[`m${side}-${i}`];
      if (!z || x < z.x || x > z.x + z.w || y < z.y || y > z.y + z.h) continue;
      const code = state.mzone[side][i] ?? 0;
      const set = ((state.mpos[side]?.[i] ?? 0) & 0x8) !== 0;
      if (show(code, side, i, z, set)) return;
    }
    for (let i = 0; i < 6; i++) {
      const z = lastLayout.zones[`s${side}-${i}`];
      if (!z || x < z.x || x > z.x + z.w || y < z.y || y > z.y + z.h) continue;
      const code = state.szone[side][i] ?? 0;
      const set = ((state.spos[side]?.[i] ?? 0) & 0x8) !== 0;
      if (show(code, side, i, z, set)) return;
    }
  }
  img.style.opacity = '0';
}

function resize(): void {
  const { w, h } = stageSize();
  const el = $('stage');
  el.style.width = w + 'px';
  el.style.margin = '0 auto';
  el.style.height = h + 'px';
  gl.resize(w, h);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const c = $<HTMLCanvasElement>('fx');
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  c.style.width = w + 'px';
  c.style.height = h + 'px';
  draw();
}

function draw(): void {
  if (!fx) return;
  const { w, h } = stageSize();
  const self = state && (state.me === 0 || state.me === 1) ? state.me : 0;
  const base = layoutField(w, h);
  const layout = self === 1 ? mirrorField(base) : base;
  lastLayout = layout;
  lastSelf = self;
  gl.draw([]);

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  fx.save();
  fx.scale(dpr, dpr);
  drawBoard(fx, w, h, layout, state, { names, self });
  fx.restore();
}


function setName(id: string, v: string): void {
  $(id).textContent = v;
}

function renderSummary(): void {
  if (!core || !state) return;
  setName('s-file', `${fileName || '—'} · ${core.length.toLocaleString()}패킷`);
  setName('s-names', names.filter(Boolean).join('  vs  ') || '—');
  setName('s-count', `${core.cursor.toLocaleString()} / ${core.length.toLocaleString()}`);
  setName('s-lp', `${state.lp[0]} / ${state.lp[1]}`);
  setName('s-win', state.winner === null ? '—' : `P${state.winner + 1} (reason ${state.winReason})`);
  setName('s-event', state.lastEvent || '—');
  const seek = $<HTMLInputElement>('seek');
  seek.max = String(core.length);
  seek.value = String(core.cursor);
}

async function load(files: FileList | null): Promise<void> {
  if (!files?.length) return;
  const f = files[0]!;
  let packets: ReplayPacket[] = [];
  let nm: string[] = [];
  try {
    if (/\.json$/i.test(f.name)) {
      const j = JSON.parse(await f.text()) as ReplayJson;
      packets = j.packets.map(([m, b]) => ({ message: m, data: b64ToU8(b) }));
      nm = j.names;
    } else if (/\.yrp/i.test(f.name)) {
      // .yrpX 는 raw LZMA1 — 브라우저 대신 서버 API(/api/replay/decode)가 풀어 JSON 으로 준다
      const res = await fetch('/api/replay/decode', {
        method: 'POST',
        headers: { 'X-Filename': encodeURIComponent(f.name) },
        body: new Uint8Array(await f.arrayBuffer()),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(j.error || `HTTP ${res.status}`);
      }
      const j = (await res.json()) as ReplayJson;
      packets = j.packets.map(([m, b]) => ({ message: m, data: b64ToU8(b) }));
      nm = j.names;
    } else {
      throw new Error('지원하지 않는 파일입니다 (.yrpX / .json)');
    }
  } catch (e) {
    setName('hint', /해제기|LZMA|API/i.test((e as Error).message)
      ? `${f.name}: ${(e as Error).message} — 리플레이 해제 API(/api/replay/decode) 확인`
      : `${f.name}: ${(e as Error).message}`);
    return;
  }
  core?.dispose();
  core = new ReplayCore(packets);
  names = nm;
  fileName = f.name;
  turnAt = [];
  packets.forEach((p, i) => {
    if (p.message === 40) turnAt.push(i + 1);
  });
  core.on('state', (st) => {
    state = st;
    draw();
    renderSummary();
  });
  core.seek(0);
  setName('hint', `${packets.length.toLocaleString()}패킷 로드 · 재생/스텝 가능`);
}

function togglePlay(): void {
  if (!core) return;
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
    $('play').textContent = '▶ 재생';
    return;
  }
  $('play').textContent = '■ 정지';
  if (core.cursor >= core.length) core.seek(0);
  timer = window.setInterval(() => {
    if (!core) return;
    if (core.cursor >= core.length) {
      clearInterval(timer!);
      timer = null;
      $('play').textContent = '▶ 재생';
      return;
    }
    core.seek(core.cursor + speed);
  }, 50);
}

function boot(): void {
  setup();
  onAssetLoad(() => draw());
  setName('hint', '리플레이(.yrpX / .json)를 선택하거나 화면에 끌어다 놓으세요');

  let deck: DeckEditor | null = null;
  let data: DataPanel | null = null;
  let duel: DuelScreen | null = null;
  let online: OnlinePanel | null = null;

  // 탭 전환은 한 곳에서 — 클릭과 해시 딥링크(#online)가 같은 경로를 쓴다
  const activate = (tab: string): void => {
    const btn = document.querySelector<HTMLButtonElement>(`nav .tab[data-tab="${tab}"]`);
    if (!btn) return;
    document.querySelectorAll('nav .tab').forEach((b) => b.classList.toggle('active', b === btn));
    $('tab-replay').classList.toggle('hidden', tab !== 'replay');
    $('tab-deck').classList.toggle('hidden', tab !== 'deck');
    $('tab-data').classList.toggle('hidden', tab !== 'data');
    $('tab-duel').classList.toggle('hidden', tab !== 'duel');
    $('tab-online').classList.toggle('hidden', tab !== 'online');
    if (tab === 'deck' && !deck) deck = new DeckEditor($('deck-root'));
    if (tab === 'data' && !data) data = new DataPanel($('data-root'));
    if (tab === 'duel' && !duel) duel = new DuelScreen($('duel-root'));
    if (tab === 'online' && !online)
      online = new OnlinePanel($('online-root'), {
        onDuel: (core) => {
          if (!duel) duel = new DuelScreen($('duel-root'));
          activate('duel');
          void duel.attachRemote(core);
        },
      });
    if (tab === 'duel') duel?.show();
    if (tab === 'replay') draw();
  };

  document.querySelectorAll<HTMLButtonElement>('nav .tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab!;
      history.replaceState(null, '', `#${tab}`);
      activate(tab);
    });
  });

  // 딥링크: index.html#online / #duel …
  const deep = location.hash.replace('#', '');
  if (deep) activate(deep);

  $('load').addEventListener('click', () => load($<HTMLInputElement>('file').files));
  $<HTMLInputElement>('file').addEventListener('change', (e) => load((e.target as HTMLInputElement).files));
  // 끌어다 놓기 — .yrpX 를 바로 열 수 있다
  const drop = $('stage');
  for (const ev of ['dragenter', 'dragover'] as const) {
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.style.outline = '2px solid rgba(232,200,122,0.55)';
    });
  }
  for (const ev of ['dragleave', 'drop'] as const) {
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.style.outline = '';
    });
  }
  drop.addEventListener('drop', (e) => {
    const fl = (e as DragEvent).dataTransfer?.files ?? null;
    void load(fl);
  });
  $('play').addEventListener('click', togglePlay);
  $('step').addEventListener('click', () => core?.step());
  $('back').addEventListener('click', () => core?.seek((core?.cursor ?? 0) - 1));
  $('prev-turn').addEventListener('click', () => {
    if (!core) return;
    const c = core.cursor;
    const t = turnAt.filter((x) => x < c - 1).pop() ?? 0;
    core.seek(t);
  });
  $('next-turn').addEventListener('click', () => {
    if (!core) return;
    const c = core.cursor;
    const t = turnAt.find((x) => x > c) ?? core.length;
    core.seek(t);
  });
  $('seek').addEventListener('input', (e) => core?.seek(Number((e.target as HTMLInputElement).value)));
  $<HTMLInputElement>('speed').addEventListener('input', (e) => {
    speed = Number((e.target as HTMLInputElement).value);
    setName('speedv', String(speed));
  });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}

boot();



