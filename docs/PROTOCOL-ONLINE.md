# 온라인 프로토콜 계층 (P3 착수)

> 목적: **EDOPro 41.0.2 와 말이 통하는** 전송 계층을 UI·코어와 분리해 먼저 고정한다.
> 이 문서 + `client/src/proto/*` + `client/test/proto.test.ts` 가 서버 구현의 계약이다.
> 작성: 2026-12-02 · 버전: proto 계층 1차(`RemoteCore` 는 아직 없음)

---

## 1. 왜 이 계층부터인가

P3(온라인)에서 새로 조사할 것은 **룸 수명주기**뿐이고, 패킷 레이아웃은 이미 원본 헤더에 있다.
그런데 이 레이아웃은 **C 구조체 패딩까지 그대로 전송**되므로, 눈대중으로 구현하면 조용히 어긋난다.
그래서 UI/코어를 붙이기 전에 **바이트 계약만** 먼저 만들고 골든 테스트로 고정했다.

정본(추측 금지):

| 대상 | 파일 |
|---|---|
| 패킷 상수 · HostInfo · STOC 구조체 | `D:\rea-out\gh\edo9300__edopro\gframe\network.h` |
| 전송(길이/옵코드) · 서버 전송 함수 | `gframe/netserver.h` |
| 수신 처리 · TIME_CONFIRM · 오류 해석 | `gframe/duelclient.cpp` |
| 덱 패킷 | `gframe/menu_handler.cpp` (`UpdateDeck`) |
| UTF-16 고정 필드 | `gframe/bufferio.h` (`EncodeUTF16`) |

---

## 2. 모듈 지도

```
client/src/proto/
├─ opcodes.ts        CTOS/STOC/MODE/ERROR_TYPE/HANDSHAKE … (network.h 값 그대로)
├─ binary.ts         Reader/Writer (LE, 경계 검사, utf16Fixed)
├─ packets.ts        [u16 len][u8 opcode][payload] · YgoProFramer(반패킷/붙은 패킷)
├─ hostInfo.ts       HostInfo 68B(구형 20B) 파서·라이터 + 기본값
├─ clientPackets.ts  PLAYER_INFO · JOIN_GAME · CREATE_GAME · UPDATE_DECK · CHAT …
├─ serverPackets.ts  JOIN_GAME · TIME_LIMIT · HS_* · ERROR_MSG · GAME_MSG 분할
├─ transport.ts      OnlineTransport — 상태·송신 큐·자동 TIME_CONFIRM
└─ index.ts          배럴(공개 API)
```

원칙:

1. 이 계층은 **상태를 갖지 않는다**(프레이머·전송 상태 제외).
2. 모르는 값은 버리지 않고 보존한다(로그·호환).
3. 구조체는 **오프셋을 명시**해 읽고 쓴다. `interface` 만 보고 `JSON` 처럼 다루지 않는다.

---

## 3. 와이어 포맷

```
[ u16LE length ][ u8 opcode ][ payload … ]      length = 1 + payload 길이
```

- WebSocket **메시지 경계와 패킷 경계는 다르다** → `YgoProFramer` 가 재조립.
- 1회 WS 메시지 상한 **2 MiB**(`MAX_WS_MESSAGE`).
- length 0 은 오류.

---

## 4. HostInfo — 68바이트 계약

`network.h` 의 `struct HostInfo`(자연 정렬, `#pragma pack` 없음):

| offset | size | field |
|---|---|---|
| 0 | 4 | `uint32 lflist` |
| 4 | 1 | `uint8 rule` |
| 5 | 1 | `uint8 mode` (0 싱글 · 1 매치 · 2 태그 · 3 릴레이 · 4 임의) |
| 6 | 1 | `uint8 duel_rule` |
| 7 | 1 | `uint8 no_check_deck_content` |
| 8 | 1 | `uint8 no_shuffle_deck` |
| 9 | 3 | **padding** |
| 12 | 4 | `uint32 start_lp` |
| 16 | 1 | `uint8 start_hand` |
| 17 | 1 | `uint8 draw_count` |
| 18 | 2 | `uint16 time_limit` |
| 20 | 4 | `uint32 duel_flag_high` |
| 24 | 4 | `uint32 handshake` (`0xF1016201` = 신형) |
| 28 | 4 | `ClientVersion` client.major/minor · core.major/minor |
| 32 | 4 | `int32 team1` |
| 36 | 4 | `int32 team2` |
| 40 | 4 | `int32 best_of` |
| 44 | 4 | `uint32 duel_flag_low` |
| 48 | 4 | `uint32 forbiddentypes` |
| 52 | 2 | `uint16 extra_rules` |
| 54 | 2 | **padding** |
| 56 | 12 | `DeckSizes` main/extra/side `{u16 min,u16 max}` ×3 |

