# 온라인 대전 구현 노트 (7914 · 실제 서버)

> 2026-12-03 실측. 도구: `client/tools/probe-two.mjs` · `ui-two-client.mjs` · `ui-bot-test.mjs`
> 서버: NAS Multirole **7914 (머큐리 프론트)** → 7911, 미니PC `edopro-proxy`(7010) → nginx `/duel-ws/`.
> 브라우저는 TCP 를 못 열기 때문에 **같은 오리진 `/duel-ws/`** 만 쓴다.

## 1. 방 · 참가 (7914)

| 항목 | 값 |
|---|---|
| 접속 | `JOIN_GAME.pass` = 방 문자열 `이름[#비번][#옵션]` (UTF-16, ≤19자) |
| 방 생성 | **먼저 들어온 사람이 만든다**. 서버가 `STOC_CREATE_GAME` 으로 roomId 를 알려준다 |
| 두 번째 사람 | 같은 문자열로 JOIN → 기존 방에 붙는다(프론트가 이름→id 해석) |
| 주의 | 두 클라이언트가 **동시에** 접속하면 각자 방을 만든다(레이스). 실제로는 사람이 순서대로 들어오므로 문제 없음. 테스트는 3초 간격 |
| 봇 | 방 이름 `bot` / `b:<덱>` → 프론트가 WindBot 을 붙인다. 덱 검사 OFF(`bot_nocheck`) |
| 옵션 | **짧은 키**(19자 제한): `l=LP` `t=초` `b=판수` `h=패` `d=드로우` `m/x/s=덱장수` `r=MR` · `ocg`/`tcg` · `n`(금제 N/A) · `banlist=<파일>\|<섹션>` — 긴 이름(`lp=`, `time=`, `best=` …)도 허용(프론트 `RoomSpec.py`) |

## 2. ⚠ 코어 플레이어 번호 ≠ 방 자리 (가장 중요한 발견)

`STOC_TYPE_CHANGE` 의 pos(0/1)는 **로비 자리**다. 듀얼 코어의 플레이어 0/1은 **선공/후공**으로 정해진다.

- `MSG_START`(4) 의 **첫 바이트 = 이 스트림의 코어 플레이어 번호**.
  - `0x00` → 이 클라이언트가 코어 0 (선공)
  - `0x01` → 코어 1
  - 상위 니블(0x70) → 관전자
  - EDOPro `duelclient.cpp`: `isFirst = (playertype & 0xf) ? false : true`
- 증거: 방 P1(자리 0)이 가위바위보에서 지고 P2(자리 1)가 선공을 고르면 `MSG_NEW_TURN.player = 0`,
  P2 클라이언트가 `SELECT_IDLECMD(player=0)` 을 받는다.
- 그래서 클라이언트는 `room.selfPos` 가 아니라 **`state.me`(=MSG_START 첫 바이트)** 로
  프롬프트 주인·보드 시점·손패 앞면을 판단해야 한다.
- 구현: `engine/state.ts` `me`, `RemoteCore.self`, `DuelScreen.myPlayer`(상태 이벤트에서 갱신).

### 가위바위보 값

`CTOS_HAND_RESULT.res` 는 **1=가위, 2=바위, 3=보** (EDOPro `assert(1<=i<=3)`).
0 을 보내면 서버가 무시해서 **RPS 가 영원히 안 끝난다**(2026-12-03 실제로 겪음).

## 3. 프롬프트 라우팅

- 서버는 **같은 GAME_MSG 를 양쪽에 브로드캐스트**한다. 각 클라이언트는 `msg.player === 내 코어 번호` 인 것만 응답한다.
- 응답하지 않은 쪽은 `MSG_WAITING`(3) 을 받는다(정보용).
- `MSG_RETRY`(1) 는 응답이 규칙에 안 맞았다는 뜻 → 같은 프롬프트를 다시 처리해야 한다.
- `NEED_TYPES`: 10~26, 30, 31, 42, 132(RPS), 140~143.

## 4. 메시지 레이아웃 (실측 · 함정)

