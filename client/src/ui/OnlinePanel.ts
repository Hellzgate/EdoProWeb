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
import { splitGameMessages } from '../proto/serverPackets.ts';
import { parseYdkDeck, deckSummary, validateDeck, type YdkDeck } from '../data/ydk.ts';
import { cardById, isExtraDeck, loadCards } from '../data/carddb.ts';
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
  /** 사이드 교환 중 편집본(제출 전) */
  private sideDeck: YdkDeck | null = null;

  constructor(root: HTMLElement, opts: OnlinePanelOptions = {}) {
    this.root = root;
    this.opts = opts;
    // 기본값은 **이 페이지가 열린 호스트**를 따른다 — 미니PC 프록시(7010) 기준
    this.baseHost = location.hostname || '127.0.0.1';
    this.proxyBase = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${this.baseHost}:7010`;
    this.render();
    this.bind();
    this.loadSavedDeck();
    this.hint('덱을 고르고 [접속] → [준비]. 7914는 상대와 같은 방 문자열을 사용하세요.');
    // 기본값: **같은 오리진**의 /duel-ws (nginx 가 미니PC 프록시 7010 으로 중계)
    this.applyServerDefaults('nas2');
    void this.loadBanlists();
    void this.checkProxy();
  }

  dispose(): void {
    this.core?.dispose();
    this.core = null;
  }

  // ── UI ──────────────────────────────────────────────────
  private render(): void {
    this.root.innerHTML = `
      <div class="online-grid">
        <div class="panel">
          <div class="row" style="margin-bottom:8px">
            <span class="tag">서버</span>
            <select id="ol-server" title="프록시 뒤의 EDOPro 서버">
              <option value="nas2" selected>NAS Multirole (7914 · 프론트)</option>
              <option value="nas">NAS Multirole (7911 · 직접)</option>
            </select>
            <span class="tag">이름</span>
            <input id="ol-name" type="text" style="width:150px" placeholder="DUELIST" />
            <span class="tag">비밀번호</span>
            <input id="ol-pass" type="text" style="width:100px" placeholder="(없음)" />
            <button id="ol-connect" class="primary">접속</button>
            <span class="tag" id="ol-proxy">프록시 확인 중…</span>
          </div>
          <div class="row" style="margin-bottom:10px">
            <span class="tag">WS 경로</span>
            <input id="ol-url" type="text" style="flex:1;min-width:260px" />
          </div>

          <div id="ol-7914">
            <div class="row">
              <span class="tag">방 이름</span>
              <input id="ol-rname" type="text" style="width:130px" placeholder="duel" />
              <span class="tag">옵션</span>
              <input id="ol-opts" type="text" style="width:210px" value="b=1" placeholder="l=4000,t=300,b=3" />
            </div>
            <div class="row" style="margin-top:4px">
              <span class="tag">방 문자열</span>
              <input id="ol-roomstr" type="text" style="width:230px" value="lobby" readonly />
              <span class="tag" id="ol-roomstr-len">5/19</span>
              <button id="ol-copy" title="방 문자열 복사">복사</button>
              <span class="tag">상대도 <b>같은 문자열</b>로 접속해야 같은 방입니다.</span>
            </div>
            <div class="row" style="margin-top:4px">
              <span class="tag">빠른 설정</span>
              <button data-opt="b=1">싱글(1판)</button>
              <button data-opt="b=3">매치(3판)</button>
              <button data-opt="l=8000">LP 8000</button>
              <button data-opt="l=4000">LP 4000</button>
              <button data-opt="t=300">시간 300</button>
              <button data-opt="ocg">OCG</button>
              <button data-opt="tcg">TCG</button>
              <button data-opt="n">금제 N/A</button>
            </div>
          </div>

          <div id="ol-7911" class="hidden">
            <div class="row">
              <span class="tag">방 번호</span>
              <input id="ol-room" type="text" style="width:90px" placeholder="0 = 새 방" />
              <span class="tag">금제</span>
              <select id="ol-lflist" title="서버가 인식하는 금제 해시"></select>
              <span class="tag">모드</span>
              <select id="ol-mode">
                <option value="0" selected>싱글 (1판)</option>
                <option value="1">매치 (BO3)</option>
              </select>
              <span class="tag">시간(초)</span>
              <input id="ol-time" type="text" style="width:70px" value="240" />
            </div>
            <div class="row">
              <span class="tag">시작 LP</span>
              <input id="ol-lp" type="text" style="width:80px" value="8000" />
              <span class="tag">시작 패</span>
              <input id="ol-hand" type="text" style="width:60px" value="5" />
              <span class="tag">드로우</span>
              <input id="ol-draw" type="text" style="width:60px" value="1" />
              <span class="tag">카드 규칙</span>
              <select id="ol-rule">
                <option value="0" selected>OCG</option>
                <option value="1">TCG</option>
                <option value="2">OCG+TCG</option>
                <option value="4">전체</option>
              </select>
              <label class="tag"><input id="ol-nocheck" type="checkbox" /> 덱 체크 안 함</label>
              <label class="tag"><input id="ol-noshuffle" type="checkbox" /> 셔플 안 함</label>
            </div>
            <div class="row">
              <span class="tag">방 이름</span>
              <input id="ol-rname-old" type="text" style="width:180px" placeholder="(자동: 내 이름의 방)" />
              <span class="tag">메모</span>
              <input id="ol-notes" type="text" style="flex:1;min-width:200px" placeholder="방 설명(선택)" />
            </div>
          </div>

          <div class="row" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--line)">
            <span class="tag">덱</span>
            <input id="ol-ydk" type="file" accept=".ydk" />
            <button id="ol-read">덱 읽기</button>
            <span class="tag" id="ol-deckinfo">—</span>
            <button id="ol-godeck">덱 편집기</button>
          </div>
          <div class="row" style="margin-top:8px">
            <button id="ol-ready" class="primary">준비</button>
            <button id="ol-start">방장 시작</button>
            <button id="ol-side">사이드 제출</button>
            <button id="ol-reconnect">재접속</button>
            <button id="ol-surrender">항복</button>
            <button id="ol-leave">나가기</button>
            <button id="ol-save-replay" disabled>리플레이 저장</button>
          </div>
          <div class="tag" id="ol-hint" style="margin-top:6px"></div>
          <div id="ol-rematch" class="row hidden" style="margin-top:8px">
            <span class="tag">재대결 요청</span>
            <button id="ol-rematch-yes" class="primary">재대결</button>
            <button id="ol-rematch-no">나가기</button>
          </div>
          <div id="ol-lan-row" style="display:none;margin-top:6px">
            <a id="ol-lan" class="tag" style="color:#9cf0b0" target="_top"></a>
            <span class="tag"> ← HTTPS에서 WS가 막히면 이 링크로</span>
          </div>
        </div>

        <div>
          <div class="panel" style="margin-bottom:10px">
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
            <span class="tag">방 목록</span>
            <input id="ol-rooms-url" type="text" style="flex:1;min-width:140px" placeholder=".../api/servers/nas/rooms" />
            <button id="ol-rooms">새로고침</button>
            <span class="tag" id="ol-rooms-info">—</span>
          </div>
          <div class="row" id="ol-rooms-list" style="flex-wrap:wrap;gap:6px"></div>
          <div class="row" style="margin-top:6px">
            <input id="ol-chat" type="text" placeholder="메시지 (Enter)" style="flex:1;min-width:120px" />
            <button id="ol-send">보내기</button>
          </div>
        </div>
      </div>

      <div class="panel hidden" id="ol-side-panel" style="margin-bottom:12px">
        <div class="row" style="justify-content:space-between">
          <b>사이드 교환</b>
          <span class="tag" id="ol-side-hint">메인 40~60 · 엑스트라 0~15 · 사이드 0~15</span>
        </div>
        <div id="ol-side-cols" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin-top:8px"></div>
        <div class="row" style="margin-top:10px">
          <button id="ol-side-submit" class="primary">제출 + 준비</button>
          <button id="ol-side-reset">원본대로</button>
          <span class="tag" id="ol-side-count">—</span>
        </div>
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
    $('ol-godeck').addEventListener('click', () => {
      document.querySelector<HTMLButtonElement>('nav .tab[data-tab="deck"]')?.click();
    });
    $('ol-server').addEventListener('change', () => {
      const v = ($('ol-server') as HTMLSelectElement).value;
      this.applyServerDefaults(v);
      this.syncServerUi();
    });
    $('ol-copy').addEventListener('click', () => {
      const s = this.composeRoomString();
      void navigator.clipboard?.writeText(s).then(
        () => this.hint(`방 문자열 복사됨: ${s}`),
        () => this.hint(`복사 실패 — 직접 선택하세요: ${s}`),
      );
    });
    this.root.querySelectorAll<HTMLButtonElement>('#ol-7914 [data-opt]').forEach((b) => {
      b.addEventListener('click', () => this.applyRoomOption(b.dataset.opt ?? ''));
    });
    $('ol-rematch-yes').addEventListener('click', () => {
      this.core?.rematch(true);
      this.log('재대결 수락');
    });
    $('ol-rematch-no').addEventListener('click', () => {
      this.core?.rematch(false);
      this.leave();
    });
    const sendChat = (): void => {
      const el = this.root.querySelector('#ol-chat') as HTMLInputElement | null;
      const text = el?.value.trim() ?? '';
      if (!text) return;
      if (!this.core) {
        this.hint('먼저 접속하세요.');
        return;
      }
      this.core.say(text);
      el!.value = '';
    };
    $('ol-send').addEventListener('click', sendChat);
    $('ol-chat').addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter') sendChat();
    });
    $('ol-rooms').addEventListener('click', () => void this.refreshRooms());
    $('ol-save-replay').addEventListener('click', () => this.saveReplay());
    $('ol-side-submit').addEventListener('click', () => this.commitSide());
    $('ol-side-reset').addEventListener('click', () => {
      this.sideDeck = cloneDeck(this.deck);
      this.renderSide();
    });
    for (const id of ['ol-rname', 'ol-pass', 'ol-opts']) {
      this.root.querySelector('#' + id)?.addEventListener('input', () => this.composeRoomString());
    }
    this.composeRoomString();
    this.syncServerUi();
  }

  /** 빠른 설정 — 짧은 키(l/t/b/…) 별로 교체한다. `ocg`/`tcg` 는 서로 배타. */
  private applyRoomOption(opt: string): void {
    if (!opt) return;
    const el = this.root.querySelector('#ol-opts') as HTMLInputElement | null;
    if (!el) return;
    const bare = !opt.includes('=');
    const key = opt.split('=', 1)[0];
    const parts = el.value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((s) => {
        if (bare && (s === 'ocg' || s === 'tcg')) return false; // 모드 토큰 교체
        return s.split('=', 1)[0] !== key && s !== opt;
      });
    parts.push(opt);
    el.value = parts.join(',');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  /** 7914/7911 에 따라 입력칸을 바꾼다(엉뚱한 칸에 값을 넣고 헤매지 않게) */
  private syncServerUi(): void {
    const sel = this.root.querySelector('#ol-server') as HTMLSelectElement | null;
    const on14 = (sel?.value ?? 'nas2') === 'nas2';
    (this.root.querySelector('#ol-7914') as HTMLElement | null)?.classList.toggle('hidden', !on14);
    (this.root.querySelector('#ol-7911') as HTMLElement | null)?.classList.toggle('hidden', on14);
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

    // 7914(프론트): **방 문자열**을 비밀번호 칸으로 보내 JOIN. 방은 먼저 들어온 사람이 만든다.
    const serverId = (this.root.querySelector('#ol-server') as HTMLSelectElement | null)?.value ?? 'nas2';
    if (serverId === 'nas2') {
      const roomString = this.composeRoomString();
      if (roomString.length > 19) {
        this.hint('방 문자열이 19자를 넘습니다 — 7914의 비밀번호 칸 제한입니다.');
        return;
      }
      try {
        this.core = RemoteCore.connect({ url, name, deck: this.deck, gameId: 0, password: roomString });
      } catch (err) {
        this.hint(`접속 실패: ${String(err)}`);
        return;
      }
      this.log(`7914 프론트 · 방 "${roomString}"`);
      this.wireOnline(this.core);
      return;
    }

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
            ? (() => {
                const s = this.readRoomSettings();
                return {
                  host: defaultHostInfo({
                    mode: s.mode,
                    bestOf: s.mode === 1 ? 3 : 1,
                    timeLimit: s.time,
                    startLp: s.lp,
                    startHand: s.hand,
                    drawCount: s.draw,
                    rule: s.rule,
                    lflist: s.lflist,
                    noCheckDeckContent: s.noCheck,
                    noShuffleDeck: s.noShuffle,
                  }),
                  name: s.name || `${name}의 방`,
                  password,
                  notes: s.notes,
                };
              })()
            : undefined,
      });
    } catch (err) {
      this.hint(`접속 실패: ${String(err)}`);
      return;
    }

    this.wireOnline(this.core);
  }

  /** 접속 직후 공통 배선 — 방/채팅/상태/프롬프트/종료/오류 */
  private wireOnline(core: RemoteCore): void {
    this.duelHandedOff = false;
    core.onRoom((r) => {
      this.renderRoom(r);
      if (r.status === 'duel' && !this.duelHandedOff && (r.selfPos === 0 || r.selfPos === 1 || r.selfPos === 7) && this.opts.onDuel) {
        this.duelHandedOff = true;
        this.log(`듀얼 시작 — 보드로 이동합니다 (${r.selfPos === 7 ? '관전' : `P${r.selfPos + 1} 시점`})`);
        this.opts.onDuel(core);
      }
    });
    core.onChat((c) => this.log(`[${c.name || '시스템'}] ${c.text}`));
    core.onRaw((proto, len, body) => {
      const w = window as unknown as { __pkts?: string[] };
      w.__pkts = w.__pkts ?? [];
      if (proto === 1 && body) {
        const ids = splitGameMessages(body).map((m) => m.message);
        w.__pkts.push('G:' + ids.join(','));
      } else {
        w.__pkts.push(proto + ':' + len);
      }
    });
    core.on('state', (st) => {
      this.set('ol-lp', `${st.lp[0]} / ${st.lp[1]}`);
      this.set('ol-turn', `T${st.turn} · ${phaseName(st.phase)}`);
    });
    core.on('need', (n) => {
      const w = window as unknown as { __need?: string[] };
      w.__need = w.__need ?? [];
      w.__need.push(`${n.type}/${n.payload[0]}`);
      const name = MSG_NAME[n.type] ?? String(n.type);
      this.set('ol-prompt', `${name} — 보드에서 응답하세요`);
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
    this.syncServerUi();
  }

  /** 7914 프론트용 방 문자열 — `이름[#비번][#옵션]` (빈 값이면 lobby). 최대 19 UTF-16. */
  private composeRoomString(): string {
    const val = (id: string) => (this.root.querySelector("#" + id) as HTMLInputElement | null)?.value.trim() ?? "";
    const name = val("ol-rname");
    const pass = val("ol-pass");
    const opts = val("ol-opts");
    // 이름이 비어도 옵션/비밀번호가 있으면 'lobby' 를 이름으로 쓴다.
    // 비밀번호가 없으면 빈 칸을 만들지 않는다(`name#opts` — 프론트 파서가 옵션으로 읽는다).
    let s = name || "lobby";
    if (pass) s += "#" + pass;
    if (opts) s += "#" + opts;
    const out = this.root.querySelector("#ol-roomstr") as HTMLInputElement | null;
    if (out) out.value = s;
    const len = this.root.querySelector("#ol-roomstr-len") as HTMLElement | null;
    if (len) {
      len.textContent = `${s.length}/19`;
      len.style.color = s.length > 19 ? "#ffb4a8" : "#737c88";
    }
    return s;
  }

  /** 방 설정 입력값 */
  private readRoomSettings(): {
    mode: number; time: number; lp: number; hand: number; draw: number; rule: number;
    lflist: number; noCheck: boolean; noShuffle: boolean; name: string; notes: string;
  } {
    const q = <T extends HTMLElement>(id: string) => this.root.querySelector("#" + id) as T | null;
    const num = (id: string, def: number): number => {
      const el = q<HTMLInputElement>(id);
      const v = Number((el?.value ?? "").trim());
      return Number.isFinite(v) ? v : def;
    };
    const sel = (id: string): number => Number((q<HTMLSelectElement>(id)?.value ?? "0")) || 0;
    return {
      mode: sel("ol-mode"),
      time: num("ol-time", 240),
      lp: num("ol-lp", 8000),
      hand: num("ol-hand", 5),
      draw: num("ol-draw", 1),
      rule: sel("ol-rule"),
      lflist: num("ol-lflist", 0),
      noCheck: q<HTMLInputElement>("ol-nocheck")?.checked ?? false,
      noShuffle: q<HTMLInputElement>("ol-noshuffle")?.checked ?? false,
      name: (q<HTMLInputElement>("ol-rname-old")?.value ?? "").trim(),
      notes: (q<HTMLInputElement>("ol-notes")?.value ?? "").trim(),
    };
  }

  /** 금제 목록(/lflists.json) 로드 — 서버가 인식하는 해시를 그대로 보낸다. */
  private async loadBanlists(): Promise<void> {
    const sel = this.root.querySelector("#ol-lflist") as HTMLSelectElement | null;
    if (!sel) return;
    try {
      const r = await fetch("/lflists.json", { cache: "no-store" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = (await r.json()) as { banlists?: Array<{ name: string; hash: number }> };
      const lists = Array.isArray(j.banlists) ? j.banlists : [];
      sel.innerHTML = "";
      const none = document.createElement("option");
      none.value = "0";
      none.textContent = "없음 (N/A)";
      sel.appendChild(none);
      let ocg: HTMLOptionElement | null = null;
      for (const b of lists) {
        const o = document.createElement("option");
        o.value = String(b.hash >>> 0);
        o.textContent = b.name;
        if (!ocg && /\bOCG\b/i.test(b.name)) ocg = o;
        sel.appendChild(o);
      }
      if (ocg) sel.value = ocg.value;
    } catch {
      sel.innerHTML = '<option value="0">없음 (목록 로드 실패)</option>';
    }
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
        const rawName = String(r.roomnotes ?? r.roomname ?? r.name ?? '').split(' (')[0].trim();
        const name = rawName || `room ${id}`;
        const users = Number(r.users ?? 0);
        const b = document.createElement('button');
        b.textContent = `#${id} ${name}${users ? ` (${users})` : ''}`;
        b.addEventListener('click', () => {
          const sel = (this.root.querySelector('#ol-server') as HTMLSelectElement | null)?.value ?? 'nas2';
          if (sel === 'nas2') {
            // 7914 프론트는 **방 이름**으로 참가한다
            const rn = this.root.querySelector('#ol-rname') as HTMLInputElement;
            rn.value = name;
            rn.dispatchEvent(new Event('input', { bubbles: true }));
            this.hint(`7914: 방 이름 "${name}" 선택됨 — [접속] 을 누르세요.`);
          } else {
            (this.root.querySelector('#ol-room') as HTMLInputElement).value = String(id);
            this.hint(`7911: 방 #${id} 선택됨 — [접속] 을 누르세요.`);
          }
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

  /* ---------------- 사이드 교환 UI ---------------- */
  private openSide(): void {
    const panel = this.root.querySelector('#ol-side-panel') as HTMLElement | null;
    if (!panel) return;
    if (!this.sideDeck) this.sideDeck = cloneDeck(this.deck);
    panel.classList.remove('hidden');
    this.renderSide();
    void loadCards().then(() => this.renderSide());
  }

  private closeSide(): void {
    this.sideDeck = null;
    (this.root.querySelector('#ol-side-panel') as HTMLElement | null)?.classList.add('hidden');
  }

  private renderSide(): void {
    const cols = this.root.querySelector('#ol-side-cols') as HTMLElement | null;
    const d = this.sideDeck;
    if (!cols || !d) return;
    cols.innerHTML = '';
    const zones: Array<[string, keyof YdkDeck, number, number]> = [
      ['메인 덱', 'main', 40, 60],
      ['엑스트라 덱', 'extra', 0, 15],
      ['사이드 덱', 'side', 0, 15],
    ];
    for (const [label, key, min, max] of zones) {
      const box = document.createElement('div');
      const head = document.createElement('div');
      head.className = 'tag';
      head.style.marginBottom = '6px';
      head.textContent = `${label} ${d[key].length} / ${min}~${max}`;
      box.appendChild(head);
      const groups = groupCounts(d[key]);
      if (!groups.length) {
        const em = document.createElement('div');
        em.className = 'tag';
        em.textContent = '—';
        box.appendChild(em);
      }
      for (const [code, n] of groups) {
        const row = document.createElement('div');
        row.className = 'row';
        row.style.marginBottom = '4px';
        row.style.gap = '4px';
        const nm = document.createElement('span');
        nm.style.flex = '1';
        nm.style.fontSize = '12.5px';
        nm.textContent = `${cardName(code)} ×${n}`;
        nm.title = String(code);
        row.appendChild(nm);
        const mk = (text: string, to: keyof YdkDeck): void => {
          const b = document.createElement('button');
          b.textContent = text;
          b.style.minHeight = '22px';
          b.style.padding = '0 6px';
          b.addEventListener('click', () => this.moveSide(key, code, to));
          row.appendChild(b);
        };
        if (key === 'side') {
          // 사이드 → 원래 들어갈 곳(엑덱 카드인지)으로
          const c = cardById(code);
          if (c && isExtraDeck(c)) mk('엑덱', 'extra');
          else mk('메인', 'main');
        } else {
          mk('사이드', 'side');
        }
        box.appendChild(row);
      }
      cols.appendChild(box);
    }
    const warn = sideWarning(d);
    const hint = this.root.querySelector('#ol-side-hint') as HTMLElement | null;
    if (hint) hint.textContent = warn ?? '메인 40~60 · 엑스트라 0~15 · 사이드 0~15';
    const count = this.root.querySelector('#ol-side-count') as HTMLElement | null;
    if (count) count.textContent = `메인 ${d.main.length} · 엑덱 ${d.extra.length} · 사이드 ${d.side.length}`;
    const submit = this.root.querySelector('#ol-side-submit') as HTMLButtonElement | null;
    if (submit) submit.disabled = warn !== null;
  }

  private moveSide(from: keyof YdkDeck, code: number, to: keyof YdkDeck): void {
    const d = this.sideDeck;
    if (!d) return;
    const i = d[from].indexOf(code);
    if (i < 0) return;
    d[from].splice(i, 1);
    d[to].push(code);
    this.renderSide();
  }

  private commitSide(): void {
    const d = this.sideDeck;
    if (!this.core || !d) return;
    const warn = sideWarning(d);
    if (warn) {
      this.hint(`사이드 덱 확인: ${warn}`);
      return;
    }
    this.deck = cloneDeck(d);
    this.core.submitSide(this.deck);
    this.log(`사이드 제출 + 준비 (${deckSummary(this.deck)})`);
    this.closeSide();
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
    this.duelHandedOff = false;
    this.closeSide();
    this.set('ol-status', '종료');
    this.set('ol-slots', '—');
    this.log('방에서 나갔습니다.');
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

  /** 덱 편집기에서 저장한 덱을 그대로 가져온다(온라인 탭을 처음 열 때). */
  private loadSavedDeck(): void {
    try {
      const j = JSON.parse(localStorage.getItem('edopro.deck') ?? 'null') as YdkDeck | null;
      if (!j || !Array.isArray(j.main) || !j.main.length) return;
      this.deck = { main: j.main, extra: j.extra ?? [], side: j.side ?? [] };
      const name = localStorage.getItem('edopro.deck.name') || '저장된 덱';
      this.deckName = name;
      this.set('ol-deckinfo', `${name} · ${deckSummary(this.deck)}`);
      this.log(`저장된 덱 불러옴 · ${deckSummary(this.deck)}`);
    } catch {
      /* 손상된 값 무시 */
    }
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
    (this.root.querySelector('#ol-rematch') as HTMLElement | null)?.classList.toggle('hidden', !r.rematch);
    if (r.status === 'siding') this.openSide();
    else if (this.sideDeck) this.closeSide();
    if (r.host) {
      const h = r.host;
      this.set(
        'ol-roominfo',
        `금제 #${h.lflist} · 룰 MR${h.duelRule} · LP ${h.startLp} · 시간 ${h.timeLimit}초 · ${modeLabel(h.mode)}${h.legacy ? ' (구형 서버)' : ''}`,
      );
    }
    const slots = r.slots
      .map((s, i) => (s ? `P${i + 1} ${s.name}${i === r.selfPos ? ' (나)' : ''}${s.ready ? ' ✔' : ''}` : `P${i + 1} —`))
      .join('  |  ');
    this.set('ol-slots', slots || '—');
    this.set('ol-watch', String(r.watchers));
    const startBtn = this.root.querySelector('#ol-start') as HTMLButtonElement | null;
    if (startBtn) startBtn.disabled = !r.isHost || r.status === 'duel';
    const surrBtn = this.root.querySelector('#ol-surrender') as HTMLButtonElement | null;
    if (surrBtn) surrBtn.disabled = r.status !== 'duel';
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

function cloneDeck(d: YdkDeck): YdkDeck {
  return { main: [...d.main], extra: [...d.extra], side: [...d.side] };
}

function cardName(code: number): string {
  return cardById(code)?.name ?? String(code);
}

function groupCounts(codes: number[]): Array<[number, number]> {
  const m = new Map<number, number>();
  for (const c of codes) m.set(c, (m.get(c) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => cardName(a[0]).localeCompare(cardName(b[0]), 'ko'));
}

/** 사이드 교환 제출 전 검사(서버도 같은 조건으로 거절한다). */
function sideWarning(d: YdkDeck): string | null {
  if (d.main.length < 40 || d.main.length > 60) return `메인 덱 ${d.main.length}장 — 40~60장이어야 합니다.`;
  if (d.extra.length > 15) return `엑스트라 덱 ${d.extra.length}장 — 0~15장이어야 합니다.`;
  if (d.side.length > 15) return `사이드 덱 ${d.side.length}장 — 0~15장이어야 합니다.`;
  return null;
}











/** LAN 안내 링크 — 빌드 변수(VITE_LAN_URL) 우선, 없으면 현재 호스트의 7560 포트 */
function lanBaseUrl(): string {
  const configured = import.meta.env.VITE_LAN_URL;
  if (configured) return configured.replace(/\/$/, '');
  return `http://${location.hostname}:7560`;
}