**구형 서버는 20바이트만 보낸다.** EDOPro 는 부족분을 0으로 채우고
`handshake != SERVER_HANDSHAKE` 면 compat 로 `best_of`/`team1·2` 를 mode 로 추론한다.
`parseHostInfo()` 가 같은 규칙을 따르고 `legacy: true` 로 표시한다.

---

## 5. 주요 패킷

### 클라이언트 → 서버 (`clientPackets.ts`)

| 패킷 | payload | 크기 |
|---|---|---|
| `PLAYER_INFO` | `u16 name[20]` | 40 |
| `JOIN_GAME` | `u16 version` · pad2 · `u32 gameid` · `u16 pass[20]` · (`u8×4 version2`) | **52**(구형 48) |
| `CREATE_GAME` | `HostInfo` · `u16 name[20]` · `u16 pass[20]` · `char notes[200]` | 348 |
| `UPDATE_DECK` | `u32 (main+extra)` · `u32 side` · `u32 codes…` | 가변 |
| `RESPONSE` | 프롬프트 응답 바이트 그대로 | 가변 |
| `CHAT` | `u16 text[]` (NUL 없음) | 가변 |
| `TIME_CONFIRM` · `HS_*` · `SURRENDER` · `LEAVE_GAME` | 없음 | 0 |

### 서버 → 클라이언트 (`serverPackets.ts`)

| 패킷 | 해석 |
|---|---|
| `JOIN_GAME` | `HostInfo` (68/20) |
| `CREATE_GAME` | `u32 gameid` |
| `TIME_LIMIT` | `{u8 player; u16 left}` — **정렬 4B**, 구형 packed 3B 도 허용 |
| `HS_PLAYER_ENTER` | `u16 name[20]` + `u8 pos` (pos 오프셋 40). **실측 42B**(구조체 정렬 2 — 1바이트 꼬리 패딩). 41B packed 도 허용 |
| `HS_PLAYER_CHANGE` | `u8 status` = `pos<<4 | state` (state 9=READY, a=NOTREADY, 8=OBSERVE, b=LEAVE) |
| `HS_WATCH_CHANGE` | `u16 count` |
| `TYPE_CHANGE` | `u8` = **`0x10 \| pos`** (상위 니블 = 호스트 비트). pos 0..5, 7=관전 — 실측 확인 |
| `ERROR_MSG` | `u8 type` + (join/deck/version 상세) — 정렬 시 코드는 offset 4 |
| `HAND_RESULT` / `TP_RESULT` | `u8 ×2` / `u8` |
| `GAME_MSG` | 아래 §6 |
| `HOST_INFO.sizes` | Multirole 은 `max=0` 을 보낸다(미사용) → 0 은 "제한 없음/미정"으로 해석 |
| `REPLAY` | 리플레이 원본 바이트(캡처 대상) |

---

## 6. `STOC_GAME_MSG` 는 두 모양이 있다

| 모양 | 사용처 | 본문 |
|---|---|---|
| **단건** | EDOPro native 서버(`netserver.h`), SRVPro Neos WS | `[u8 msg][data]` |
| **배치** | 구형 ygopro-server 계열 | `[u32 len][u8 msg][data]` 반복 |

`splitGameMessages(payload, 'single' | 'batch' | 'auto')`:

- 기본 `auto` — 배치 길이 사슬이 **정확히** 끝까지 맞을 때만 배치로 본다(아니면 단건).
- 리플레이 파일은 이미 `[u8 msg][u32 len][data]` 로 저장되므로 **경로가 다르다**(`engine/yrpx.ts`).
- `LocalCore` 의 WASM 출력은 `[u32 size][u8 type][payload]` 배치다(`core/ocgcore.ts` 주석).
  → 온라인 수신은 반드시 이 함수를 거쳐 `ReplayPacket` 으로 변환한 뒤 `applyPacket` 에 넣는다.

