# 실서버 캡처 (증거)

`client/tools/capture-online.mjs` 로 **실제 Multirole**(NAS, 192.168.0.4:7911)에 접속해 받은 바이트 기록이다.

- `multirole-*.json` — 패킷별 `proto / name / length / hex(앞 48B) / data(전체 hex) / at(ms)`
- `proxy-config.json` — 캡처에 쓴 WS⇄TCP 프록시 설정(로컬 전용, 커밋 대상 아님)
- `proxy.log` — 프록시 실행 로그(로컬 전용)

## 재현

```powershell
# 1) 프록시(참고 저장소 refs/edopro_web/proxy — 의존성 0)
node src/server.mjs D:\rea-out\edopro-web\captures\proxy-config.json

# 2) 캡처: 빈 방을 하나 만들고 약 5초 뒤 접속을 닫는다(방은 자동 폐기)
cd client
node tools/capture-online.mjs ws://127.0.0.1:7010/api/servers/nas/connect CAPTURE
```

## 주의

- 캡처 도구는 **빈 방을 만든다**(상대 없음). 끝나면 연결을 닫아 방을 정리한다.
- 서버 주소/포트는 `proxy-config.json` 에서 바꾼다. 운영 서버에 그대로 쏘지 말 것.
- 캡처 JSON 은 프로토콜 검증용이며, 닉네임 외 개인정보는 포함하지 않는다.
