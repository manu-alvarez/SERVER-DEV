"""One private OpenAI-style route to an explicitly free Hermes model."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hmac
import json
import os
import re
from threading import BoundedSemaphore
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, ProxyHandler, Request

from qwen import NoRedirect
from calculator import NAME, SCHEMA, valid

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
        stage = "envelope"
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if not 0 < n <= 1048576 or self.headers.get("Transfer-Encoding"):
                raise ValueError
            v = json.loads(self.rfile.read(n))
            if v.get("model") != MODEL or type(v.get("stream", False)) is not bool or v.get("functions"):
                raise ValueError
            stage = "tool-list"
            tools = v.get("tools") or []
            if tools and (len(tools) != 1 or tools[0]["function"]["name"] != NAME
                          or tools[0]["type"] != "function"):
                raise ValueError
            stage = "messages"
            raw_messages = v["messages"]
            if not 1 <= len(raw_messages) <= 64:
                raise ValueError
            messages = []
            pending = set()
            had_result = False
            for m in raw_messages:
                role, content = m["role"], m.get("content")
                stage = "message-" + str(role)[:12]
                if role not in {"system", "user", "assistant", "tool"} or not (
                        isinstance(content, str) or (role=="assistant" and content is None)):
                    raise ValueError
                item = {"role": role, "content": content}
                if m.get("tool_calls"):
                    calls = m["tool_calls"]
                    if not tools or role != "assistant" or len(calls)!=1 or pending:
                        raise ValueError
                    call = calls[0]
                    cid = call["id"]
                    if (not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}",cid) or
                        call["function"]["name"]!=NAME or not valid(json.loads(call["function"]["arguments"]))):
                        raise ValueError
                    item["tool_calls"] = [{"id":cid,"type":"function","function":
                                           {"name":NAME,"arguments":call["function"]["arguments"]}}]
                    pending.add(cid)
                if role=="tool":
                    tid=m["tool_call_id"]
                    if tid not in pending or len(content)>512:
                        raise ValueError
                    item["tool_call_id"]=tid
                    pending.remove(tid)
                    had_result=True
                messages.append(item)
            if pending:
                raise ValueError
        except (KeyError, TypeError, ValueError, AttributeError, OSError):
            print("Hermes provider rejected shape:", stage, flush=True)
            return self.error(400, "Only approved Hermes requests are permitted")
        if not SLOT.acquire(False):
            return self.error(429, "Private Hermes bridge busy")
        try:
            payload = {"model": MODEL, "messages": messages, "max_tokens": 1024,
                       "provider": {"allow_fallbacks": False,
                                    "max_price": {"prompt": 0, "completion": 0, "request": 0}}}
            if tools and not had_result:
                payload["tools"] = [{"type":"function","function":SCHEMA}]
                payload["provider"]["require_parameters"] = True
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
            outputs = result["choices"][0]["message"].get("tool_calls") or []
            if outputs and (not tools or had_result or len(outputs)!=1 or
                            outputs[0]["function"]["name"]!=NAME or
                            not valid(json.loads(outputs[0]["function"]["arguments"])) or
                            not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}",outputs[0]["id"])):
                return self.error(502,"Unexpected tool call")
            if v.get("stream"):
                choice = result["choices"][0]
                msg = choice["message"]
                base = {k: result[k] for k in ("id", "model", "created")}
                parts = [{"delta": {"role": "assistant", "content": msg.get("content") or ""},
                          "finish_reason": None},
                         {"delta": {}, "finish_reason": choice.get("finish_reason") or "stop"}]
                if outputs:
                    parts[0]["delta"]["tool_calls"]=[{"index":0,**outputs[0]}]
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
