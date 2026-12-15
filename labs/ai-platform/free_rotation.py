"""Private free-model rotation. Call only with cloud-approved content."""
from dataclasses import dataclass
from http import HTTPStatus
from threading import Lock
from time import monotonic
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, ProxyHandler, Request
import json

from qwen import BusyError, NoRedirect

OPENROUTER = 'https://openrouter.ai/api/v1/chat/completions'
OPENROUTER_IDS = ('z-ai/glm-5.3:free', 'google/gemma-4-26b-a4b-it:free',
                  'nvidia/nemotron-3.5-lightning:free', 'liquid/lfm-3-1.7b:free')
RETRYABLE = {402, 408, 429, 500, 502, 503, 504}


class NoFreeRoute(Exception):
    pass


class EmptyResponse(Exception):
    pass


@dataclass(frozen=True)
class Route:
    name: str
    complete: object
    context: int


class FreeRotation:
    def __init__(self, routes, local=None, clock=monotonic):
        self.routes = tuple(routes)
        self.local = local
        self.clock = clock
        self.until = {}
        self.lock = Lock()

    def complete(self, messages, *, allow_cloud=False, min_context=0):
        if not allow_cloud:
            if self.local is not None and self.local.context >= min_context:
                return self.local.complete(messages), self.local.name
            raise NoFreeRoute('No compatible local route')
        attempts = 0
        for route in self.routes:
            if attempts >= 3:
                break
            with self.lock:
                if route.context < min_context or self.until.get(route.name, 0) > self.clock():
                    continue
            attempts += 1
            cooldown = 30
            try:
                reply = route.complete(messages)
                if not isinstance(reply, str) or not reply.strip():
                    raise EmptyResponse
                return reply, route.name
            except HTTPError as exc:
                exc.close()
                if exc.code not in RETRYABLE:
                    raise NoFreeRoute('The cloud request was refused; it was not rerouted') from None
                if exc.code in (HTTPStatus.TOO_MANY_REQUESTS, HTTPStatus.PAYMENT_REQUIRED):
                    hint = (exc.headers or {}).get('Retry-After', '')
                    cooldown = 300
                    if hint.isascii() and hint.isdigit() and len(hint) <= 6:
                        cooldown = max(30, min(86400, int(hint)))
            except (TimeoutError, URLError, EmptyResponse):
                pass
            with self.lock:
                self.until[route.name] = self.clock() + cooldown
        if self.local is not None and self.local.context >= min_context:
            try:
                return self.local.complete(messages), self.local.name
            except (OSError, ValueError, BusyError):
                pass
        raise NoFreeRoute('No compatible free route currently available')


def openrouter_route(model, context, key):
    """Fixed HTTPS destination; explicit free model; no upstream paid fallback."""
    if model not in OPENROUTER_IDS or not key or not 64000 <= context <= 2000000:
        raise ValueError('Use an approved free model and its verified context')
    opener = build_opener(NoRedirect(), ProxyHandler({}))

    def complete(messages):
        payload = {'model': model, 'messages': [
            {'role': msg['role'], 'content': msg['content']} for msg in messages
        ], 'max_tokens': 1024, 'provider': {
            'allow_fallbacks': False,
            'max_price': {'prompt': 0, 'completion': 0, 'request': 0},
        }}
        req = Request(OPENROUTER, json.dumps(payload).encode(),
                      {'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
        with opener.open(req, timeout=12) as res:
            raw = res.read(1048577)
        if len(raw) > 1048576:
            raise EmptyResponse
        try:
            result = json.loads(raw)
            if result.get('usage', {}).get('cost') not in (0, 0.0, '0', '0.0'):
                raise NoFreeRoute('The upstream response did not confirm zero cost')
            return result['choices'][0]['message']['content']
        except (ValueError, KeyError, TypeError, IndexError, AttributeError) as exc:
            raise EmptyResponse from exc

    return Route(model, complete, context)
