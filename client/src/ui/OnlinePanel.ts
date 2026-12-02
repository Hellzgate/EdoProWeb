/**
 * 온라인 패널 — RemoteCore 를 실제로 "쓸 수 있게" 만드는 최소 UI.
 *
 * 하는 일:
 *   · 서버(ws/wss) · 이름 · 방 번호 · 비밀번호 입력 → 접속(참가/방 만들기)
 *   · .ydk 읽어 덱 제출 + 준비
 *   · 방 상태(슬롯/준비/관전)·LP·턴·프롬프트·로그 표시
 *   · 종료 시 서버가 보낸 리플레이 원본(STOC_REPLAY) 다운로드
 *
 * 하지 않는 일(다음 단계):
 *   · 보드에서 프롬프트를 클릭해 응답하기 → DuelScreen(WebGL)과 연결
 *   · 사이드 교환 UI · 재접속 복원
 */
import { RemoteCore, type RemoteStatus, type RoomState } from '../core/RemoteCore.ts';
import { defaultHostInfo } from '../proto/hostInfo.ts';
import { parseYdkDeck, deckSummary, validateDeck, type YdkDeck } from '../data/ydk.ts';
import { MSG_NAME } from '../engine/msg.ts';
import { phaseName } from '../engine/state.ts';

const EMPTY_DECK: YdkDeck = { main: [], extra: [], side: [] };

export interface OnlinePanelOptions {
  /** 내가 P1(자리 0)로 듀얼이 시작될 때 보드 화면으로 넘긴다. */
  onDuel?: (core: RemoteCore) => void;
}

export class OnlinePanel {
  private readonly root: HTMLElement;
  private readonly opts: OnlinePanelOptions;
  private duelHandedOff = false;
  private readonly baseHost: string;
  private readonly proxyBase: string;
  /** HTTPS→LAN 안내 링크 베이스(빌드 시 VITE_LAN_URL, 없으면 현재 호스트:7560) */
  private readonly lanBase = lanBaseUrl();
  private core: RemoteCore | null = null;
  private deck: YdkDeck = EMPTY_DECK;
  private deckName = '';
  private replay: Uint8Array | null = null;

