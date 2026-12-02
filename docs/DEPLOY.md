# 배포 절차 (미니PC Docker)

> 실제 서비스: 미니PC `edopro-client` 컨테이너(nginx+api) → NAS Multirole 7914/7911.
> 포트: **7556**, **7560** (직접) · **https://sw20103.synology.me:8451/** (Synology 역프록시).

## 1. 빌드

```powershell
Set-Location "D:\rea-out\edopro-web\client"
npm run typecheck
npm test
npm run build          # dist/ (assets/index-*.js)
```

## 2. 파일 동기화 — **dist 만 복사하면 안 된다**

이미지에 들어가는 파일은 다음이다. 하나라도 바꿨으면 같이 올린다.

| 파일 | 들어가는 곳 | 바뀔 때 |
|---|---|---|
| `dist/` | `/usr/share/nginx/html` | 항상 |
| `nginx.conf` | `/etc/nginx/conf.d/default.conf` | 라우팅/캐시/업로드 제한 |
| `server/api.py` | `/app/api.py` | `/api/*` (데이터 갱신, 리플레이 해제) |
| `tools/sync-data.py`, `tools/refresh.sh` | `/app/tools/` | 데이터 갱신 |
| `repos.json` | `/app/repos.json` | 저장소 목록 |
| `docker/entrypoint.sh` | `/entrypoint.sh` | 기동 |

```powershell
ssh mini "rm -rf ~/edopro-client/dist"
scp -O -r dist mini:~/edopro-client/
scp -O client-files...   # 필요 시 server/api.py nginx.conf tools/sync-data.py repos.json
```

PowerShell 에서 여러 파일:
```powershell
scp -O -q "server\api.py" "mini:~/edopro-client/server/api.py"
scp -O -q "nginx.conf" "mini:~/edopro-client/nginx.conf"
scp -O -q "tools\sync-data.py" "mini:~/edopro-client/tools/sync-data.py"
```

## 3. 이미지 · 컨테이너

```powershell
ssh mini "cd ~/edopro-client && docker build -q -t edopro-client:<ver> ."
ssh mini "docker rm -f edopro-client 2>/dev/null; docker run -d --name edopro-client --restart unless-stopped --network edopro-net -p 7556:80 -p 7560:80 -v /home/hellzsub/edopro-data:/data edopro-client:<ver>"
```

`--network edopro-net` 는 `/duel-ws/` → `edopro-proxy:7010` 중계에 필요하다.

### 3-1. 공식 Lua 스크립트 넣기(볼륨은 root 소유)

```powershell
# 1) 로컬 EDOPro 의 script/official 을 zip 으로
Compress-Archive -Path "D:\edopro\script\official\*" -DestinationPath "D:\rea-out\_tmp\edopro-official.zip" -CompressionLevel Fastest
scp -O -q "D:\rea-out\_tmp\edopro-official.zip" "mini:~/edopro-official.zip"
# 2) 컨테이너 안에서 풀고 index.json 재생성 (extract_scripts.py 는 _tmp 에 있음)
ssh mini "docker cp ~/edopro-official.zip edopro-client:/tmp/x.zip; docker cp ~/extract_scripts.py edopro-client:/tmp/e.py; docker exec edopro-client python3 /tmp/e.py"
```

`extract_scripts.py` 는 `/data/script/edopro-base` 에 풀고, 우선순위
`delta-bagooska → expansions-2 → edopro-base` 로 `index.json` 을 만든다.

## 4. 검증

```powershell
# 정적/프록시
curl.exe -s -o NUL -w "%{http_code}\n" http://192.168.0.53:7560/
curl.exe -s -o NUL -w "%{http_code}\n" https://sw20103.synology.me:8451/

# 리플레이 해제 API
curl.exe -s -X POST -H "X-Filename: t.yrpX" --data-binary "@D:\edopro\replay\_LastReplay.yrpX" `
  http://192.168.0.53:7560/api/replay/decode -o out.json -w "%{http_code} %{size_download}\n"

# 브라우저 E2E (헤드리스)
node tools/ui-two-client.mjs https://sw20103.synology.me:8451/#online 70
node tools/ui-bot-test.mjs  https://sw20103.synology.me:8451/#online bot 75
node tools/ui-tabs-test.mjs https://sw20103.synology.me:8451/
node tools/ui-local-test.mjs https://sw20103.synology.me:8451/#duel 35
```

## 5. 롤백

```powershell
ssh mini "docker rm -f edopro-client; docker run -d --name edopro-client --restart unless-stopped --network edopro-net -p 7556:80 -p 7560:80 -v /home/hellzsub/edopro-data:/data edopro-client:<이전태그>"
```

이미지는 `docker images | grep edopro-client` 로 남아 있다.