---

## 7. `ocg1103nexus`(neos-ts 포크)와 다른 점

| 항목 | neos 계열 | EDOPro 41.0.2 (여기) |
|---|---|---|
| HostInfo | **20바이트만** 파싱 | 68바이트(구형 20 폴백) |
| JOIN_GAME | 48바이트(`version`, pad, gameid, pass) | **52바이트**(+`version2`) |
| GAME_MSG | 단건 | 단건 + 배치 폴백 |
| 인증 | `닉네임$비밀번호` 한 필드 | 계정 개념 없음(서버 정책) |
| 판정 | 서버 | 서버(로컬은 `LocalCore`) |

즉 **프레이밍·수명주기 개념만** 참고했고, 코드는 원본 헤더 기준으로 새로 작성했다.

---

## 8. 사용 예 (RemoteCore 스케치)

```ts
import { OnlineTransport } from './proto/transport.ts';
import { CTOS, STOC, playerInfo, joinGame, splitGameMessages } from './proto/index.ts';

const t = new OnlineTransport('wss://host/neos', { localPlayer: 0 });
t.onState((s) => console.log('conn', s));
t.onPacket((p) => {
  switch (p.proto) {
    case STOC.JOIN_GAME: { /* parseJoinGame(p.data) → 방 상태 */ break; }
    case STOC.GAME_MSG: {
      for (const msg of splitGameMessages(p.data)) applyPacket(state, msg);
      break;
    }
    case STOC.TYPE_CHANGE: { /* parseTypeChange → localPlayer 확정 */ break; }
  }
});
t.connect();
t.send(CTOS.PLAYER_INFO, playerInfo('이름'));
t.send(CTOS.JOIN_GAME, joinGame({ version: 0x1362, password: '' }));
```

- `TIME_CONFIRM` 은 `localPlayer` 를 지정하면 **도착 즉시** 자동 전송된다(원본과 동일).
- `RESPONSE` 는 기존 `duel/prompts.ts` 인코더 결과를 그대로 `send(CTOS.RESPONSE, bytes)`.

---

## 9. 검증 (2026-12-02 실측)

| 항목 | 결과 |
|---|---|
| `npm run typecheck` | 오류 0 (strict) |
| `npm test` | **33 passed** (proto 23 + transport 7 + 기존 replay 3) |
| `npm run build` | 성공 · `dist/assets/index-*.js` 74.15 kB (gzip 26.57 kB) |
| 골든 항목 | HostInfo 68/20 · JOIN_GAME 52/48 · CREATE_GAME 348 · TIME_LIMIT 4B/3B · HS_ENTER 44/41 · ERROR_MSG(DECK) · GAME_MSG 분할 |

테스트를 깨뜨리는 변경은 **서버와의 계약을 깨는 변경**이다. 값을 바꾸기 전에 §1의 원본 헤더를 다시 확인한다.

---

## 10. 다음 단계

1. `core/RemoteCore.ts` — `ICore` 구현. `OnlineTransport` + `applyPacket` + `prompts.respond` 연결.
2. `tools/server/ws-duel.mjs` — `LocalCore` 를 재사용한 WS 호스트. `STOC_JOIN_GAME`(HostInfo 68) → `STOC_HS_*` → `STOC_DUEL_START` 순서.
3. 사이드 교환 — `STOC_CHANGE_SIDE` → `CTOS_UPDATE_DECK`(사이드 포함) → `STOC_WAITING_SIDE`.
4. 재접속 — G1 원본 덱으로 재인증(현재 UI 는 로컬만).
5. 리플레이 — 온라인 `STOC_REPLAY` 도착 캡처(0x17) + 해시 중복 제거.

---

## 11. 참고 자료

- 분석 보고서(비교 대상): `D:\rea-out\ocg1103nexus\REPORT.md`
- neos 계열에서 가져온 **개념** 문서: `D:\rea-out\ocg1103nexus\src\srvprotiantiweb\docs\ARCHITECTURE.md`
  (수명주기·재접속·관전 계약. **코드는 복사하지 않았다** — 라이선스: GPL-3.0)
- 프로토콜 원본: `D:\rea-out\gh\edo9300__edopro\gframe\network.h`

---

## 12. RemoteCore · 온라인 패널 (2026-12-02 추가)