| 메시지 | 항목 크기 | 비고 |
|---|---|---|
| `SELECT_IDLECMD`(11) | 10B (code+ctrl+loc+seq u32) · activate 19B (+desc u64 +mode) | pos 없음 |
| `SELECT_BATTLECMD`(10) | 공격 8B (code+ctrl+loc+seq u8+direct) · activate 19B | |
| `SELECT_CHAIN`(16) | **23B** (code + **loc_info 10B(ctrl·loc·seq·pos)** + desc u64 + mode) | ⚠ 19B 로 읽으면 2번째 항목부터 깨진다 |
| `SELECT_CARD`(15) | 14B (code + loc_info 10B) | |
| `SELECT_TRIBUTE`(20) | 11B (code+ctrl+loc+seq u32+release) | |
| `SELECT_SUM`(23) | 18B (code+loc_info+param u32) | |
| `CONFIRM_DECKTOP`(30)/`CARDS`(31) | 10B (code+ctrl+loc+seq u32) | pos 없음 |
| `SORT_CARD`(25)/`CHAIN`(21) | 13B (code+ctrl+**loc u32**+seq u32) | |
| `ANNOUNCE_NUMBER`(143) | player, count u8, values u64 | `SELECT_OPTION`(14) 도 같은 모양 |
| `ROCK_PAPER_SCISSORS`(132) | u8 player, 응답 i32 1..3 | 인게임 RPS |

`MSG_START`(4): u8 playertype · u32 lp0 · u32 lp1 · u16 deck0 · u16 extra0 · u16 deck1 · u16 extra1 (17B).
**새 듀얼마다 필드/패/묘지/체인을 초기화**해야 한다(재대결).

## 5. 프롬프트 응답 형식 (ocgcore)

- `SELECT_CARD/TRIBUTE/SUM`: `i32 type`(0=u32 인덱스, 1=u16, 2=u8, 3=비트, -1=취소) + `u32 count` + 인덱스들.
- `SELECT_UNSELECT_CARD`: `i32 0/1`(선택/해제) + `i32 index`, 취소 `i32 -1`.
- `SELECT_PLACE/DISFIELD`: count × (u8 player, u8 loc, u8 seq).
- `SORT_*`: count × i8 순열, 취소 `i8 -1`.
- `SELECT_COUNTER`: 카드 수 × i16.
- `SELECT_OPTION`: `i32 index`. `EFFECTYN/YESNO`: `i32 0/1`. `POSITION`: `i32 pos`.

## 6. 사이드 교환 (BO3)

서버: G1 종료 → `STOC_CHANGE_SIDE` → 각자 `CTOS_UPDATE_DECK` + **`CTOS_HS_READY`** → G2.
`DuelScreen` 은 그대로 두고 `MSG_START` 가 상태를 리셋한다. 패널의 사이드 편집기에서
메인/엑덱/사이드 사이를 옮기고 [제출 + 준비].

## 7. UI

- 보드는 **내 코어 자리** 기준. P2(코어 1)면 `mirrorField()` 로 위/아래를 맞바꾼다(카드는 똑바로).
- 손패 앞면은 내 자리만. 상대 마함은 뒷면.
- `effectstrings.json`(`sync-data.py` 생성) 으로 `desc` → 효과 문구("머추마치 후라이오스").
  `desc = (code << 4) | index` → `texts.str(index+1)`.
- 상대가 선택 중이면 "P? 선택 중…" 을 표시. TIME_LIMIT 은 도착 즉시 `TIME_CONFIRM`.

## 8. 검증 도구

```powershell
# 두 클라이언트 프로토콜 추적(RPS/선공/프롬프트/턴)
node tools/probe-two.mjs ws://192.168.0.53:7560/duel-ws/api/servers/nas2/connect "방이름#1" 25

# 실제 브라우저 2개로 한 판(서로 다른 RPS → 선공 선택 → 턴 종료로 주고받기)
node tools/ui-two-client.mjs https://sw20103.synology.me:8451/#online 90

# 봇 방에서 보드/프롬프트/응답 자동 진행
node tools/ui-bot-test.mjs https://sw20103.synology.me:8451/#online bot 75

# 보드 스크린샷
node tools/ui-shot.mjs https://sw20103.synology.me:8451/#online bot 40 shots/bot.png
```

## 9. 남은 것

- WindBot(raisemoon) 이 체인 창에서 자기 카드에 체인하려다 `forbid ActivateChainToMine` 을 반복해
  한 턴이 길어진다(서버/봇 규칙 문제, 클라이언트와 무관). 필요하면 봇 덱 규칙을 손본다.
- 7914 방 옵션으로 **커스텀 금제**는 `banlist=<파일>|<섹션>`(프론트 `RoomSpec.py`) — 파일 이름 목록을 UI 에 연동하려면 프론트 Banlists API 가 필요하다(현재는 `mode=ocg|tcg`/서버 기본값).
- 관전자(자리 7)는 보드만 보고 응답하지 않는다(의도). 관전 UI 는 다음 단계.
