"""OpenHands read-only synthetic tool capability; no generic proxying."""
import json
import os
import re
from urllib.request import build_opener, ProxyHandler, Request

from provider_bridge import Handler as BaseHandler, API, MODEL, SLOT, ThreadingHTTPServer
from qwen import NoRedirect
from urllib.error import HTTPError

TOOL_SCHEMAS = {
    "read_fixture": {"type": "object", "properties": {}, "additionalProperties": False},
    "finish": {"type": "object", "properties": {"message": {"type": "string"}},
               "required": ["message"], "additionalProperties": False},
}
DESCRIPTIONS = {
    "read_fixture": "Read the synthetic fixture value. Call this first without arguments.",
    "finish": "Finish the task with the value returned by read_fixture.",
}


def checked_call(call):
    f = call["function"]
    name = f["name"]
    data = json.loads(f["arguments"])
    if (name == "read_fixture" and data != {}) or (
        name == "finish" and (set(data) != {"message"} or
        not isinstance(data["message"], str) or len(data["message"]) > 256)):
        raise ValueError
    if name not in TOOL_SCHEMAS or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}",call["id"]):
        raise ValueError
    return {"id": call["id"], "type": "function",
            "function": {"name": name, "arguments": json.dumps(data)}}


class Handler(BaseHandler):
    def do_POST(self):
        if not self.auth():
            return
        if self.path != "/v1/chat/completions":
            return self.error(404, "Unsupported path")
        stage="envelope"
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if not 0 < n <= 65536 or self.headers.get("Transfer-Encoding"):
                raise ValueError
            v = json.loads(self.rfile.read(n))
            if v.get("model") != MODEL or v.get("stream") or v.get("functions") or v.get("n", 1) != 1:
                raise ValueError
            stage="tool-schema"
            names=[t["function"]["name"] for t in v["tools"] if t["type"]=="function"]
            if len(names) != 2 or set(names) != TOOL_SCHEMAS.keys() or len(v["tools"]) != 2:
                raise ValueError
            messages=[]
            stage="messages"
            pending=set()
            for m in v["messages"]:
                role=m["role"]
                text=m.get("content")
                if role not in {"system","user","assistant","tool"} or not (
                        isinstance(text,str) or (role=="assistant" and text is None)):
                    raise ValueError
                if isinstance(text,str) and len(text)>24000:
                    raise ValueError
                item={"role":role,"content":text}
                stage="message-"+role
                if role=="assistant" and m.get("tool_calls"):
                    calls=[checked_call(c) for c in m["tool_calls"]]
                    if len(calls)!=1 or pending:
                        raise ValueError
                    item["tool_calls"]=calls
                    pending.add(calls[0]["id"])
                if role=="tool":
                    tid=m["tool_call_id"]
                    nonce=re.findall(r"(?<![0-9a-f])[0-9a-f]{16}(?![0-9a-f])",text)
                    if len(pending)!=1 or len(text)>2048 or len(nonce)!=1:
                        raise ValueError
                    if tid not in pending and m.get("name")!="read_fixture":
                        raise ValueError
                    item["tool_call_id"]=pending.pop()
                    item["content"]=nonce[0]
                messages.append(item)
            if not 1<=len(messages)<=12 or pending:
                raise ValueError
        except (KeyError, TypeError, ValueError, AttributeError, OSError):
            print("Rejected OpenHands shape:",stage,flush=True)
            return self.error(400,"Only read_fixture and finish are permitted")
        if not SLOT.acquire(False):
            return self.error(429,"Busy")
        try:
            tool="finish" if messages[-1]["role"]=="tool" else "read_fixture"
            payload={"model":MODEL,"messages":messages,"max_tokens":512,
                     "tools":[{"type":"function","function":{"name":n,"description":DESCRIPTIONS[n],
                     "parameters":s}} for n,s in TOOL_SCHEMAS.items()],
                     "provider":{"allow_fallbacks":False,"require_parameters":True,
                                 "max_price":{"prompt":0,"completion":0,"request":0}}}
            req=Request(API,json.dumps(payload).encode(),
                        {"Authorization":"Bearer "+os.environ["OPENROUTER_SUITE_KEY"],
                         "Content-Type":"application/json"})
            with build_opener(NoRedirect(),ProxyHandler({})).open(req,timeout=24) as r:
                body=r.read(524289)
            if len(body)>524288:
                raise ValueError
            out=json.loads(body)
            if out["model"]!=MODEL or out["usage"]["cost"]!=0:
                raise ValueError
            msg=out["choices"][0]["message"]
            calls=[checked_call(c) for c in msg["tool_calls"]]
            if len(calls)!=1 or calls[0]["function"]["name"]!=tool:
                raise ValueError
            msg["tool_calls"]=calls
            self.send_json(200,out)
        except HTTPError as exc:
            status=exc.code
            print("OpenRouter HTTP",status,flush=True)
            exc.close()
            self.error(429 if status in (402,429) else 502,"Free tool route unavailable")
        except (ValueError,TypeError,KeyError,IndexError,OSError):
            self.error(502,"Unverified free tool response")
        finally:
            SLOT.release()


if __name__=="__main__":
    with ThreadingHTTPServer(("0.0.0.0",8789),Handler) as server:
        server.serve_forever()
