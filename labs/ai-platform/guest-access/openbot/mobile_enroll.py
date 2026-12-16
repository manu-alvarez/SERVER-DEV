"""Private, per-tenant bridge for the OpenBot v0.89 local email verification."""
import html
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import re
import subprocess
import threading
import time
from urllib.parse import parse_qs, urlencode

from redeem_guest_claim import NAMES

PAGE = "/vincular-openbot"
SOCKET = "/run/openbot/control.sock"
CONTROL = {("GET", "/v1/status"), ("POST", "/v1/login/start"), ("POST", "/v1/login/verify")}
HOSTS = {f"central-{slug}.msbross.me": slug for slug in NAMES}
STATES = {slug: {"lock": threading.Lock(), "starts": [], "challenge": "", "until": 0.0, "attempts": 0} for slug in NAMES}
CAPACITY = threading.BoundedSemaphore(10)


def lookup_identity(host, jwt):
    con = http.client.HTTPConnection("127.0.0.1", 18091, timeout=6)
    try:
        con.request("GET", "/check", headers={"X-Central-Route": host, "Cf-Access-Jwt-Assertion": jwt})
        res = con.getresponse()
        email = res.getheader("X-Central-Verified-Email", "")
        if res.status == 204 and re.fullmatch(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+", email):
            return email
    except (OSError, http.client.HTTPException):
        pass
    finally:
        con.close()
    return None


def control(slug, method, path, values=None):
    if slug not in NAMES or (method, path) not in CONTROL:
        raise ValueError("invalid control target")
    cmd = ["docker", "exec", "-i", f"ai-suite-openbot-{slug}", "curl", "--silent",
           "--max-time", "22", "--unix-socket", SOCKET, "-X", method]
    if values:
        cmd += ["--header", "content-type: application/x-www-form-urlencoded", "--data-binary", "@-"]
    cmd += ["--write-out", "\nhttp_status=%{http_code}", "http://openbot" + path]
    r = subprocess.run(cmd, input=urlencode(values or {}).encode(), capture_output=True, timeout=26)
    if r.returncode or len(r.stdout) > 16000:
        return 503, {}
    parts = dict(line.split("=", 1) for line in r.stdout.decode("utf-8", "replace").splitlines() if "=" in line)
    return int(parts.pop("http_status", "503")), parts


def page(title, detail, step=""):
    action = (
        '<form method="post"><button name="action" value="start">Enviar código de OpenBot</button></form>'
        if step == "start" else
        '<form method="post"><label for="code">Código del correo de OpenBot</label>'
        '<input id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" '
        'maxlength="12" pattern="[0-9]{4,12}" required><button name="action" value="verify">Vincular mi cuenta</button></form>'
        if step == "verify" else
        '<p><a href="https://openbot.run/app" rel="noreferrer">Abrir OpenBot oficial</a></p>'
        if step == "done" else ""
    )
    return ("""<!doctype html><html lang="es"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>OpenBot · Central IA</title>
<style>body{margin:0;background:#101322;color:#f7f7ff;font:17px system-ui}main{max-width:33rem;margin:auto;padding:2rem 1rem}
section{padding:1.45rem;border:1px solid #495178;border-radius:20px;background:#1a2037}h1{font-size:1.55rem}
p{line-height:1.5}button,input{box-sizing:border-box;font:inherit;width:100%;margin-top:.7rem;padding:.75rem;
border-radius:.7rem;border:1px solid #aeb8f0}button{background:#aeb8f0;color:#13162a;font-weight:700}a{color:#c6cfff}
:focus-visible{outline:3px solid #fff;outline-offset:3px}</style>
<main><p>Central IA · Tu espacio privado</p><section><h1>""" + html.escape(title) + "</h1><p>" + html.escape(detail)
            + "</p>" + action + '</section><p><a href="/">Volver a Central IA</a></p></main>').encode()


def initial(slug, email):
    _, status = control(slug, "GET", "/v1/status")
    if status.get("account") == "signed_in":
        if status.get("email", "").casefold() != email.casefold():
            return 409, "Cuenta distinta", "Esta instancia no se puede vincular desde este acceso. Contacta con el administrador.", ""
        if status.get("server") == "online":
            return 200, "OpenBot vinculado", "Entra en la web oficial de OpenBot con el mismo correo y elige tu servidor.", "done"
        return 200, "Cuenta vinculada", "El servidor todavía no aparece en línea. No solicites otro código.", "done"
    state = STATES[slug]
    if state["challenge"] and state["until"] > time.monotonic():
        return 200, "Introduce el código", "Usa solo el código que OpenBot ha enviado para esta vinculación.", "verify"
    if status.get("account") not in {"signed_out", "code_sent"}:
        return 503, "OpenBot no está disponible", "No se ha enviado ningún código. Vuelve a intentarlo más tarde.", ""
    return 200, "Vincular mi cuenta de OpenBot", (
        "Al continuar, OpenBot enviará un código al mismo correo con el que entraste aquí. "
        "Solo debes introducirlo en esta página si tú acabas de solicitarlo. No lo compartas por chat."
    ), "start"


def submit(slug, email, fields):
    state = STATES[slug]
    now = time.monotonic()
    action = fields.get("action")
    if action == ["start"] and set(fields) == {"action"}:
        if state["challenge"] and state["until"] > now:
            return 200, "Código ya solicitado", "Usa el último código que te ha enviado OpenBot.", "verify"
        state["starts"] = [t for t in state["starts"] if t > now - 900]
        if len(state["starts"]) >= 3 or (state["starts"] and state["starts"][-1] > now - 75):
            return 429, "Espera antes de reenviar", "No se ha enviado otro código.", ""
        _, status = control(slug, "GET", "/v1/status")
        if status.get("account") not in {"signed_out", "code_sent"}:
            return initial(slug, email)
        state["starts"].append(now)
        code, result = control(slug, "POST", "/v1/login/start", {"email": email, "name": NAMES[slug]})
        challenge = result.get("challenge", "")
        if code != 200 or not re.fullmatch(r"[A-Za-z0-9._~-]{6,512}", challenge):
            return 503, "OpenBot no confirmó el envío", "No introduzcas ningún código. Vuelve a esta página más tarde.", ""
        state.update(challenge=challenge, until=now + 480, attempts=0)
        return 200, "Introduce el código", "Revisa el nuevo correo de OpenBot y escribe aquí su código de vinculación.", "verify"
    if action == ["verify"] and set(fields) == {"action", "code"}:
        raw = fields["code"]
        if not state["challenge"] or now >= state["until"] or state["attempts"] >= 3:
            return 410, "El código ya no está disponible", "Vuelve a abrir la página para ver si puedes solicitar uno nuevo.", ""
        if len(raw) != 1 or not re.fullmatch(r"[0-9]{4,12}", raw[0]):
            return 400, "Revisa el código", "Escribe únicamente los números del último correo de OpenBot.", "verify"
        state["attempts"] += 1
        code, _ = control(slug, "POST", "/v1/login/verify", {
            "challenge": state["challenge"], "code": raw[0], "name": NAMES[slug]
        })
        if code == 200:
            state.update(challenge="", until=0.0)
            return initial(slug, email)
        if state["attempts"] < 3 and code in {400, 401, 403, 422}:
            return 400, "OpenBot no aceptó el código", "Revisa el último correo y prueba de nuevo.", "verify"
        state.update(challenge="", until=0.0)
        return 409, "No se confirmó la vinculación", "Vuelve a abrir la página para comprobar tu cuenta antes de pedir otro código.", ""
    return 400, "Solicitud no válida", "Vuelve a la página de vinculación.", ""


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def send_page(self, status, title, detail, step=""):
        body = page(title, detail, step)
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store, private")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def serve_page(self, post):
        if self.path != PAGE:
            return self.send_page(404, "Página no encontrada", "")
        hosts = self.headers.get_all("Host", [])
        tokens = self.headers.get_all("Cf-Access-Jwt-Assertion", [])
        if len(hosts) != 1 or hosts[0] not in HOSTS or len(tokens) != 1 or len(tokens[0]) > 8192:
            return self.send_page(403, "Acceso privado", "Abre esta página desde tu propio espacio de Central IA.")
        host = hosts[0]
        if post and self.headers.get_all("Origin", []) != ["https://" + host]:
            return self.send_page(403, "Acceso privado", "Abre esta página desde tu propio espacio de Central IA.")
        if not CAPACITY.acquire(blocking=False):
            return self.send_page(503, "Ocupado", "Vuelve a intentarlo en unos segundos.")
        try:
            email = lookup_identity(host, tokens[0])
            if not email:
                return self.send_page(403, "Acceso privado", "Abre esta página desde tu propio espacio de Central IA.")
            slug = HOSTS[host]
            fields = {}
            if post:
                counts = self.headers.get_all("Content-Length", [])
                if (self.headers.get("Transfer-Encoding") or len(counts) != 1
                    or not counts[0].isdecimal() or not 1 <= int(counts[0]) <= 512
                    or self.headers.get("Content-Type") != "application/x-www-form-urlencoded"):
                    return self.send_page(400, "Solicitud no válida", "")
                self.connection.settimeout(4)
                fields = parse_qs(self.rfile.read(int(counts[0])).decode("ascii"),
                                  strict_parsing=True, max_num_fields=2)
            lock = STATES[slug]["lock"]
            if not lock.acquire(blocking=False):
                return self.send_page(409, "Hay una solicitud en curso", "Vuelve a abrir la página en unos segundos.")
            try:
                result = submit(slug, email, fields) if post else initial(slug, email)
            finally:
                lock.release()
            return self.send_page(*result)
        except (OSError, ValueError, subprocess.SubprocessError):
            return self.send_page(503, "No se confirmó la operación", "No la repitas hasta comprobar el estado de la cuenta.")
        finally:
            CAPACITY.release()

    def do_GET(self):
        self.serve_page(False)

    def do_POST(self):
        self.serve_page(True)


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 18094), Handler).serve_forever()
