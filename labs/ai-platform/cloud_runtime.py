"""Authenticated text-only entry point for the private cloud opt-in route."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hmac
import json
import os
from threading import BoundedSemaphore
from urllib.request import build_opener, ProxyHandler, Request
from uuid import uuid4

from free_rotation import FreeRotation, NoFreeRoute, Route, openrouter_route
from qwen import NoRedirect

ALIAS = "suite-cloud-text"
LOCAL = "http://ai-platform-lab-gateway-1:8765/v1/chat/completions"
LOCAL_MODEL = "vps-qwen"


def local_reply(messages):
    if sum(len(m["content"].encode("utf-8")) for m in messages) > 720:
        raise ValueError("Text exceeds the small local fallback")
    req = Request(LOCAL, json.dumps({"model": LOCAL_MODEL, "messages": messages}).encode(),
                  {"Authorization": "Bearer " + os.environ["LOCAL_GATEWAY_TOKEN"],
                   "Content-Type": "application/json"})
    with build_opener(NoRedirect(), ProxyHandler({})).open(req, timeout=40) as res:
        msg = json.loads(res.read(262145))["choices"][0]["message"]["content"]
    if not isinstance(msg, str) or not msg.strip():
        raise ValueError("Local model returned no text")
    return msg


def handler_for(rotation, tokens):
    slot = BoundedSemaphore(2)

    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(8)

        def log_message(self, *_):
            pass

        def send_body(self, code, body, content_type="application/json", route=None):
            data = body.encode()
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            if route:
                self.send_header("X-Suite-Model", route)
            self.end_headers()
            self.wfile.write(data)

        def error(self, code, msg):
            self.send_body(code, json.dumps({"error": {"message": msg}}))

        def authorized(self):
            val = self.headers.get("Authorization", "").encode()
            if any(hmac.compare_digest(val, b"Bearer " + token.encode()) for token in tokens):
                return True
            self.error(401, "Authentication required")
            return False

        def do_GET(self):
            if not self.authorized():
                return
            if self.path != "/v1/models":
                return self.error(404, "Unsupported path")
            self.send_body(200, json.dumps({"object": "list", "data": [
                {"id": ALIAS, "object": "model", "created": 0, "owned_by": "private-suite"}]}))

        def do_POST(self):
            if not self.authorized():
                return
            if self.path != "/v1/chat/completions":
                return self.error(404, "Unsupported path")
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 16384 or self.headers.get("Transfer-Encoding"):
                    raise ValueError
                p = json.loads(self.rfile.read(size))
                if (p["model"] != ALIAS or p.get("tools") or p.get("functions") or p.get("tool_choice")
                    or p.get("n", 1) != 1 or type(p.get("stream", False)) is not bool):
                    raise ValueError
                messages = p["messages"]
                if not isinstance(messages, list) or not 1 <= len(messages) <= 16:
                    raise ValueError
                if any(m["role"] not in ("system", "assistant", "user") or
                       not isinstance(m["content"], str) for m in messages):
                    raise ValueError
                messages = [{"role": m["role"], "content": m["content"]} for m in messages]
            except (KeyError, ValueError, TypeError, AttributeError, OSError):
                return self.error(400, "Text-only route; tool calls and attachments are disabled")
            if not slot.acquire(blocking=False):
                return self.error(429, "Private router busy")
            try:
                reply, route = rotation.complete(messages, allow_cloud=True)
            except NoFreeRoute:
                return self.error(503, "No free route currently available")
            finally:
                slot.release()
            base = {"id": "chatcmpl-" + uuid4().hex, "created": 0, "model": ALIAS}
            if p.get("stream"):
                events = [{"delta": {"role": "assistant", "content": reply}, "finish_reason": None},
                          {"delta": {}, "finish_reason": "stop"}]
                body = "".join("data: "+json.dumps({**base, "object": "chat.completion.chunk",
                    "choices": [{"index": 0, **ev}]})+"\n\n" for ev in events)+"data: [DONE]\n\n"
                return self.send_body(200, body, "text/event-stream", route)
            self.send_body(200, json.dumps({**base, "object": "chat.completion", "choices": [
                {"index": 0, "message": {"role": "assistant", "content": reply}, "finish_reason": "stop"}]}),
                route=route)

    return Handler


if __name__ == "__main__":
    key = os.environ["OPENROUTER_SUITE_KEY"]
    approved = json.loads(os.environ["OPENROUTER_APPROVED_MODELS"])
    rotation = FreeRotation([openrouter_route(n, c, key) for n, c in approved],
                            Route(LOCAL_MODEL, local_reply, 1024))
    with ThreadingHTTPServer((os.environ["ROUTER_BIND"], 8785), handler_for(
            rotation, [os.environ["ROUTER_CLIENT_TOKEN"]])) as server:
        server.serve_forever()
