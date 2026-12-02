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
| `HS_PLAYER_ENTER` | `u16 name[20]` + `u8 pos` (pos 오프셋은 정렬/packed 모두 40) |
| `HS_PLAYER_CHANGE` | `u8 status` = `pos<<4 | state` (state 9=READY, a=NOTREADY, 8=OBSERVE, b=LEAVE) |
| `HS_WATCH_CHANGE` | `u16 count` |
| `TYPE_CHANGE` | `u8 type` (0..5 플레이어, 7 관전) |
| `ERROR_MSG` | `u8 type` + (join/deck/version 상세) — 정렬 시 코드는 offset 4 |
| `HAND_RESULT` / `TP_RESULT` | `u8 ×2` / `u8` |
| `GAME_MSG` | 아래 §6 |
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

### 12.3 아직 안 되는 것 (의도)

- 프롬프트를 **보드에서 클릭해 응답**하는 것 → `DuelScreen`(WebGL)과 연결 필요
- 사이드 교환 UI · 재접속 자동 복원
- 방 목록(로비) — 서버 `getrooms` HTTP 는 아직 안 붙임
- 실제 서버와의 캡처 대조 — 다음 단계(`docs/REFERENCES.md` §7)

### 12.4 검증(실측)

| 항목 | 결과 |
|---|---|
| `npm run typecheck` | 오류 0 |
| `npm test` | **42 passed** (proto 23 · transport 7 · remote 9 · replay 3) |
| `npm run build` | 성공 · `index-*.js` **97.84 kB** (gzip 34.29 kB) |
| UI 스모크 | `#online` 딥링크로 패널 렌더 확인(스크린샷 `D:\rea-out\_tmp\edweb-online.png`) |
