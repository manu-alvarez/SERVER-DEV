import time
import unittest
from types import SimpleNamespace
from unittest.mock import Mock

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa

from access_verify import verify


class AccessTests(unittest.TestCase):
    def test_signature_identity_audience_and_expiry(self):
        private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        keys = Mock()
        keys.get_signing_key_from_jwt.return_value = SimpleNamespace(key=private.public_key())
        issuer = "https://sample.cloudflareaccess.com"
        rules = {"one": {"email": "one@example.com", "aud": "one"}, "two": {"email": "two@example.com", "aud": "two"}}
        good = {"iss": issuer, "aud": ["one"], "sub": "u", "email": "one@example.com", "exp": int(time.time()) + 60}

        def signed(edit=None, key=private):
            return jwt.encode({**good, **(edit or {})}, key, algorithm="RS256")

        self.assertEqual(verify(signed(), "one", issuer, rules, keys), "one@example.com")
        other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        for token, host in [(signed(), "two"), (signed(), "unknown"), (signed({"email": "x@example.com"}), "one"),
                            (signed({"iss": "https://else.example.com"}), "one"), (signed({"exp": 0}), "one"),
                            (signed(key=other), "one"), ("", "one")]:
            with self.subTest(host=host, valid_token=bool(token)):
                self.assertIsNone(verify(token, host, issuer, rules, keys))