프로토콜 계층 위에 **실제 클라이언트**를 올렸다. 서버 없이도 "가짜 서버" 테스트로 수명주기를 검증한다.

### 12.1 `client/src/core/RemoteCore.ts`

| 책임 | 내용 |
|---|---|
| 연결 | `PLAYER_INFO` → (`CREATE_GAME` \| `JOIN_GAME`) 순서. 방 번호 0 = 새 방 |
| 덱 | `ready()` = `UPDATE_DECK`(main+extra / side) → `HS_READY` (원본 순서) |
| 방 | `JOIN_GAME`(HostInfo 68B) · `HS_PLAYER_ENTER/CHANGE` · `HS_WATCH_CHANGE` · `TYPE_CHANGE` |
| 게임 | `GAME_MSG` → `splitGameMessages` → `applyPacket`(기존 상태기계) → `need` 이벤트 |
| 응답 | `respond(bytes)` = `CTOS_RESPONSE` (프롬프트 인코더는 기존 `duel/prompts.ts`) |
| 타이머 | `TIME_CONFIRM` 은 transport 가 **도착 즉시** 전송(내 자리는 `TYPE_CHANGE` 로 확정) |
| 사이드 | `submitSide(deck)` = `UPDATE_DECK` |
| 리플레이 | `STOC_REPLAY`(0x17) 원본을 `takeReplay()` 로 넘김 |
| 오류 | `ERROR_MSG` → `roomState.error` + `error` 이벤트 |

neos(ocg1103nexus) 분석에서 가져온 **의미론**만 반영했다(코드 복사 아님):
- TIME_LIMIT 도착 즉시 확인(애니메이션 대기와 분리)
- G1 덱 동결(재접속 시 같은 덱 재제출) — `deck` 을 덮어쓰지 않는 한 유지
- `GAME_MSG` 단건/배치 양쪽 대응
- 종료 시 서버 리플레이 원본 캡처

### 12.2 `client/src/ui/OnlinePanel.ts` + `온라인` 탭

- 입력: 서버(ws/wss) · 이름 · 방 번호(0=새 방) · 비밀번호 · `.ydk`
- 동작: 접속 / 덱 읽기 / 준비 / 방장 시작 / 항복 / 나가기
- 표시: 상태 · 방 정보(금제·룰·LP·시간) · 슬롯/준비 · 관전자 · LP · 턴/페이즈 · 프롬프트 · 리플레이 크기
- 종료 후 **[리플레이 저장]** → 서버가 보낸 원본 바이트 다운로드
- 딥링크: `index.html#online` (탭 전환은 `activate()` 한 곳으로 통일)

### 12.3 보드 연결·사이드·재접속·로비 (2026-12-02 추가)

| 기능 | 구현 |
|---|---|
| 보드 연결 | `DUEL_START` + 내 자리 **P1(0)** → `DuelScreen.attachRemote(core)` 로 자동 전환. 프롬프트는 기존 보드 클릭 UI 재사용 |
| P2 시점 | **미지원** — 패널에 안내만 표시(보드는 P1 기준 좌표계) |
| 사이드 | `CHANGE_SIDE` 후 **[사이드 제출]** = 현재 덱 그대로 `CTOS_UPDATE_DECK` |
| 재접속 | **[재접속]** = 동결된 G1 덱으로 같은 방 재인증(`RemoteCore.reconnect()`) |
| 로비 | 프록시의 `/api/servers/<id>/rooms` 를 읽어 방 버튼 표시 → 클릭하면 방 번호 채움 |
| 리플레이 | 종료 시 `STOC_REPLAY` 원본을 **[리플레이 저장]**(온라인) 으로 내려받음 |

### 12.4 아직 안 되는 것 (의도)

- P2 시점 보드(좌우 반전 렌더) · 사이드 **카드 편집** UI(현재는 그대로 재제출)
- 재접속 후 서버가 요구하는 G1 재제출 타이밍 자동화
- 방 목록 자동 갱신(수동 [새로고침])

### 12.4 검증(실측)

| 항목 | 결과 |
|---|---|
| `npm run typecheck` | 오류 0 |
| `npm test` | **42 passed** (proto 23 · transport 7 · remote 9 · replay 3) |
| `npm run build` | 성공 · `index-*.js` **97.84 kB** (gzip 34.29 kB) |
| UI 스모크 | `#online` 딥링크로 패널 렌더 확인(스크린샷 `D:\rea-out\_tmp\edweb-online.png`) |

