/**
 * 온라인 프로토콜 모듈 진입점 (P3 — RemoteCore).
 *
 * ⚠ 2026-12-02 조사 결과(`docs/REFERENCES.md` §5): 이 모듈은 **프레이밍/전송 계층만**
 *   회귀 자산으로 유지하고, HostInfo·메시지·게임 모델은 `ygovfproject/edopro_web` 의
 *   `web/src/lib/protocol` + `lib/game/duel.ts` 포팅으로 대체할 예정이다.
 *   (근거: 그쪽이 68B HostInfo 왕복·에러·챗2·1,945줄 duel 모델까지 이미 갖고 있다)
 *
 *   opcodes.ts        EDOPro 41.0.2 상수 (정본: gframe/network.h)
 *   binary.ts         LE 리더/라이터, UTF-16 고정 필드
 *   packets.ts        `[u16 len][u8 opcode][payload]` 프레이머
 *   hostInfo.ts       HostInfo 68B/20B 레이아웃 파서·라이터
 *   clientPackets.ts  CTOS 인코더
 *   serverPackets.ts  STOC 디코더 + GAME_MSG 분할
 *
 * 설계 원칙:
 *   - 이 계층은 **상태를 갖지 않는다**(프레이머 제외). UI·코어와 분리.
 *   - 원본 C++ 구조체의 **패딩까지** 그대로 다룬다(서버가 memcpy 로 보내기 때문).
 *   - 모르는 값은 버리지 않고 보존한다(로그·호환).
 */

export * from './opcodes.ts';
export * from './binary.ts';
export * from './packets.ts';
export * from './hostInfo.ts';
export * from './clientPackets.ts';
export * from './serverPackets.ts';
