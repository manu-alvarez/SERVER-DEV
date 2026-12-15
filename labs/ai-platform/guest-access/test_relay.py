from contextlib import contextmanager
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
from threading import Thread
import unittest
from unittest.mock import patch
import relay

@contextmanager
def run(server):
    t = Thread(target=server.serve_forever, kwargs={"poll_interval": .01}, daemon=True)
    t.start()
    try:
        yield server
    finally:
        server.shutdown()
        t.join()

class SyntheticModel(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        obj = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert self.path == relay.PATH_CHAT
        assert obj["model"] == relay.MODEL
        if obj["stream"]:
            b = b'data: {"choices":[{"delta":{"content":"LISTO"}}]}\n\ndata: [DONE]\n\n'
            mime = "text/event-stream"
        else:
            b = b'{"choices":[{"message":{"role":"assistant","content":"LISTO"}}]}'
            mime = "application/json"
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

class RelayTests(unittest.TestCase):
    def request(self, addr, method, path, body=None):
        c = http.client.HTTPConnection(*addr, timeout=3)
        try:
            c.request(method,path, json.dumps(body).encode() if body is not None else None)
            r=c.getresponse()
            return r.status,r.read()
        finally:
            c.close()

    def test_guest_socket_end_to_end_and_limits(self):
        with tempfile.TemporaryDirectory(dir="/tmp") as tmp, ThreadingHTTPServer(("127.0.0.1",0),SyntheticModel) as fake, run(fake), patch.object(relay,"OLLAMA",fake.server_address):
            path=str(Path(tmp)/"tenant.sock")
            with relay.host(path) as h, run(h), relay.guest(path,"127.0.0.1",0) as g, run(g):
                self.assertEqual(Path(path).stat().st_mode & 0o777, 0o600)
                a=g.server_address
                self.assertEqual(self.request(a,"GET",relay.PATH_MODELS)[0],200)
                self.assertEqual(self.request(a,"GET","/secrets")[0],404)
                body={"model":relay.MODEL,"messages":[{"role":"user","content":"Hola"}]}
                self.assertEqual(self.request(a,"POST",relay.PATH_CHAT,body)[0],200)
                mobile = dict(body, stream=True, messages=[{"role":"user","content":[{"type":"text","text":"Hola"}]}])
                self.assertIn(b"[DONE]",self.request(a,"POST",relay.PATH_CHAT,mobile)[1])
                self.assertIn(b"[DONE]",self.request(a,"POST",relay.PATH_CHAT,dict(body,stream=True))[1])
                ui = dict(mobile, temperature=-1, max_tokens="auto", tool_choice="none", tools=[{"type":"function"}])
                ui["messages"].append({"role":"assistant","content":None})
                safe = relay.checked_input(json.dumps(ui))
                self.assertNotIn("tools", safe)
                self.assertNotIn("tool_choice", safe)
                self.assertIn(b"[DONE]",self.request(a,"POST",relay.PATH_CHAT,ui)[1])
                for bad in (dict(body,model="paid"),dict(body,messages=[{"role":"user","content":[{"type":"image"}]}]),dict(body,messages=[{"role":"tool","content":"unsafe"}])):
                    self.assertEqual(self.request(a,"POST",relay.PATH_CHAT,bad)[0],400)
                self.assertEqual(self.request(a,"POST",relay.PATH_CHAT,dict(body,messages=["x"*34000]))[0],413)
                self.assertTrue(h.slots.acquire(False))
                try:
                    self.assertEqual(self.request(a,"POST",relay.PATH_CHAT,body)[0],429)
                finally:
                    h.slots.release()
            self.assertFalse(Path(path).exists())

if __name__=="__main__":
    unittest.main()