---

## 13. 실서버 대조 — NAS Multirole (2026-12-02 실측)

`client/tools/capture-online.mjs` + `edopro_web`의 WS⇄TCP 프록시로 **실제 Multirole(192.168.0.4:7911)** 과
대화해 바이트를 캡처했다. 캡처: `captures/multirole-*.json` (원본 hex 포함)

### 13.1 실측 패킷

| 순서 | 패킷 | 크기 | 값 |
|---|---|---|---|
| 1 | `CTOS_PLAYER_INFO` → | 40 | `CAPTURE` (UTF-16) |
| 2 | `CTOS_CREATE_GAME` → | 348 | HostInfo(mode 0, MR5, LP 8000, 240초) |
| 3 | `STOC_CREATE_GAME` ← | 4 | `01 00 00 00` (gameid 1) |
| 4 | `STOC_JOIN_GAME` ← | **68** | lflist 0 · rule 0 · mode 0 · duel_rule **5** · LP **8000** · hand 5 · draw 1 · time **240** · team 1v1 · bestOf 1 · **handshake 0xF1016201** · client **41.0** / core **11.0** |
| 5 | `STOC_HS_PLAYER_ENTER` ← | **42** | name(40) + pos(1) + 패딩(1) |
| 6 | `STOC_HS_PLAYER_CHANGE` ← | 1 | `0x0a` = pos 0 · NOTREADY |
| 7 | `STOC_TYPE_CHANGE` ← | 1 | **`0x10`** = pos 0 + **호스트 비트** |

### 13.2 캡처로 **고친** 것

| 이전 가정 | 실측 | 조치 |
|---|---|---|
| `TYPE_CHANGE` = pos (0..7) | `0x10 \| pos` (호스트 비트) | `parseTypeChange` → `{pos, isHost, raw}` 로 수정 |
| `HS_PLAYER_ENTER` = 44B(정렬 4) 또는 41B | **42B**(정렬 2) | 문서·테스트 정정(파서는 pos 오프셋 40 이라 영향 없음) |
| `sizes.max` 유효 | Multirole 은 `max=0` | 0 = 미정으로 해석(문서화) |

### 13.3 재현

```powershell
# 1) 프록시 (refs/edopro_web/proxy, 의존성 0)
node src/server.mjs D:\rea-out\edopro-web\captures\proxy-config.json
#    → 127.0.0.1:7010, /api/servers/nas/connect , /api/servers/nas/rooms

# 2) 캡처(방 하나를 만들고 5초 뒤 닫는다 — 서버에 빈 방이 잠깐 생김)
cd client
node tools/capture-online.mjs ws://127.0.0.1:7010/api/servers/nas/connect CAPTURE
```

### 13.4 남은 확인

- 실제 **대전**(UPDATE_DECK → HS_READY → DUEL_START → GAME_MSG)은 상대가 필요해 아직 캡처하지 않았다.
- `getrooms` 응답 스키마는 프록시를 통해 확인 가능(현재 방 0개).

---

## 14. 덱 파서 · 같은 오리진 WS 브리지 (2026-12-03)

### 14.1 `.ydk` 마커 (버그 수정)

EDOPro 실파일은 구역을 **`#main` / `#extra` / `!side`** 로 표시한다(실측: `D:\edopro\deck\Time Wizard 1125.ydk` 2·83·114행).
이전 구현은 `#...` 을 전부 주석으로 넘겨 **엑스트라가 메인으로 섞였다**(55/0/15 → 40/15/15로 정정).
파서는 `src/data/ydk.ts` 한 곳이며 로컬 듀얼도 이걸 쓴다. 골든: `test/ydk.test.ts`(4+2).

### 14.2 브라우저 → NAS 서버 경로

브라우저는 **raw TCP를 열 수 없다**. 그래서:

```
브라우저 ──wss/ws──▶ 클라이언트 nginx /duel-ws/ ──▶ edopro-proxy:7010 ──TCP──▶ NAS Multirole 7911/7914
   (같은 오리진)                 (edopro-net)              (WS⇄TCP)
```

