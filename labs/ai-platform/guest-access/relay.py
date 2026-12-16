"""One tenant per protected Unix socket. Local Ollama, text requests only."""
from contextlib import contextmanager
import argparse
import http.client
from ipaddress import ip_address
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import socket
import socketserver
from threading import BoundedSemaphore

MODEL = "qwen3.5:4b"
CLOUD = "suite-cloud-text"
OLLAMA = ("127.0.0.1", 11434)
MAX_INPUT = 32768
MAX_OUTPUT = 2 * 1024 * 1024
MODELS = {"object": "list", "data": [{"id": MODEL, "object": "model", "created": 0, "owned_by": "local"}]}
CLOUD_MODEL = {"id": CLOUD, "object": "model", "created": 0, "owned_by": "private-suite"}


def model_catalog(cloud):
    return {"object": "list", "data": [CLOUD_MODEL, *MODELS["data"]]} if cloud else MODELS


PATH_CHAT = "/v1/chat/completions"
PATH_MODELS = "/v1/models"


class ClientTextError(ValueError):
    pass


def checked_input(raw, cloud=False):
    obj = json.loads(raw)
    if type(obj) is not dict:
        raise ClientTextError("La petición no contiene un mensaje de texto.")
    if obj.get("model") not in ({MODEL, CLOUD} if cloud else {MODEL}):
        raise ClientTextError("Selecciona de nuevo un modelo disponible.")
    messages = obj.get("messages")
    if not isinstance(messages, list) or not 1 <= len(messages) <= 24:
        raise ClientTextError("Usa un chat con hasta 24 mensajes o abre uno nuevo.")
    safe_messages = []
    for msg in messages:
        if type(msg) is not dict or msg.get("role") not in ("system", "developer", "user", "assistant") or any(msg.get(k) for k in ("tool_calls", "function_call", "images", "attachments")):
            raise ClientTextError("Esta ruta solo admite texto, sin resultados de herramientas ni adjuntos.")
        role = msg["role"]
        content = msg.get("content")
        if role == "assistant" and (content is None or content == "" or content == []):
            continue
        if isinstance(content, list):
            if not content or len(content) > 24 or any(
                not isinstance(part, dict) or part.get("type") not in {"text", "input_text"}
                or not isinstance(part.get("text"), str)
                for part in content
            ):
                raise ClientTextError("Quita los adjuntos o bloques no textuales.")
            content = "\n".join(part["text"] for part in content)
        if not isinstance(content, str) or len(content.encode()) > 12000:
            raise ClientTextError("Acorta el mensaje de texto y vuelve a enviarlo.")
        safe_messages.append({"role": "system" if role == "developer" else role, "content": content})
    if not any(m["role"] == "user" and m["content"].strip() for m in safe_messages):
        raise ClientTextError("Escribe un mensaje antes de enviar.")
    tokens = obj.get("max_tokens") or obj.get("max_completion_tokens")
    tokens = min(tokens, 512) if type(tokens) is int and tokens > 0 else 320
    temp = obj.get("temperature")
    temp = temp if type(temp) in (int, float) and 0 <= temp <= 2 else 0.4
    # Forward only these fields. Client tools/function declarations, voice and
    # metadata never reach any provider and cannot enable a tool by this route.
    return {"model":obj["model"], "messages":safe_messages, "max_tokens":tokens,
            "temperature":temp, "stream":obj.get("stream") is True}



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
            return self.send_json(200, model_catalog(getattr(self.server, "cloud", False)))
        conn = self.server.connection()
        try:
            conn.request("GET", PATH_MODELS)
            res = conn.getresponse()
            raw = res.read(MAX_INPUT + 1)
            if res.status != 200 or len(raw) > MAX_INPUT or json.loads(raw) != model_catalog(getattr(self.server, "cloud", False)):
                raise ValueError("Invalid tenant model response")
        except (ValueError, OSError, http.client.HTTPException):
            return self.fail(503, "Tenant model route unavailable")
        finally:
            conn.close()
        return self.send_json(200, model_catalog(getattr(self.server, "cloud", False)))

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
            body = checked_input(data, getattr(self.server, "cloud", False))
        except ClientTextError as ex:
            return self.fail(400, str(ex))
        except (ValueError, TypeError, UnicodeError, OSError):
            return self.fail(400, "No se pudo leer la petición de texto.")
        if not self.server.slots.acquire(False):
            return self.fail(429, "Tenant is busy")
        started = False
        conn = None
        try:
            headers = {"Content-Type": "application/json"}
            cloud_upstream = getattr(self.server, "cloud_upstream", None)
            if body["model"] == CLOUD and cloud_upstream:
                address, token = cloud_upstream
                conn = http.client.HTTPConnection(address, 8785, timeout=90)
                headers["Authorization"] = "Bearer " + token
            else:
                conn = self.server.connection()
                if not getattr(self.server, "guest", False) and body["model"] == MODEL:
                    body["reasoning_effort"] = "none"
            conn.request("POST", PATH_CHAT, json.dumps(body).encode(), headers)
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
def host(path, gid=None, cloud_upstream=None):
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
        server.cloud = bool(cloud_upstream)
        server.cloud_upstream = cloud_upstream
        server.slots = BoundedSemaphore(1)
        yield server
    finally:
        server.server_close()
        target.unlink(missing_ok=True)


@contextmanager
def guest(path, listen, port, cloud=False):
    if not Path(path).is_socket():
        raise ValueError("Expected the mounted tenant socket")
    with ThreadingHTTPServer((listen, port), Handler) as server:
        server.guest = True
        server.cloud = cloud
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
    parser.add_argument("--cloud", action="store_true")
    args = parser.parse_args()
    cloud = None
    if args.cloud and args.role == "host":
        addr = ip_address(os.environ["CLOUD_ROUTER_ADDRESS"])
        token = os.environ["ROUTER_CLIENT_TOKEN"]
        if addr.version != 4 or not addr.is_private or len(token) < 24 or not token.isascii():
            raise ValueError("An authenticated private cloud endpoint is required")
        cloud = str(addr), token
    context = host(args.socket, args.gid, cloud) if args.role == "host" else guest(args.socket, args.listen, args.port, args.cloud)
    with context as server:
        server.serve_forever()


if __name__ == "__main__":
    main()
