import ssl
import unittest

from vendor_tls import destination


def hello(name):
    incoming, outgoing = ssl.MemoryBIO(), ssl.MemoryBIO()
    connection = ssl.create_default_context().wrap_bio(incoming, outgoing, server_hostname=name)
    try:
        connection.do_handshake()
    except ssl.SSLWantReadError:
        return outgoing.read()
    raise AssertionError("no ClientHello")


class VendorTLS(unittest.TestCase):
    def test_allowed(self):
        for name in ("api.openbot.run", "signal.openbot.run"):
            self.assertEqual(destination(hello(name)), name)

    def test_other_domains_and_no_name_fail(self):
        for name in ("localhost", "example.org", "api.openbot.run.example.org", None):
            with self.subTest(name=name), self.assertRaises(ValueError):
                destination(hello(name))

    def test_non_tls_and_incomplete_fail(self):
        for sample in (b"GET /", hello("api.openbot.run")[:-1]):
            with self.assertRaises(ValueError):
                destination(sample)


if __name__ == "__main__":
    unittest.main()
