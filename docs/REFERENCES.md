# 참고 자료 조사 — EDOPro 웹 클라이언트에 실제로 쓸 수 있는 것들

> 조사일 2026-12-02 · 대상: EdoproWeb(이 저장소)의 P3(온라인) 이후
> 방법: GitHub 검색(주제·키워드) → 후보 5개 로컬 클론 → 코드/API/라이선스 확인
> 클론 위치: `D:\rea-out\edopro-web\refs\` (`edopro_web`, `EDOpro-server-ts`, `ocgcore-wasm`, `koishipro-core.js`, `YGO-WASM`)

---

## 0. 결론 먼저

1. **서버를 새로 만들 필요가 없다.** 이미 EDOPro 프로토콜을 말하는 서버가 두 종류 있다.
   - 기존 Multirole/공식 Project Ignis 서버(7911/7912) + **WS⇄TCP 프록시**(`edopro_web/proxy`, 의존성 0)
   - **`EDOpro-server-ts`** — TypeScript 서버, **WebSocket으로 EDOPro 바이너리 프로토콜을 직접** 받는다(`WSHostServer`). 방·재접속·매칭·플러그인까지 구현돼 있다.
2. **내가 만든 `client/src/proto`는 이 후보들보다 얕다.** 프레이밍·HostInfo·기본 패킷만 있고, 게임 상태·프롬프트·사이드·관전·룸리스트가 없다. **`edopro_web`의 `lib/protocol` + `lib/game/duel.ts`로 대체**하는 것이 맞다(AGPL 호환).
3. **엔진/메시지/리플레이는 MIT 패키지로 정리 가능**: `koishipro-core.js`(2.0.1) + `ygopro-msg-encode`(1.4.1) + `ygopro-yrp-encode`.

---

## 1. 조사 기준

| 기준 | 이유 |
|---|---|
| **프로토콜 호환** | EDOPro 41.0.2(현재 우리 클라이언트)와 말이 통하는가 |
| **재사용 방식** | 실행(서버) / 포팅(코드) / 참고(설계) 중 무엇인가 |
| **라이선스** | 우리 저장소는 EDOPro 파생 → **AGPL-3.0** 준수. MIT는 자유, 무라이선스는 "실행만" |
| **활동성** | 마지막 push, 릴리스, 테스트 유무 |

---

## 2. 한눈에

| 후보 | 라이선스 | 최근 활동 | 무엇을 주는가 | 우리에게 |
|---|---|---|---|---|
| **ygovfproject/edopro_web** | AGPL-3.0 | 2026-11-04 (1커밋) | 브라우저 EDOPro 클라이언트 전체: TS 프로토콜, **1,945줄 duel 모델**, 프롬프트·사이드·관전 UI, **WS⇄TCP 프록시(의존성 0)**, sql.js 카드DB, 계정/클라우드덱 API | **포팅 1순위** |
| **diangogav/EDOpro-server-ts** | *LICENSE 파일 없음* (package.json `ISC`) | 2026-12-02 (v2.19.0) | TS 서버: EDOPro 7911 + YGOPro 7711, **WSHostServer**, 방/재접속/매칭/밴리스트/리플레이/플러그인/Elo | **실행 후보 1순위**, 코드 복사는 금지 |
| **purerosefallen/koishipro-core.js** | MIT | 2026-12-02 (2.0.1) | Node/브라우저 ocgcore WASM 래퍼 + `ygopro-msg-encode` 연동 + sql.js 카드리더 + 스크립트 리더 + **YRP 재생** | 엔진 계층 대체/보강 |
| **n1xx1/ocgcore-wasm** | MIT | 2026-11-17 (0.1.7) | 유지보수되는 core WASM 빌드(동기/JSPI), `createDuel` API, 테스트 | 우리 `wasm/` 포크 대체 후보 |
| **Beltag-Paula/YGO-WASM** | MIT(README는 AGPL 표기) | 2026-11-04 | 2탭 대전 서버(HTTP JSON) + **match.js: 플레이어별 뷰/프롬프트 분리**, 카드 아트 캐시 | 라우팅·정보 은닉 설계 참고 |
| **mycard/srvpro** | AGPL-3.0 | 2026-11-25 (210★) | 실서비스 래더 서버: 자동매칭, 재접속, WindBot, 대회 모드, 리플레이 저장 | 운영 참고(직접 쓰려면 TCP) |
| **purerosefallen/ygopro-msg-encode** | MIT | 2026-11-25 | 모든 MSG_* 타입 encode/decode (1.46MB) | `prompts.ts` 대체/검증 |
| **purerosefallen/ygopro-yrp-encode** | MIT | — | YRP/YRP2/YRP3D 리플레이 인코더 | `engine/yrpx.ts` 검증 |
| **erwinmsmith/YGO-Bench** | MIT | 2026-11-23 | ocgcore + LLM 대전 벤치마크, 시각 리플레이 | AI 테스트 하네스 |
| **sbl1996/ygo-agent** | NOASSERTION | 2024-08 | RL/LLM 봇 | AI 상대 참고 |
| **IceYGO/ygosharp** | MIT | 2024-05 | C# 서버 구현(프로토콜·룸) | 서버 설계 참고 |
| **dsdwsd/ygopro-mcp** | 없음 | 2026-11-30 | Python 프로토콜 클라이언트 + `.yrp` 디코더 + 상태 엔진 | 메시지 레이아웃 교차검증 |

---

## 3. 상세

### 3.1 `ygovfproject/edopro_web` — 가장 직접적인 답

```
web/src/lib/protocol/{binary,constants,packets,gamemsg}.ts   ← EDOPro 바이너리 프로토콜 (TS)
web/src/lib/ocg/…                                            ← ocgcore-wasm 메시지 리더(벤더링)
web/src/lib/game/duel.ts       1,945줄                       ← 필드/프롬프트/애니메이션 모델
web/src/components/duel/Board.tsx 912줄 · Prompts.tsx 673줄  ← 프롬프트 UI, 사이드덱 다이얼로그
proxy/src/{server,websocket}.mjs  299+173줄                  ← WS⇄TCP + 방목록 CORS, **의존성 0**
api/                                                          ← 계정(Google/Discord) + 클라우드 덱(SQLite)
```

- 규모: 73파일 / **20,739 LOC**, AGPL-3.0, 1커밋(2026-11-04) — 성숙도는 낮지만 범위는 완전체.
- `packets.ts`가 **HostInfo 읽기/쓰기(68B)**, `PacketSplitter`, 오류 디코드, 챗2까지 구현 — 내가 만든 것과 같은 일을 더 넓게 한다.
- `gamemsg.ts`는 MSG_START/WAITING/UPDATE_DATA/UPDATE_CARD 같은 **서버 합성 메시지**까지 처리.
- `proxy/config.example.json` 에 **공식 Project Ignis 서버 목록**(eu/us `7911/7912`, 방목록 `7922/7923`, Asia `ignis-duel.ygopro.cn:44444`)이 들어 있다 → 우리가 바로 붙여볼 수 있는 대상.
- 주의: `duel.ts`가 매우 크고 Next.js/MUI 전제. **전부 이식하지 말고 프로토콜 + duel 모델만** 떼어내는 것이 현실적.

### 3.2 `diangogav/EDOpro-server-ts` (Evolution Server) — 서버를 안 만들어도 되는 이유

- v2.19.0, Node ≥24.22, pnpm, TypeScript, Jest, Biome, 플러그인 구조, 문서 13편.
- **두 엔진/두 프로토콜**: EDOPro(7911) + YGOPro srvpro2(7711), **교차 대전(experimental)**.
- `src/socket-server/WSHostServer.ts` — **WebSocket으로 EDOPro 바이너리 프로토콜**을 받는다(브라우저 직결 가능).
- `src/edopro/{room,deck,messages,replay,ban-list,client,rock-paper-scissor}` — 우리가 직접 구현하려던 룸/덱/메시지/리플레이 계약이 이미 있다.
- **재접속**, 방 reentry, reserved duel, ELO/achievements 플러그인, Prometheus 메트릭.
- 엔진은 `koishipro-core.js` 2.0.0 사용 → 우리와 같은 코어 계열.
- ⚠ **LICENSE 파일이 없다**. package.json 은 `ISC` 라고만 적혀 있다. → **서버로 실행**은 문제 없지만 **코드 복사는 권장하지 않는다**(권리 불명확). 필요하면 저장소에 라이선스 문의.

### 3.3 `koishipro-core.js` (MIT) — 엔진 계층을 패키지로

- Node + 브라우저 동시 지원, ESM/CJS, 타입 정의 포함.
- `ygopro-msg-encode`로 **모든 메시지를 타입으로** 파싱, `sql.js` 카드 리더, zip/dir 스크립트 리더, **YRP 재생**, advancors.
- 우리 `core/ocgcore.ts`(C 심 바인딩) + `duel/prompts.ts`(23종 수작업 디코드)를 **대체할 수 있는 유일한 MIT 후보**.
- 다만 우리 `LocalCore`는 이미 검증됐다(턴 15 결착, RETRY 0). **한 번에 갈아타지 말고**, 온라인/리플레이처럼 새로 만지는 경로부터 적용.

### 3.4 `ocgcore-wasm` (MIT) — 코어 빌드 유지보수

- `createDuel({flags, seed, team1…})` API, 동기 빌드 + JSPI 비동기 빌드, 테스트 포함, 0.1.7.
- 우리는 `wasm/`에 자체 `webapi.cpp`(`_web_*`)를 두고 있다 → 유지보수 부담을 넘길 수 있는 선택지. 단, 마이그레이션 비용 있음.

### 3.5 `YGO-WASM` (MIT) — "두 탭이 서로 대전"의 최소 구현

- `server.js`(Express) + `match.js`(34.6KB) + `ocgcore.wasm`(4.9MB) + `prompts.js`.
- **핵심 참고점**: `match.js`가 플레이어별 **뷰/이벤트/프롬프트**를 분리해 내려준다(상대 패 정보 은닉). 서버에서 "누구에게 무엇을 보낼지"를 어떻게 나누는지에 대한 실전 예.
- 프로토콜은 EDOPro 바이너리가 아니라 **HTTP JSON** → 그대로는 못 쓰지만, 자체 서버를 만들 경우 구조 참고.

### 3.6 `srvpro` (AGPL) — 실서비스가 어떻게 도는지

- 7911(YGOPro TCP) + 7922(관리/방목록 HTTP). 자동매칭, 재접속, WindBot, 대회 모드, 리플레이 저장, 연장 규칙.
- **TCP 전용**이라 브라우저는 직접 못 붙는다 → 프록시 필요(3.1의 proxy가 그 역할).
- 우리 NAS의 Multirole(7911/7914)과 같은 계열. 이미 있는 인프라를 그대로 쓰는 것이 가장 빠르다.

---

## 4. 그래서 어떤 경로로 갈까

| 경로 | 클라이언트 작업 | 서버 작업 | 호환 | 리스크 |
|---|---|---|---|---|
| **A. 기존 서버 + 프록시** (Multirole 7911 / 공식 PI) | 프로토콜 + duel 모델 포팅 | **0** (`proxy` 그대로) | EDOPro 41 ✅ | 서버 기능(재접속·매칭)은 서버 몫 |
| **B. `EDOpro-server-ts` 운영** | A와 동일 | 설정·배포만 | EDOPro 41 ✅ (+YGOPro) | 무라이선스, 운영 복잡도(DB/Redis) |
| **C. 자체 `ws-duel.mjs`** | A와 동일 | 엔진 루프·방·재접속 직접 | 우리 마음 | 가장 오래 걸리고, 이미 있는 걸 재구현 |

**권장: A.** 이미 NAS에 Multirole이 있고, `edopro_web/proxy`가 의존성 0으로 정확히 그 일을 한다.
B는 "방/재접속/매칭까지 우리가 갖고 싶을 때" 옵션. C는 지금 하지 말 것.

---

## 5. 내가 만든 `client/src/proto` 평가 (냉정하게)

| 항목 | 상태 |
|---|---|
| 프레이밍(`YgoProFramer`)·전송(`OnlineTransport`) | **쓸 만함** — 반패킷/붙은패킷, 송신 큐, TIME_CONFIRM 자동응답, 테스트 7개 |
| `opcodes` · `binary` | 정확하지만 **최소한** |
| `hostInfo` | 읽기/쓰기 있음. 단 `banlistHash` 명명 차이, 룸리스트·커스텀 규칙 없음 |
| `clientPackets`/`serverPackets` | **입문용**. 에러 상세·챗2·관전·재접속·사이드 흐름 없음 |
| 게임 상태/프롬프트/사이드 | **없음** (이게 P3의 90%) |
| 검증 | 합성 바이트 30개 — 실제 서버와 대조 안 함 |

→ **결론: `proto`는 "프레이밍+전송"만 남기고, 나머지는 `edopro_web`의 `lib/protocol`(AGPL, 360줄) + `lib/game/duel.ts`(1,945줄) 포팅으로 대체**하는 것이 맞다.
내 테스트(프레이밍·전송)는 그대로 회귀 자산으로 쓰면 된다.

---

## 6. 라이선스 정리

| 코드 | 라이선스 | 우리가 복사해도 되나 |
|---|---|---|
| EDOPro / ygopro-core / **edopro_web** / srvpro | **AGPL-3.0(-or-later)** | ✅ (우리도 AGPL, 소스 공개 유지) |
| koishipro-core.js · ocgcore-wasm · ygopro-*-encode · YGO-WASM · YGO-Bench | **MIT** | ✅ (저작권 고지 유지) |
| EDOpro-server-ts | **파일 없음** | ⚠ 실행만. 복사 금지 |
| ygo-agent | NOASSERTION | ⚠ 확인 전 복사 금지 |
| 카드 이미지/텍스트 | Konami 등 | ❌ 재배포 주의(현재와 동일) |

---

## 7. 다음 액션 (권장 순서)

1. `edopro_web` `proxy` 를 그대로 띄워 **우리 NAS Multirole(7911)** 에 붙여 본다 (`config.json` 의 서버 항목만 교체).
2. `edopro_web` `web/src/lib/protocol/*` 를 우리 `client/src/proto` 로 포팅(파일 단위, 테스트 유지).
3. `web/src/lib/game/duel.ts` 에서 **온라인에 필요한 부분만** 추출: 필드/프롬프트/사이드/관전. (애니메이션·FX는 제외)
4. 실제 서버와 **캡처 대조**: `tcpdump`/프록시 로그로 `STOC_JOIN_GAME` 68B, `TIME_LIMIT` 4B, `GAME_MSG` 단건 여부 확인.
5. 그 다음에 `RemoteCore` — `transport` + `duel` 모델 + `prompts` 연결.
6. (선택) `koishipro-core.js` 로 엔진 계층 통합, `ocgcore-wasm` 으로 `wasm/` 교체 검토.

---

## 8. 근거

- `refs/edopro_web/web/src/lib/protocol/packets.ts` (HOST_INFO_SIZE = 68, `PacketSplitter`)
- `refs/edopro_web/proxy/src/server.mjs` (WS⇄TCP, 허용 서버 목록, per-IP 제한)
- `refs/EDOpro-server-ts/src/socket-server/WSHostServer.ts` (WS로 EDOPro 프로토콜)
- `refs/EDOpro-server-ts/package.json` (`koishipro-core.js`, `ygopro-msg-encode`, `ws`)
- `refs/koishipro-core.js/index.ts` (export 목록) · `package.json` (MIT, 의존성)
- `refs/YGO-WASM/match.js` (플레이어별 뷰/프롬프트 분리)
- GitHub API 검색 결과(주제 `ygopro`, `ocgcore`, `ygopro replay` 등) — 2026-12-02
