"""Offline-only OpenAI-compatible fixture. No external providers or tools."""
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import time
from qwen import ALIAS, BusyError, FixedOllama
from uuid import uuid4

MODEL = "lab-local"
MAX_BYTES = 65536
REPLY = "Respuesta simulada del laboratorio. No se llamó a ningún modelo ni se ejecutaron herramientas."


def make_handler(tokens, local_model=None):
    if len(tokens) != 2 or not all(tokens):
        raise ValueError("Two distinct nonempty service tokens are required")

    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(8)

        def log_message(self, *_):
            pass

        def send_json(self, status, value):
            self.send_bytes(status, json.dumps(value, ensure_ascii=False).encode(), "application/json")

        def send_bytes(self, status, data, kind):
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def authorized(self):
            auth = self.headers.get("Authorization", "").encode()
            if any(hmac.compare_digest(auth, ("Bearer " + token).encode()) for token in tokens):
                return True
            self.send_json(401, {"error": {"message": "Authentication required"}})
            return False

        def do_GET(self):
            if self.path == "/healthz":
                return self.send_json(200, {"ok": True, "local_model_enabled": local_model is not None, "cloud_requests": False})
            if not self.authorized():
                return
            if self.path == "/v1/models":
                return self.send_json(200, {"object": "list", "data": [
                    {"object": "model", "id": m, "created": 0, "owned_by": "offline-lab"}
                    for m in ([MODEL, ALIAS] if local_model else [MODEL])
                ]})
            return self.send_json(404, {"error": {"message": "Route not available"}})

        def do_POST(self):
            if not self.authorized():
                return
            if self.path != "/v1/chat/completions":
                return self.send_json(404, {"error": {"message": "Route not available"}})
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= MAX_BYTES or self.headers.get("Transfer-Encoding"):
                    raise ValueError
                p = json.loads(self.rfile.read(size))
                if not isinstance(p, dict) or p.get("model") not in ([MODEL, ALIAS] if local_model else [MODEL]):
                    raise ValueError
                if any(p.get(key) for key in ("tools", "functions", "tool_choice", "function_call")):
                    raise ValueError
                if p.get("n", 1) != 1 or type(p.get("stream", False)) is not bool:
                    raise ValueError
                ms = p.get("messages")
                if not isinstance(ms, list) or not 1 <= len(ms) <= 24:
                    raise ValueError
                if any(not isinstance(m, dict) or m.get("role") not in {"system", "user", "assistant"}
                       or not isinstance(m.get("content"), str) for m in ms):
                    raise ValueError
            except (ValueError, TypeError, UnicodeError, OSError):
                return self.send_json(400, {"error": {"message": "Unsupported offline lab request"}})
            model = p["model"]
            reply = REPLY
            if model == ALIAS:
                try:
                    reply = local_model.complete(ms)
                except BusyError:
                    return self.send_json(429, {"error": {"message": "El modelo local está ocupado."}})
                except (OSError, ValueError, TypeError, AttributeError):
                    return self.send_json(503, {"error": {"message": "Modelo local no disponible. Sin fallback de pago."}})
            prefix = {"id": "chatcmpl-" + uuid4().hex, "created": int(time.time()), "model": model}
            if p.get("stream"):
                start = {**prefix, "object": "chat.completion.chunk", "choices": [
                    {"index": 0, "delta": {"role": "assistant", "content": reply}, "finish_reason": None}]}
                end = {**prefix, "object": "chat.completion.chunk", "choices": [
                    {"index": 0, "delta": {}, "finish_reason": "stop"}]}
                sse = "".join("data: " + json.dumps(x) + "\n\n" for x in (start, end)) + "data: [DONE]\n\n"
                return self.send_bytes(200, sse.encode(), "text/event-stream")
            self.send_json(200, {**prefix, "object": "chat.completion", "choices": [
                {"index": 0, "message": {"role": "assistant", "content": reply}, "finish_reason": "stop"}
            ], "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}})

    return Handler


if __name__ == "__main__":
    pairs = {os.environ["LAB_CHAT_TOKEN"]: "chat", os.environ["LAB_FLOW_TOKEN"]: "workflow"}
    address = os.environ.get("LAB_OLLAMA_ADDRESS")
    local_model = FixedOllama(address) if address else None
    with ThreadingHTTPServer(("0.0.0.0", 8765), make_handler(pairs, local_model)) as server:
        server.serve_forever()
