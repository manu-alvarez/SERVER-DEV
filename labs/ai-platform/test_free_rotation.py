from urllib.error import HTTPError
import unittest

from free_rotation import FreeRotation, NoFreeRoute, Route, openrouter_route


class RotationTests(unittest.TestCase):
    def test_quota_rotates_and_obeys_cooldown_without_touching_local(self):
        calls = []

        def limited(_):
            calls.append('first')
            raise HTTPError('https://example.invalid/', 429, 'quota', {'Retry-After': '60'}, None)

        backend = FreeRotation([Route('first', limited, 64000), Route('second', lambda _: 'ok', 64000)],
                               Route('local', lambda _: self.fail('unexpected fallback'), 1024),
                               clock=lambda: 0)
        self.assertEqual(backend.complete([], allow_cloud=True), ('ok', 'second'))
        self.assertEqual(backend.complete([], allow_cloud=True), ('ok', 'second'))
        self.assertEqual(calls, ['first'])

    def test_local_only_and_incompatible_local_cannot_escape(self):
        route = Route('cloud', lambda _: self.fail('cloud accessed'), 64000)
        backend = FreeRotation([route], Route('local', lambda _: 'local', 1024))
        self.assertEqual(backend.complete([]), ('local', 'local'))
        with self.assertRaises(NoFreeRoute):
            backend.complete([], min_context=64000)

    def test_quota_can_fall_back_locally_but_never_for_long_context(self):
        backend = FreeRotation([Route('empty', lambda _: '', 64000)],
                               Route('local', lambda _: 'ok', 1024))
        self.assertEqual(backend.complete([], allow_cloud=True), ('ok', 'local'))
        with self.assertRaises(NoFreeRoute):
            backend.complete([], allow_cloud=True, min_context=64000)

    def test_rejects_non_free_endpoint_and_no_retry_after_refusal(self):
        with self.assertRaises(ValueError):
            openrouter_route('paid-model', 64000, 'unused')
        def auth_error(_):
            raise HTTPError('https://example.invalid/', 403, 'refused', {}, None)
        backend = FreeRotation([Route('refused', auth_error, 64000),
                               Route('must-not-run', lambda _: self.fail('refusal rerouted'), 64000)])
        with self.assertRaises(NoFreeRoute):
            backend.complete([], allow_cloud=True)
