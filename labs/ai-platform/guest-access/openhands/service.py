"""Private service for the single-owner native checklist generator."""
from hashlib import sha256
from hmac import compare_digest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import tempfile
from threading import BoundedSemaphore
from artifact import parse

LIMIT = 16384
ROUTE = "/v1/apps/checklist"
BUSY = BoundedSemaphore(1)

def config():
    token, uid = os.environ.get("CHECKLIST_TOKEN", ""), os.environ.get("CHECKLIST_OWNER", "")
    if len(token) < 32 or not uid or not uid.isascii():
        raise RuntimeError("Dedicated service credentials are required")
    root = Path(os.environ.get("CHECKLIST_TMPFS", "/tmp"))
    if not root.is_dir():
        raise RuntimeError("A private tmpfs workspace is required")
    return token, uid, root

def run_build(spec, root):
    from tool_adapter import build_native
    with tempfile.TemporaryDirectory(dir=root, prefix="job-") as work:
        result = build_native(spec, Path(work))
        data = (result / "index.html").read_bytes()
        manifest = json.loads((result / "manifest.json").read_bytes())
        if len(data) > LIMIT or manifest["sha256"] != sha256(data).hexdigest():
            raise ValueError("Invalid generated document")
        return {"html": data.decode(), "manifest": manifest}

class Handler(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(8)
        return super().setup()

    def log_message(self, *_):
        pass

    def reply(self, status, value):
        raw = json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(raw)))
        self.send_header("Cache-Control","no-store")
        self.send_header("X-Content-Type-Options","nosniff")
        self.end_headers()
        self.wfile.write(raw)

    def do_POST(self):
        if self.path != ROUTE:
            return self.reply(404, {"error":"Unknown endpoint"})
        token, uid, root = self.server.settings
        if not (compare_digest(self.headers.get("Authorization","").encode(), f"Bearer {token}".encode())
                and compare_digest(self.headers.get("X-Central-Owner","").encode(), uid.encode())):
            return self.reply(403, {"error":"Forbidden"})
        try:
            if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length",[])) != 1:
                return self.reply(400,{"error":"Bad framing"})
            size = int(self.headers["Content-Length"])
            if not 0 < size <= LIMIT:
                return self.reply(413,{"error":"Bad size"})
            raw = self.rfile.read(size)
            if len(raw) != size:
                raise ValueError("Incomplete payload")
            spec = parse(json.loads(raw))
        except (ValueError,TypeError,OSError):
            return self.reply(400,{"error":"Invalid checklist specification"})
        if not BUSY.acquire(False):
            return self.reply(429, {"error":"Busy"})
        try:
            data = run_build(spec, root)
        except (ValueError, RuntimeError, OSError, ImportError):
            return self.reply(503,{"error":"Native worker unavailable"})
        finally:
            BUSY.release()
        self.reply(200,data)

def main():
    settings = config()
    # Initialize the SDK once, outside request threads and without network telemetry.
    os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")
    os.environ.setdefault("OTEL_SDK_DISABLED", "true")
    from tool_adapter import build_native
    if not callable(build_native):
        raise RuntimeError("The native OpenHands executor is unavailable")
    addr = os.environ.get("CHECKLIST_LISTEN","127.0.0.1")
    with ThreadingHTTPServer((addr,8792),Handler) as server:
        server.settings = settings
        server.serve_forever()

if __name__ == "__main__":
    main()
