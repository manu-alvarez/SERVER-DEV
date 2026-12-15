"""Private bridge that permits exactly one text-only OpenHuman RPC method."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hmac
import json
import os
from threading import BoundedSemaphore
from urllib.request import build_opener, ProxyHandler, Request

from qwen import NoRedirect

SLOT = BoundedSemaphore(1)
BASE = "http://ai-suite-openhuman-infer-core:7788/rpc"


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(8)

    def log_message(self, *_):
        pass

    def send_json(self, status, value):
        data = json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        target = ("Bearer " + os.environ["PANEL_TOKEN"]).encode()
        if not hmac.compare_digest(self.headers.get("Authorization", "").encode(), target):
            return self.send_json(401, {"error": "authentication required"})
        if self.path != "/prompt":
            return self.send_json(404, {"error": "unsupported route"})
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if not 0 < n <= 2048 or self.headers.get("Transfer-Encoding"):
                raise ValueError
            value = json.loads(self.rfile.read(n))
            text = value["text"]
            if set(value) != {"text"} or not isinstance(text, str) or not 1 <= len(text.encode()) <= 640:
                raise ValueError
        except (ValueError, KeyError, TypeError, OSError):
            return self.send_json(400, {"error": "one short text field required"})
        if not SLOT.acquire(False):
            return self.send_json(429, {"error": "busy"})
        try:
            content = {"jsonrpc": "2.0", "id": 1, "method": "openhuman.inference_prompt",
                       "params": {"prompt": text, "max_tokens": 128, "no_think": True}}
            req = Request(BASE, json.dumps(content).encode(),
                          {"Authorization": "Bearer " + os.environ["CORE_TOKEN"], "Content-Type": "application/json"})
            with build_opener(NoRedirect(), ProxyHandler({})).open(req, timeout=66) as response:
                reply = json.loads(response.read(65537))["result"]["result"]
            if not isinstance(reply, str) or not reply.strip():
                raise ValueError
        except (KeyError, ValueError, TypeError, OSError):
            return self.send_json(503, {"error": "OpenHuman text inference unavailable"})
        finally:
            SLOT.release()
        self.send_json(200, {"text": reply})


if __name__ == "__main__":
    with ThreadingHTTPServer(("0.0.0.0", 8787), Handler) as server:
        server.serve_forever()
