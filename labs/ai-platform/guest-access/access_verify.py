"""Loopback-only identity check for nginx auth_request."""
import json
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import jwt


def load_config(path):
    with open(path, encoding="utf-8") as file:
        data = json.load(file)
    team = data["team"]
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}", team):
        raise ValueError("Invalid Access team")
    rules = data["hosts"]
    if not rules or any(
        not re.fullmatch(r"central-[a-z]+\.msbross\.me", host)
        or not re.fullmatch(r"[a-f0-9]{64}", rule["aud"])
        or not re.fullmatch(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+", rule["email"])
        for host, rule in rules.items()
    ):
        raise ValueError("Invalid host policy")
    if len({r["aud"] for r in rules.values()}) != len(rules):
        raise ValueError("Each tenant needs a distinct audience")
    return f"https://{team}.cloudflareaccess.com", rules


def verify(token, host, issuer, rules, keys):
    rule = rules.get(host)
    if not rule or not token or len(token) > 8192:
        return None
    try:
        key = keys.get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token, key.key, algorithms=["RS256"], issuer=issuer,
            audience=rule["aud"], options={"require": ["iss", "aud", "exp", "sub", "email"]},
        )
        if isinstance(claims["email"], str) and claims["email"].casefold() == rule["email"].casefold():
            return rule["email"]
    except (jwt.PyJWTError, ValueError, TypeError, OSError):
        pass
    return None


def serve(config):
    issuer, rules = load_config(config)
    keys = jwt.PyJWKClient(issuer + "/cdn-cgi/access/certs", timeout=4)

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != "/check":
                self.send_error(404)
                return
            tokens = self.headers.get_all("Cf-Access-Jwt-Assertion", [])
            hosts = self.headers.get_all("X-Central-Route", [])
            email = verify(tokens[0], hosts[0], issuer, rules, keys) if len(tokens) == len(hosts) == 1 else None
            self.send_response(204 if email else 403)
            if email:
                self.send_header("X-Central-Verified-Email", email)
            self.end_headers()

        def log_message(self, fmt, *args):
            pass

    ThreadingHTTPServer(("127.0.0.1", 18091), Handler).serve_forever()


if __name__ == "__main__":
    serve(sys.argv[1])
