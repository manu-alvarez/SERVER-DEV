"""Fixed, non-cloud Ollama adapter for a private lab."""
from ipaddress import ip_address, ip_network
import json
from threading import BoundedSemaphore
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler, Request

PRIVATE = tuple(map(ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
ALIAS = "vps-qwen"
REAL_MODEL = "qwen3.5:4b"


class BusyError(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class FixedOllama:
    def __init__(self, address):
        ip = ip_address(address)
        if ip.version != 4 or not any(ip in network for network in PRIVATE):
            raise ValueError("Ollama lab address must be a fixed RFC1918 IPv4 address")
        self.url = f"http://{ip}:11434/api/chat"
        self.opener = build_opener(NoRedirect(), ProxyHandler({}))
        self.slot = BoundedSemaphore(1)

    def complete(self, messages):
        if not self.slot.acquire(blocking=False):
            raise BusyError
        try:
            result = self._call({
                "model": REAL_MODEL,
                "messages": [{"role": m["role"], "content": m["content"]} for m in messages],
                "stream": False, "think": False, "keep_alive": "25s",
                "options": {"num_ctx": 1024, "num_predict": 128, "num_thread": 2},
            })
            if result.get("done") is not True or result.get("model") != REAL_MODEL:
                raise ValueError("Unexpected local response")
            reply = result.get("message", {}).get("content")
            if not isinstance(reply, str) or not reply.strip():
                raise ValueError("No text from the local model")
            return reply
        finally:
            self.slot.release()

    def _call(self, payload):
        req = Request(self.url, json.dumps(payload).encode(), {"Content-Type": "application/json"})
        with self.opener.open(req, timeout=70) as response:
            data = response.read(1048577)
        if len(data) > 1048576:
            raise ValueError("Unexpected local response size")
        return json.loads(data)
