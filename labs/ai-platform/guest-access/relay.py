"""One tenant per protected Unix socket. Local Ollama, text requests only."""
from contextlib import contextmanager
import argparse
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import socket
import socketserver
from threading import BoundedSemaphore

MODEL = "qwen3.5:4b"
OLLAMA = ("127.0.0.1", 11434)
MAX_INPUT = 32768
MAX_OUTPUT = 2 * 1024 * 1024
MODELS = {"object": "list", "data": [{"id": MODEL, "object": "model", "created": 0, "owned_by": "local"}]}
PATH_CHAT = "/v1/chat/completions"
PATH_MODELS = "/v1/models"


def checked_input(raw):
    obj = json.loads(raw)
    if type(obj) is not dict or set(obj) - {"model", "messages", "stream", "max_tokens", "temperature"}:
        raise ValueError("Unsupported request fields")
    if obj.get("model") != MODEL or type(obj.get("stream", False)) is not bool:
        raise ValueError("Unsupported model or stream setting")
    messages = obj.get("messages")
    if not isinstance(messages, list) or not 1 <= len(messages) <= 24:
        raise ValueError("Invalid message count")
    for msg in messages:
        if type(msg) is not dict or set(msg) != {"role", "content"} or msg["role"] not in ("system", "user", "assistant"):
            raise ValueError("Only ordinary text messages are supported")
        if type(msg["content"]) is not str or len(msg["content"]) > 12000:
            raise ValueError("Invalid message content")
    if messages[-1]["role"] != "user":
        raise ValueError("The final message must be from the user")
    tokens = obj.get("max_tokens", 320)
    temp = obj.get("temperature", 0.4)
    if type(tokens) is not int or not 1 <= tokens <= 512 or type(temp) not in (int, float) or not 0 <= temp <= 1:
        raise ValueError("Invalid completion limits")
    obj.update(max_tokens=tokens, temperature=temp, stream=obj.get("stream", False))
    return obj


class UnixConnection(http.client.HTTPConnection):
    def __init__(self, path):
        super().__init__("localhost", timeout=100)
        self.path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.path)


class UnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True
    block_on_close = False
    request_queue_size = 8


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(12)
        super().setup()

    def log_message(self, *_):
        pass

    def send_json(self, status, value):
        out = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(out)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(out)

    def fail(self, status, text):
        self.send_json(status, {"error": {"message": text}})

    def do_GET(self):
        if self.path != PATH_MODELS:
            return self.fail(404, "Unsupported path")
        if not getattr(self.server, "guest", False):
            return self.send_json(200, MODELS)
        conn = self.server.connection()
        try:
            conn.request("GET", PATH_MODELS)
            res = conn.getresponse()
            raw = res.read(MAX_INPUT + 1)
            if res.status != 200 or len(raw) > MAX_INPUT or json.loads(raw) != MODELS:
                raise ValueError("Invalid tenant model response")
        except (ValueError, OSError, http.client.HTTPException):
            return self.fail(503, "Tenant model route unavailable")
        finally:
            conn.close()
        return self.send_json(200, MODELS)

    def do_POST(self):
        if self.path != PATH_CHAT:
            return self.fail(404, "Unsupported path")
        try:
            if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) != 1:
                return self.fail(400, "Invalid request framing")
            size = int(self.headers["Content-Length"])
            if not 1 <= size <= MAX_INPUT:
                return self.fail(413, "Request too large")
            data = self.rfile.read(size)
            if len(data) != size:
                raise ValueError("Incomplete request")
            body = checked_input(data)
        except (ValueError, TypeError, UnicodeError, OSError):
            return self.fail(400, "Only bounded text requests are supported")
        if not self.server.slots.acquire(False):
            return self.fail(429, "Tenant is busy")
        started = False
        conn = None
        try:
            conn = self.server.connection()
            conn.request("POST", PATH_CHAT, json.dumps(body).encode(), {"Content-Type": "application/json"})
            response = conn.getresponse()
            if response.status == 429:
                return self.fail(429, "Tenant or local model is busy")
            if response.status != 200:
                return self.fail(503, "Local model unavailable")
            mime = response.getheader("Content-Type", "").partition(";")[0].lower()
            if not body["stream"]:
                payload = response.read(MAX_OUTPUT + 1)
                if mime != "application/json" or len(payload) > MAX_OUTPUT:
                    return self.fail(502, "Unexpected local model response")
                value = json.loads(payload)
                started = True
                self.send_json(200, value)
                return
            if mime != "text/event-stream":
                return self.fail(502, "Local model did not return an event stream")
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()
            started = True
            used = 0
            while used < MAX_OUTPUT:
                line = response.readline(min(65537, MAX_OUTPUT - used + 1))
                if not line or len(line) > 65536 or used + len(line) > MAX_OUTPUT:
                    break
                used += len(line)
                self.wfile.write(line)
                self.wfile.flush()
        except (ValueError, TypeError, OSError, http.client.HTTPException):
            if not started:
                self.fail(503, "Local model unavailable")
        finally:
            if conn is not None:
                conn.close()
            self.server.slots.release()


@contextmanager
def host(path, gid=None):
    """Parent must be precreated and writable only by trusted host operator."""
    target = Path(path)
    if not target.is_absolute() or target.exists() or target.is_symlink():
        raise ValueError("Socket must be new and use an absolute path")
    mask = os.umask(0o177)
    try:
        server = UnixServer(str(target), Handler)
    finally:
        os.umask(mask)
    try:
        if gid is not None:
            os.chown(target, -1, gid)
            target.chmod(0o660)
        server.connection = lambda: http.client.HTTPConnection(*OLLAMA, timeout=90)
        server.slots = BoundedSemaphore(1)
        yield server
    finally:
        server.server_close()
        target.unlink(missing_ok=True)


@contextmanager
def guest(path, listen, port):
    if not Path(path).is_socket():
        raise ValueError("Expected the mounted tenant socket")
    with ThreadingHTTPServer((listen, port), Handler) as server:
        server.guest = True
        server.connection = lambda: UnixConnection(path)
        server.slots = BoundedSemaphore(1)
        yield server


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("role", choices=["host", "guest"])
    parser.add_argument("--socket", required=True)
    parser.add_argument("--gid", type=int)
    parser.add_argument("--listen", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8791)
    args = parser.parse_args()
    context = host(args.socket, args.gid) if args.role == "host" else guest(args.socket, args.listen, args.port)
    with context as server:
        server.serve_forever()


if __name__ == "__main__":
    main()
