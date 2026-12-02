"""데이터 갱신 API (stdlib only) — nginx 뒤에서 /api/ 로 프록시된다.

  GET  /api/data/status   → 상태 + data-meta.json 요약
  POST /api/data/refresh  → refresh.sh 실행(토큰 필요, 동시 1회, 쿨다운)

환경변수
  DATA_DIR       볼륨 경로 (기본 /data)
  REFRESH_SH     갱신 스크립트 (기본 /app/tools/refresh.sh)
  REFRESH_TOKEN  비우면 갱신 비활성(상태 조회만)
  REFRESH_COOLDOWN_SEC 기본 300
"""

import base64
import json
import lzma
import os
import struct
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DATA = os.environ.get("DATA_DIR", "/data")
SCRIPT = os.environ.get("REFRESH_SH", "/app/tools/refresh.sh")
TOKEN = os.environ.get("REFRESH_TOKEN", "")
COOLDOWN = int(os.environ.get("REFRESH_COOLDOWN_SEC", "30"))
PORT = int(os.environ.get("API_PORT", "8081"))

_lock = threading.Lock()
_state = {"state": "idle", "started": None, "finished": None, "code": None, "log": []}


def meta():
    try:
        with open(os.path.join(DATA, "data-meta.json"), encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


YRPX_ID = 0x58707279
YRP1_ID = 0x31707279
MAX_REPLAY = 64 * 1024 * 1024


def parse_replay(raw, filename=""):
    """.yrpX → {file,names,turns,packets:[[msg, base64]]} (JS 파서와 동일 규칙)."""
    if len(raw) < 32:
        raise ValueError("헤더 부족")
    ident, version, flags, _ts, data_size, _h = struct.unpack_from("<IIIIII", raw, 0)
    if ident == YRP1_ID:
        raise ValueError("구형식(.yrp)은 지원하지 않습니다")
    if ident != YRPX_ID:
        raise ValueError("리플레이가 아닙니다 (0x%x)" % ident)
    props = raw[24:29]
    header = 72 if (flags & 0x200) else 32
    if header > len(raw):
        raise ValueError("확장 헤더 잘림")
    if flags & 0x1:
        if data_size <= 0 or data_size > 128 * 1024 * 1024:
            raise ValueError("비정상 압축 크기")
        # ocgcore/EDOPro 는 **끝 마커 없는 raw LZMA1** 을 쓴다(FORMAT_ALONE 아님).
        p0 = props[0]
        lc = p0 % 9
        p0 //= 9
        lp = p0 % 5
        pb = p0 // 5
        dict_size = struct.unpack_from("<I", props, 1)[0]
        dec = lzma.LZMADecompressor(
            format=lzma.FORMAT_RAW,
            filters=[
                {
                    "id": lzma.FILTER_LZMA1,
                    "dict_size": dict_size,
                    "lc": lc,
                    "lp": lp,
                    "pb": pb,
                }
            ],
        )
        body = dec.decompress(raw[header:], data_size)
        while len(body) < data_size and not dec.needs_input:
            body += dec.decompress(b"", data_size - len(body))
        if len(body) != data_size:
            raise ValueError("해제 길이 불일치")
    else:
        body = raw[header:]

    pos = 0

    def u32():
        nonlocal pos
        if pos + 4 > len(body):
            raise ValueError("본문 잘림")
        v = struct.unpack_from("<I", body, pos)[0]
        pos += 4
        return v

    def utf16():
        nonlocal pos
        b = body[pos : pos + 40]
        pos += 40
        return b.decode("utf-16le", "ignore").split("\x00")[0]

    names = []

    def read_side():
        count = u32() if flags & 0x20 else (2 if flags & 0x2 else 1)
        if count > 16:
            raise ValueError("플레이어 수 비정상")
        for _ in range(count):
            names.append(utf16())

    if flags & 0x8:
        names.append(utf16())
        names.append(utf16())
    else:
        read_side()
        read_side()
    pos += 8 if (flags & 0x100) else 4

    packets = []
    turns = 0
    while pos + 5 <= len(body):
        msg = body[pos]
        ln = struct.unpack_from("<I", body, pos + 1)[0]
        pos += 5
        if pos + ln > len(body):
            break
        packets.append([msg, base64.b64encode(body[pos : pos + ln]).decode("ascii")])
        pos += ln
        if msg == 40:
            turns += 1
    return {
        "file": filename or "replay.yrpX",
        "names": names,
        "turns": turns,
        "packets": packets,
    }


def worker():
    _state.update(
        state="running", started=time.time(), finished=None, code=None, log=["start"]
    )
    try:
        p = subprocess.run(
            ["bash", SCRIPT, DATA], capture_output=True, text=True, timeout=3600
        )
        out = (p.stdout or "") + (p.stderr or "")
        _state["log"] = out.strip().splitlines()[-40:]
        _state["code"] = p.returncode
        _state["state"] = "done" if p.returncode == 0 else "failed"
    except Exception as e:  # noqa: BLE001
        _state["log"] = [str(e)]
        _state["code"] = -1
        _state["state"] = "failed"
    _state["finished"] = time.time()


class H(BaseHTTPRequestHandler):
    server_version = "edopro-data/1"

    def log_message(self, fmt, *args):  # 조용히
        pass

    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith("/api/data/status"):
            now = time.time()
            running = _state["state"] == "running"
            cooldown = 0
            if _state["finished"] and now - _state["finished"] < COOLDOWN:
                cooldown = int(COOLDOWN - (now - _state["finished"]))
            self._json(
                200,
                {
                    "enabled": bool(TOKEN),
                    "state": _state["state"],
                    "started": _state["started"],
                    "finished": _state["finished"],
                    "code": _state["code"],
                    "cooldown": cooldown,
                    "running": running,
                    "log": _state["log"],
                    "meta": meta(),
                },
            )
            return
        self._json(404, {"error": "not found"})

    def do_POST(self):
        if self.path.startswith("/api/replay/decode"):
            try:
                n = int(self.headers.get("Content-Length") or 0)
                if n <= 0 or n > MAX_REPLAY:
                    self._json(413, {"error": "file too large"})
                    return
                raw = self.rfile.read(n)
                out = parse_replay(raw, self.headers.get("X-Filename") or "")
                self._json(200, out)
            except Exception as e:  # noqa: BLE001
                self._json(400, {"error": str(e)})
            return
        if not self.path.startswith("/api/data/refresh"):
            self._json(404, {"error": "not found"})
            return
        # 토큰은 **선택**. 비어 있으면 누구나 누를 수 있고, 대신 30초 쿨다운으로 보호한다.
        if TOKEN:
            given = (self.headers.get("X-Token") or "").strip()
            if given != TOKEN:
                self._json(401, {"error": "unauthorized"})
                return
        if _state["state"] == "running":
            self._json(409, {"error": "already running"})
            return
        if _state["finished"] and time.time() - _state["finished"] < COOLDOWN:
            self._json(
                429,
                {
                    "error": "cooldown",
                    "retryIn": int(COOLDOWN - (time.time() - _state["finished"])),
                },
            )
            return
        threading.Thread(target=worker, daemon=True).start()
        self._json(202, {"ok": True, "state": "running"})


if __name__ == "__main__":
    print(
        "[api] listening on", PORT, "data=", DATA, "enabled=", bool(TOKEN), flush=True
    )
    ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
