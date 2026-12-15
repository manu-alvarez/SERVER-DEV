"""One private OpenAI-style route to an explicitly free Hermes model."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hmac
import json
import os
from threading import BoundedSemaphore
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, ProxyHandler, Request

from qwen import NoRedirect

MODEL = "liquid/lfm-3-1.7b:free"
API = "https://openrouter.ai/api/v1/chat/completions"
SLOT = BoundedSemaphore(1)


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

    def error(self, code, message):
        self.send_json(code, {"error": {"message": message}})

    def auth(self):
        token = ("Bearer " + os.environ["HERMES_BRIDGE_TOKEN"]).encode()
        if hmac.compare_digest(self.headers.get("Authorization", "").encode(), token):
            return True
        self.error(401, "Authentication required")
        return False

    def do_GET(self):
        if not self.auth():
            return
        if self.path == "/v1/models":
            return self.send_json(200, {"object": "list", "data": [
                {"id": MODEL, "object": "model", "created": 0, "owned_by": "OpenRouter free",
                 "context_length": 262144}]})
        self.error(404, "Unsupported path")

    def do_POST(self):
        if not self.auth():
            return
        if self.path != "/v1/chat/completions":
            return self.error(404, "Unsupported path")
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if not 0 < n <= 1048576 or self.headers.get("Transfer-Encoding"):
                raise ValueError
            v = json.loads(self.rfile.read(n))
            if v.get("model") != MODEL or type(v.get("stream", False)) is not bool or v.get("tools") or v.get("functions"):
                raise ValueError
            messages = v["messages"]
            if not 1 <= len(messages) <= 64:
                raise ValueError
            if any(m["role"] not in ("system", "user", "assistant") or
                   not isinstance(m.get("content"), str) for m in messages):
                raise ValueError
            messages = [{"role": m["role"], "content": m["content"]} for m in messages]
        except (KeyError, TypeError, ValueError, AttributeError, OSError):
            return self.error(400, "Only text requests without tools on the approved model")
        if not SLOT.acquire(False):
            return self.error(429, "Private Hermes bridge busy")
        try:
            payload = {"model": MODEL, "messages": messages, "max_tokens": 1024,
                       "provider": {"allow_fallbacks": False,
                                    "max_price": {"prompt": 0, "completion": 0, "request": 0}}}
            req = Request(API, json.dumps(payload).encode(),
                          {"Authorization": "Bearer " + os.environ["OPENROUTER_SUITE_KEY"],
                           "Content-Type": "application/json"})
            with build_opener(NoRedirect(), ProxyHandler({})).open(req, timeout=30) as res:
                raw = res.read(1048577)
            if len(raw) > 1048576:
                raise ValueError
            result = json.loads(raw)
            if result["model"] != MODEL or result["usage"]["cost"] != 0:
                return self.error(502, "Unverified upstream route/cost")
            if v.get("stream"):
                choice = result["choices"][0]
                msg = choice["message"]
                base = {k: result[k] for k in ("id", "model", "created")}
                parts = [{"delta": {"role": "assistant", "content": msg.get("content") or ""},
                          "finish_reason": None},
                         {"delta": {}, "finish_reason": choice.get("finish_reason") or "stop"}]
                data = ("".join("data: "+json.dumps({**base, "object": "chat.completion.chunk",
                        "choices": [{"index": 0, **part}]})+"\n\n" for part in parts) +
                        "data: [DONE]\n\n").encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            else:
                self.send_json(200, result)
        except HTTPError as exc:
            status = exc.code
            exc.close()
            self.error(429 if status in (402, 429) else 502, "Free model unavailable")
        except (ValueError, KeyError, TypeError, TimeoutError, URLError, OSError):
            self.error(502, "Free model unavailable")
        finally:
            SLOT.release()


if __name__ == "__main__":
    with ThreadingHTTPServer(("0.0.0.0", 8788), Handler) as server:
        server.serve_forever()
