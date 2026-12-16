import http.client
from http.server import ThreadingHTTPServer
import threading
import unittest
from unittest.mock import patch

import mobile_enroll as m


class MobileEnrollment(unittest.TestCase):
    def setUp(self):
        for state in m.STATES.values():
            state.update(starts=[], challenge="", until=0.0, attempts=0)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), m.Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.shutdown)
        self.addCleanup(self.server.server_close)
        self.host = next(iter(m.HOSTS))
        self.email = "synthetic@example.invalid"

    def request(self, method="GET", token="fake-assertion", origin=None, body=None, host=None):
        host = host or self.host
        c = http.client.HTTPConnection(*self.server.server_address, timeout=3)
        self.addCleanup(c.close)
        h = {"Host": host}
        if token:
            h["Cf-Access-Jwt-Assertion"] = token
        if origin:
            h["Origin"] = origin
        if body:
            h["Content-Type"] = "application/x-www-form-urlencoded"
        c.request(method, m.PAGE, body=body, headers=h)
        reply = c.getresponse()
        return reply.status, reply.read().decode()

    def test_denies_unauthenticated_and_wrong_origin(self):
        with patch.object(m, "control") as ctl:
            self.assertEqual(self.request(token=None)[0], 403)
            self.assertEqual(self.request("POST", origin="https://example.invalid", body="action=start")[0], 403)
            ctl.assert_not_called()

    def test_denies_invalid_verified_identity(self):
        with patch.object(m, "lookup_identity", return_value=None), patch.object(m, "control") as ctl:
            self.assertEqual(self.request()[0], 403)
            ctl.assert_not_called()

    def test_practical_flow_is_fixed_to_one_tenant(self):
        replies = [(200, {"account":"signed_out"}), (200, {"account":"signed_out"}), (200, {"challenge":"fake-challenge"}),
                   (200, {}), (200, {"account":"signed_in","email":self.email,"server":"online"})]
        with patch.object(m,"lookup_identity",return_value=self.email), patch.object(m,"control",side_effect=replies) as ctl:
            self.assertIn("Enviar código", self.request()[1])
            kw = dict(origin="https://" + self.host)
            self.assertIn("Introduce el código", self.request("POST", body="action=start", **kw)[1])
            self.assertIn("OpenBot vinculado", self.request("POST", body="action=verify&code=123456", **kw)[1])
            self.assertEqual(ctl.call_args_list[2].args[3]["email"], self.email)
            self.assertTrue(all(c.args[0] == m.HOSTS[self.host] for c in ctl.call_args_list))

    def test_does_not_replace_different_owner(self):
        with patch.object(m,"lookup_identity",return_value=self.email), patch.object(m,"control",return_value=(200,{"account":"signed_in","email":"other@example.invalid"})) as ctl:
            status, body = self.request()
            self.assertEqual(status, 409)
            self.assertNotIn("other@example.invalid", body)
            ctl.assert_called_once()
