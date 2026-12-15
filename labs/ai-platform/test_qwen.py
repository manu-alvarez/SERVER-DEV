import unittest
from unittest.mock import patch

from qwen import FixedOllama


class LocalModelTests(unittest.TestCase):
    def test_only_local_numeric_endpoints(self):
        for invalid in ("localhost", "10.1.1.2:443", "https://10.1.1.2", "8.8.8.8", "100.64.0.1"):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                FixedOllama(invalid)
        self.assertEqual(FixedOllama("172.21.0.1").url, "http://172.21.0.1:11434/api/chat")

    def test_cannot_override_model_and_limits(self):
        a = FixedOllama("172.21.0.1")
        with patch.object(a, "_call", return_value={"done":True,"model":"qwen3.5:4b","message":{"content":"LISTO"}}) as call:
            self.assertEqual(a.complete([{"role":"user","content":"synthetic","ignored":"must not send"}]), "LISTO")
            payload = call.call_args.args[0]
            self.assertEqual(payload["model"], "qwen3.5:4b")
            self.assertEqual(payload["options"]["num_thread"], 2)
            self.assertEqual(payload["messages"], [{"role":"user","content":"synthetic"}])
            self.assertNotIn("tools", payload)