  constructor(root: HTMLElement, opts: OnlinePanelOptions = {}) {
    this.root = root;
    this.opts = opts;
    // 기본값은 **이 페이지가 열린 호스트**를 따른다 — 미니PC 프록시(7010) 기준
    this.baseHost = location.hostname || '127.0.0.1';
    this.proxyBase = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${this.baseHost}:7010`;
    this.render();
    this.bind();
    // 기본값: **같은 오리진**의 /duel-ws (nginx 가 미니PC 프록시 7010 으로 중계)
    this.applyServerDefaults('nas');
    void this.checkProxy();
  }

  dispose(): void {
    this.core?.dispose();
    this.core = null;
  }

  // ── UI ──────────────────────────────────────────────────
  private render(): void {
    this.root.innerHTML = `
      <div class="panel" style="margin-bottom:12px;font-size:12.5px;line-height:1.7">
        <b>사용법</b>
        <div>① <b>덱</b>에서 <code>.ydk</code> 선택 → 자동으로 읽힘</div>
        <div>② <b>[접속]</b> — 방 번호 <code>0</code> 이면 새 방, 숫자면 그 방에 참가</div>
        <div>③ 둘 다 <b>[준비]</b> → 방장이 <b>[방장 시작]</b> · 진행은 <b>로컬 듀얼</b>과 같은 보드</div>
        <div class="tag" id="ol-proxy">프록시 확인 중…</div>
        <div id="ol-lan-row" style="display:none">
          <a id="ol-lan" class="tag" style="color:#9cf0b0" target="_top"></a>
          <span class="tag"> ← HTTPS에서는 Synology가 WS를 막습니다. 이 링크로 열면 바로 됩니다.</span>
        </div>
      </div>
      <div class="row">
        <span class="tag">내 서버</span>
        <select id="ol-server" title="프록시 뒤의 EDOPro 서버">
          <option value="nas">NAS Multirole (7911)</option>
          <option value="nas2">NAS Multirole (7914)</option>
        </select>
        <span class="tag">WS 경로</span>
        <input id="ol-url" type="text" style="min-width:320px" />
        <span class="tag">이름</span>
        <input id="ol-name" type="text" style="width:140px" placeholder="DUELIST" />
        <span class="tag">방 번호</span>
        <input id="ol-room" type="text" style="width:80px" placeholder="0 = 새 방" />
        <span class="tag">비밀번호</span>
        <input id="ol-pass" type="text" style="width:110px" placeholder="(없음)" />
        <button id="ol-connect" class="primary">접속</button>
      </div>
      <div class="row">
        <span class="tag">방 목록</span>
        <input id="ol-rooms-url" type="text" style="min-width:280px" placeholder="http://127.0.0.1:7010/api/servers/nas/rooms" />
        <button id="ol-rooms">새로고침</button>
        <span class="tag" id="ol-rooms-info">—</span>
      </div>
      <div class="row" id="ol-rooms-list" style="flex-wrap:wrap;gap:6px"></div>

      <div class="row">
        <span class="tag">덱</span>
        <input id="ol-ydk" type="file" accept=".ydk" />
        <button id="ol-read">덱 읽기</button>
        <span class="tag" id="ol-deckinfo">—</span>
        <button id="ol-ready">준비</button>
        <button id="ol-start">방장 시작</button>
        <button id="ol-side">사이드 제출</button>
        <button id="ol-reconnect">재접속</button>
        <button id="ol-surrender">항복</button>
        <button id="ol-leave">나가기</button>
      </div>

      <div class="panel" style="margin-bottom:12px">
        <div class="kv"><b>상태</b><span id="ol-status">대기</span></div>
        <div class="kv"><b>방 정보</b><span id="ol-roominfo">—</span></div>
        <div class="kv"><b>플레이어</b><span id="ol-slots">—</span></div>
        <div class="kv"><b>관전자</b><span id="ol-watch">0</span></div>
        <div class="kv"><b>LP (P1 / P2)</b><span id="ol-lp">—</span></div>
        <div class="kv"><b>턴 / 페이즈</b><span id="ol-turn">—</span></div>
        <div class="kv"><b>프롬프트</b><span id="ol-prompt">—</span></div>
        <div class="kv"><b>리플레이</b><span id="ol-replay">—</span></div>
      </div>

      <div class="row">
        <button id="ol-save-replay" disabled>리플레이 저장</button>
        <span class="tag" id="ol-hint">방 번호 0 이면 새 방을 만듭니다. 접속 후 [덱 읽기] → [준비].</span>
      </div>

      <pre id="ol-log" style="min-height:120px;max-height:260px;overflow:auto;background:#14161a;border:1px solid #2a2d33;border-radius:8px;padding:10px;font-size:12px;line-height:1.5;color:#cfd6df;white-space:pre-wrap"></pre>
    `;
  }

  private bind(): void {
    const $ = <T extends HTMLElement>(id: string) => this.root.querySelector('#' + id) as T;
    $('ol-connect').addEventListener('click', () => this.connect());
    $('ol-leave').addEventListener('click', () => this.leave());
    $('ol-ready').addEventListener('click', () => this.ready());
    $('ol-start').addEventListener('click', () => this.core?.startDuel());
    $('ol-surrender').addEventListener('click', () => this.core?.surrender());
    $('ol-read').addEventListener('click', () => void this.readDeck());
    ($('ol-ydk') as HTMLInputElement).addEventListener('change', () => void this.readDeck());
    $('ol-rooms').addEventListener('click', () => void this.refreshRooms());
    $('ol-save-replay').addEventListener('click', () => this.saveReplay());
  }

  // ── 동작 ────────────────────────────────────────────────
  private connect(): void {
    const $ = <T extends HTMLInputElement>(id: string) => this.root.querySelector('#' + id) as T;
    const url = $('ol-url').value.trim();
    const name = $('ol-name').value.trim() || 'DUELIST';
    const roomText = $('ol-room').value.trim();
    const password = $('ol-pass').value.trim();
    if (!url) {
      this.hint('서버 주소를 입력하세요(예: ws://192.168.0.53:7919/).');
      return;
    }
    if (!this.deck.main.length) {
      this.hint('먼저 .ydk 를 읽어 덱을 지정하세요.');
      return;
    }
    const deckError = validateDeck(this.deck);
    if (deckError) {
      this.hint(deckError);
      return;
    }

    this.dispose();
    this.log(`접속: ${url} · ${name}${roomText && roomText !== '0' ? ` · 방 ${roomText}` : ' · 새 방'}`);

    const roomId = Number(roomText);
    try {
      this.core = RemoteCore.connect({
        url,
        name,
        deck: this.deck,
        gameId: Number.isFinite(roomId) && roomId > 0 ? roomId : 0,
        password,
        create:
          !Number.isFinite(roomId) || roomId <= 0
            ? { host: defaultHostInfo({ mode: 0, bestOf: 1, timeLimit: 240 }), name: `${name}의 방`, password }
            : undefined,
      });
    } catch (err) {
      this.hint(`접속 실패: ${String(err)}`);
      return;
    }

    const core = this.core;
    this.duelHandedOff = false;
    core.onRoom((r) => {
      this.renderRoom(r);
      if (r.status === 'duel' && !this.duelHandedOff && r.selfPos === 0 && this.opts.onDuel) {
        this.duelHandedOff = true;
        this.log('듀얼 시작 — 보드로 이동합니다 (P1 시점)');
        this.opts.onDuel(core);
      }
      if (r.status === 'duel' && r.selfPos === 1) {
        this.hint('P2 로 입장했습니다 — 보드는 P1 시점만 지원합니다(다음 단계). 이 패널에서 진행하세요.');
      }
    });
    core.onChat((c) => this.log(`[${c.name || '시스템'}] ${c.text}`));
    core.on('state', (st) => {
      this.set('ol-lp', `${st.lp[0]} / ${st.lp[1]}`);
      this.set('ol-turn', `T${st.turn} · ${phaseName(st.phase)}`);
    });
    core.on('need', (n) => {
      const name = MSG_NAME[n.type] ?? String(n.type);
      this.set('ol-prompt', `${name} (#${n.type}) — 보드 연결 전이라 응답하지 않습니다`);
      this.log(`프롬프트: ${name}`);
    });
    core.on('end', (e) => {
      this.log(`듀얼 종료 · 승자 ${e.winner === null ? '—' : `P${e.winner + 1}`}`);
      this.replay = core.takeReplay();
      const btn = this.root.querySelector('#ol-save-replay') as HTMLButtonElement;
      btn.disabled = !this.replay;
      this.set('ol-replay', this.replay ? `${this.replay.length.toLocaleString()}B 캡처됨` : '없음');
    });
    core.on('error', (e) => {
      this.log(`오류: ${e.message}`);
      if (location.protocol === 'https:' && /WebSocket|연결/i.test(e.message)) {
        this.hint('HTTPS(8451)에서는 Synology 역프록시가 WS 업그레이드를 넘겨주지 않습니다. 아래 LAN 주소 링크로 열어 주세요.');
        const row = this.root.querySelector('#ol-lan-row') as HTMLElement | null;
        const a = this.root.querySelector('#ol-lan') as HTMLAnchorElement | null;
        const lan = `${this.lanBase}/#online`;
        if (a) {
          a.href = lan;
          a.textContent = lan;
        }
        if (row) row.style.display = 'block';
      }
    });
  }

  /**
   * 선택한 서버(nas/nas2)에 맞춰 WS·방목록 URL 을 채운다.
   * **같은 오리진 `/duel-ws/`** 를 쓰므로 http(7560)·https(8451) 모두에서 동작하고,
   * 브라우저의 혼합 콘텐츠 차단도 피한다.
   */
  private applyServerDefaults(server: string): void {
    const wsBase = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host || `${this.baseHost}:7560`}`;
    const httpBase = `${location.protocol === 'https:' ? 'https' : 'http'}://${location.host || `${this.baseHost}:7560`}`;
    (this.root.querySelector('#ol-url') as HTMLInputElement).value = `${wsBase}/duel-ws/api/servers/${server}/connect`;
    (this.root.querySelector('#ol-rooms-url') as HTMLInputElement).value = `${httpBase}/duel-ws/api/servers/${server}/rooms`;
  }

  /** 미니PC 프록시가 살아있는지(nginx 경유) 확인해 사용법 박스에 표시한다. */
  private async checkProxy(): Promise<void> {
    const httpBase = `${location.protocol === 'https:' ? 'https' : 'http'}://${location.host || `${this.baseHost}:7560`}/duel-ws`;
    try {
      const r = await fetch(`${httpBase}/healthz`, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = (await r.json()) as { ok?: boolean; connections?: number };
      this.set('ol-proxy', `프록시 정상 · 연결 ${j.connections ?? 0}개 · ${httpBase}/`);
      this.setColors('ol-proxy', '#9cf0b0');
    } catch {
      const https = location.protocol === 'https:';
      this.set(
        'ol-proxy',
        `프록시 응답 없음 (${httpBase}) — ${https ? 'Synology 8451 → 컨테이너 /duel-ws 경유' : '미니PC edopro-proxy/7010'} 확인`,
      );
      this.setColors('ol-proxy', '#ffb4a8');
    }
  }

  /** 서버 방 목록(프록시의 /api/servers/<id>/rooms)을 읽어 버튼으로 표시한다. */
  private async refreshRooms(): Promise<void> {
    const input = this.root.querySelector('#ol-rooms-url') as HTMLInputElement;
    const url = input.value.trim();
    const box = this.root.querySelector('#ol-rooms-list') as HTMLElement;
    if (!url) {
      this.hint('방 목록 URL 을 입력하세요(프록시의 /api/servers/<id>/rooms).');
      return;
    }
    box.innerHTML = '';
    try {
      const res = await fetch(url, { headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { rooms?: Array<Record<string, unknown>> };
      const rooms = Array.isArray(data.rooms) ? data.rooms : [];
      this.set('ol-rooms-info', `${rooms.length}개 방`);
      if (!rooms.length) {
        box.innerHTML = '<span class="tag">열린 방이 없습니다</span>';
        return;
      }
      for (const r of rooms) {
        const id = Number(r.roomid ?? r.id ?? 0);
        const name = String(r.roomname ?? r.name ?? '');
        const users = Number(r.users ?? 0);
        const b = document.createElement('button');
        b.textContent = `#${id} ${name}${users ? ` (${users})` : ''}`;
        b.addEventListener('click', () => {
          (this.root.querySelector('#ol-room') as HTMLInputElement).value = String(id);
          this.hint(`방 #${id} 선택됨 — [접속] 을 누르세요.`);
        });
        box.appendChild(b);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.set('ol-rooms-info', '실패');
      this.hint(`방 목록을 읽지 못했습니다: ${msg} (CORS/프록시 주소 확인)`);
    }
  }

  /** 사이드 교환: 지금 덱(원본 그대로)을 다시 제출한다. */
  private submitSide(): void {
    if (!this.core) return;
    this.core.submitSide(this.deck);
    this.log(`사이드 제출 (${deckSummary(this.deck)})`);
  }

  /** 재접속: 동결된 G1 덱으로 다시 들어간다. */
  private reconnect(): void {
    if (!this.core) {
      this.hint('먼저 접속하세요.');
      return;
    }
    this.core.reconnect();
    this.duelHandedOff = false;
    this.log('재접속 시도(같은 덱으로 재인증)');
  }

  private leave(): void {
    this.core?.leave();
    this.core?.dispose();
    this.core = null;
    this.set('ol-status', '종료');
  }

  private ready(): void {
    if (!this.core) {
      this.hint('먼저 접속하세요.');
      return;
    }
    this.core.ready(this.deck);
    this.log(`덱 제출 + 준비 (${deckSummary(this.deck)})`);
  }

  private async readDeck(): Promise<void> {
    const input = this.root.querySelector('#ol-ydk') as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) {
      this.hint('.ydk 파일을 선택하세요.');
      return;
    }
    const text = await file.text();
    this.deck = parseYdkDeck(text);
    this.deckName = file.name;
    this.set('ol-deckinfo', `${file.name} · ${deckSummary(this.deck)}`);
    this.log(`덱: ${file.name} · ${deckSummary(this.deck)}`);
  }

  private saveReplay(): void {
    if (!this.replay) return;
    const blob = new Blob([this.replay as BlobPart], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${this.deckName || 'duel'}-${Date.now()}.yrp`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    this.log('리플레이 원본을 저장했습니다.');
  }

  // ── 표시 ────────────────────────────────────────────────
  private renderRoom(r: RoomState): void {
    this.set('ol-status', statusLabel(r.status));
    if (r.host) {
      const h = r.host;
      this.set(
        'ol-roominfo',
        `금제 #${h.lflist} · 룰 MR${h.duelRule} · LP ${h.startLp} · 시간 ${h.timeLimit}초 · ${modeLabel(h.mode)}${h.legacy ? ' (구형 서버)' : ''}`,
      );
    }
    const slots = r.slots
      .map((s, i) => (s ? `P${i + 1} ${s.name}${s.ready ? ' ✔' : ''}` : `P${i + 1} —`))
      .join('  |  ');
    this.set('ol-slots', slots || '—');
    this.set('ol-watch', String(r.watchers));
    if (r.error) this.log(`서버: ${r.error}`);
  }

  private set(id: string, text: string): void {
    const el = this.root.querySelector(`#${id}`);
    if (el) el.textContent = text;
  }

  private setColors(id: string, color: string): void {
    const el = this.root.querySelector(`#${id}`) as HTMLElement | null;
    if (el) el.style.color = color;
  }

  private hint(text: string): void {
    this.set('ol-hint', text);
    this.log(text);
  }

  private log(line: string): void {
    const el = this.root.querySelector('#ol-log');
    if (!el) return;
    const time = new Date().toLocaleTimeString();
    el.textContent = `${el.textContent ?? ''}${el.textContent ? '\n' : ''}${time}  ${line}`;
    el.scrollTop = el.scrollHeight;
  }
}

function statusLabel(s: RemoteStatus): string {
  switch (s) {
    case 'connecting':
      return '연결 중…';
    case 'lobby':
      return '방 대기(준비)';
    case 'duel':
      return '듀얼 중';
    case 'siding':
      return '사이드 교환';
    case 'closed':
      return '종료';
    case 'error':
      return '오류';
    default:
      return '대기';
  }
}

function modeLabel(mode: number): string {
  return ['싱글', '매치', '태그', '릴레이', '임의'][mode] ?? `모드 ${mode}`;
}











/** LAN 안내 링크 — 빌드 변수(VITE_LAN_URL) 우선, 없으면 현재 호스트의 7560 포트 */
function lanBaseUrl(): string {
  const configured = import.meta.env.VITE_LAN_URL;
  if (configured) return configured.replace(/\/$/, '');
  return `http://${location.hostname}:7560`;
}