| 구성 | 값 |
|---|---|
| 프록시 컨테이너 | `edopro-proxy` (`node:22-alpine`, `-p 7010:7010`, `--network edopro-net`) |
| 클라이언트 nginx | `location /duel-ws/` → `resolver 127.0.0.11` + `edopro-proxy:7010` |
| 패널 기본값 | `ws(s)://<페이지 호스트>/duel-ws/api/servers/{nas|nas2}/connect` |
| 서버 선택 | **내 서버** 드롭다운(`nas` 7911 / `nas2` 7914) |

→ 주소를 직접 입력할 필요 없이 **드롭다운 + 접속**이면 된다. `nas`/`nas2`는 미니PC 프록시 설정이 NAS를 가리킨다.

### 14.3 HTTPS(8451) — 원인과 해결

`https://sw20103.synology.me:8451` 은 **DSM 역프록시가 WebSocket 업그레이드 헤더(Upgrade/Connection)를 넘겨주지 않아** 실패한다.

근거(실측):
- `curl --http1.1` 로 8451 에 Upgrade 요청 → **우리 프록시의 404 JSON**(`{"error":"Not found"}`) 이 돌아옴
  = 요청이 **일반 HTTP**로 도착(업그레이드 이벤트가 발생하지 않음).
- 같은 요청을 `http://192.168.0.53:7560/duel-ws/...` 로 보내면 **101 Switching Protocols**.
- DSM 규칙: `ReverseProxy.json` → `Edopro web (8451 → 192.168.0.53:7556)`, `customize_headers: []`.

해결(DSM UI, 2분):
1. 제어판 → 로그인 포털 → 고급 → **역방향 프록시** → `Edopro web` 규칙 **편집**
2. **사용자 지정 헤더** 탭 → 생성 2개
   - `Upgrade` = `$http_upgrade`
   - `Connection` = `$connection_upgrade` (변수 미지원이면 `upgrade`)
3. 저장 후 `https://sw20103.synology.me:8451/#online` 재시도

그때까지는 **`http://192.168.0.53:7560/#online`**(LAN)을 쓴다. 패널은 HTTPS에서 WS 실패 시
**LAN 주소 링크를 자동 표시**한다(0.10.7).

### 14.4 검증(실측)

| 항목 | 결과 |
|---|---|
| `http://…:7560/duel-ws/healthz` | `{"ok":true}` |
| `ws://…:7560/duel-ws/api/servers/nas/connect` | `JOIN_GAME` 68B · MR5 · LP 8000 · 240초 |
| UI E2E(헤드리스, 실제 클릭) | `.ydk` 주입 → 접속 → **방 생성** `방 대기(준비)` · 오류 0 |
| `wss://…:8451/duel-ws/...` | 실패(역프록시 WS 미지원) |




---

## 15. NAS 서버 접속 규칙 — **7914(머큐리 프론트)** (2026-12-03)

NAS의 `multirole` 스택은 7911(직접)과 **7914(머큐리 프론트)** 두 포트를 연다. 운영 문서 기준 **플레이어는 7914만** 쓴다.

| 항목 | 7914 (프론트, 권장) | 7911 (직접) |
|---|---|---|
| 방 생성 | **JOIN_GAME 의 pass = 방 문자열** (먼저 들어온 사람이 방을 만든다) | `CREATE_GAME` + HostInfo |
| 방 이름·규칙 | `이름#비밀번호#옵션` (예 `duel#1#l=4000,t=300`) · **19자 제한** | HostInfo 필드 |
| 봇·정리·IP kick | ✅ | ❌ |

그래서 패널은:
- 기본 서버 = **7914**
- `방 이름` + `옵션`(`l=`, `t=`, `h=`, `d=`, `b=`, `m=`, `x=`, `s=`, `r=`, `ocg`/`tcg`) → **방 문자열** 자동 조합(≤19) → `JOIN_GAME.pass` 로 전송
- 7911 선택 시에만 HostInfo(금제·LP·시간·패·드로우·모드) 사용

### 15.1 HostInfo `DeckSizes` 오프셋 수정

`DeckSizes` 는 정렬 2 → **offset 54**(`extra_rules` 바로 뒤). 이전 구현은 56에 써서 서버 방 목록에
`main_min 0 / main_max 40` 으로 보였다. 수정 후 실측: `main 41/59 · extra 2/13 · side 3/12` 를 보내면
`/api/getrooms` 가 **그대로** 보고한다. 기본값 40~60/0~15/0~15 도 정상 표시.
