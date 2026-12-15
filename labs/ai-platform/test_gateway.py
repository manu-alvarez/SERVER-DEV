import threading
import unittest
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
import secrets

from gateway import make_handler


class GatewayTests(unittest.TestCase):
    def setUp(self):
        self.workflow_token = secrets.token_hex(24)
        self.chat_token = secrets.token_hex(24)
        handler = make_handler({self.workflow_token: "workflow", self.chat_token: "chat"})
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def req(self, method, path, body=None, token=None):
        conn = HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        try:
            headers = {"Authorization": f"Bearer {self.workflow_token if token is None else token}", "Content-Type": "application/json"}
            conn.request(method, path, json.dumps(body) if body is not None else None, headers)
            r = conn.getresponse()
            return r.status, r.read().decode()
        finally:
            conn.close()

    def test_auth_and_allowlist(self):
        self.assertEqual(self.req("GET", "/v1/models", token="wrong")[0], 401)
        self.assertEqual(self.req("GET", "/v1/models")[0], 200)
        self.assertEqual(self.req("GET", "/v1/files")[0], 404)

    def test_unknown_model_and_tool_rejected(self):
        messages = [{"role": "user", "content": "synthetic input"}]
        path = "/v1/chat/completions"
        self.assertEqual(self.req("POST", path, {"model": "paid-model", "messages": messages})[0], 400)
        self.assertEqual(self.req("POST", path, {"model": "lab-local", "messages": messages, "tools": [{"type": "function"}]})[0], 400)

    def test_separate_service_keys_and_stream(self):
        sample = {"model": "lab-local", "messages": [{"role": "user", "content": "secret-synthetic-only"}]}
        s, response = self.req("POST", "/v1/chat/completions", sample)
        self.assertEqual(s, 200)
        self.assertIn("simulada", response)
        self.assertNotIn("secret-synthetic-only", response)
        sample["stream"] = True
        s, response = self.req("POST", "/v1/chat/completions", sample, self.chat_token)
        self.assertEqual(s, 200)
        self.assertIn("[DONE]", response)
