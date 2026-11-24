#!/usr/bin/env python3
"""Minimal progress sync API for Session Hub (stdlib only).

GET  /api/progress  -> stored JSON state (404 if none)
PUT  /api/progress  -> save JSON state
Header "X-Sync-Key: <password>" selects the profile (stored as sha256 hash).
Listens on 127.0.0.1 only; nginx proxies /api/ to it.
"""
import hashlib
import json
import os
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DATA_DIR = os.environ.get("SYNC_DATA_DIR", "/var/lib/session-hub")
HOST = os.environ.get("SYNC_HOST", "127.0.0.1")
PORT = int(os.environ.get("SYNC_PORT", "8787"))
MAX_BODY = 3 * 1024 * 1024


def profile_path(key):
    digest = hashlib.sha256(("session-hub:" + key).encode("utf-8")).hexdigest()
    return os.path.join(DATA_DIR, digest + ".json")


class Handler(BaseHTTPRequestHandler):
    server_version = "SessionHubSync/1.0"

    def _send(self, code, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _key(self):
        key = (self.headers.get("X-Sync-Key") or "default").strip() or "default"
        if len(key) > 200:
            self._send(400, {"error": "Слишком длинное имя профиля"})
            return None
        return key

    def do_GET(self):
        if self.path.rstrip("/") == "/api/health":
            return self._send(200, {"ok": True})
        if self.path.rstrip("/") != "/api/progress":
            return self._send(404, {"error": "not found"})
        key = self._key()
        if key is None:
            return
        path = profile_path(key)
        if not os.path.exists(path):
            return self._send(404, {"error": "no data"})
        with open(path, "r", encoding="utf-8") as f:
            self._send(200, json.load(f))

    def do_PUT(self):
        if self.path.rstrip("/") != "/api/progress":
            return self._send(404, {"error": "not found"})
        key = self._key()
        if key is None:
            return
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            return self._send(413, {"error": "bad size"})
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
            if not isinstance(data, dict):
                raise ValueError
        except Exception:
            return self._send(400, {"error": "invalid json"})

        os.makedirs(DATA_DIR, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=DATA_DIR, suffix=".tmp")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False)
        os.replace(tmp, profile_path(key))
        self._send(200, {"ok": True, "updatedAt": data.get("updatedAt", 0)})

    def log_message(self, fmt, *args):
        pass


if __name__ == "__main__":
    os.makedirs(DATA_DIR, exist_ok=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
