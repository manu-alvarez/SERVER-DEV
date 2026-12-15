"""Centinela command. No model or caller data leaves the panel."""
import asyncio
import json
from urllib.request import build_opener, ProxyHandler, Request, HTTPRedirectHandler
from pydantic import BaseModel

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def execute():
    opener = build_opener(ProxyHandler({}), NoRedirect())
    uri = 'http://centinela-panel-bridge:8791/run'
    with opener.open(Request(uri, data=b'', method='POST'), timeout=20) as res:
        data = json.loads(res.read(16384))
    values = data.get('checks', {})
    if not data.get('run_id') or set(values) != {'modelos', 'n8n'}:
        return 'No se recibió un diagnóstico completo.'
    rows = ['**Centinela · Estado interno**']
    for service in ('n8n', 'modelos'):
        code = values[service]
        rows.append(f'- {service}: HTTP {code}' if type(code) is int else f'- {service}: sin respuesta')
    rows.append('Resultado guardado. No se reinició ningún servicio.')
    return '\n'.join(rows)

class Pipe:
    class Valves(BaseModel):
        approved_users: str = ''
    def __init__(self):
        self.valves = self.Valves()
    async def pipe(self, body: dict, __user__: dict | None = None) -> str:
        user = __user__ or {}
        allowed = {s.strip() for s in self.valves.approved_users.split(',') if s.strip()}
        if user.get('role') != 'admin' and not (user.get('role') == 'user' and user.get('id') in allowed):
            return 'No tienes permiso para ejecutar este diagnóstico.'
        messages = body.get('messages') or []
        if not messages or messages[-1].get('role') != 'user' or not isinstance(messages[-1].get('content'), str) or messages[-1]['content'].strip().lower() != 'diagnosticar':
            return 'Escribe **diagnosticar** para ejecutar Centinela.'
        try:
            return await asyncio.to_thread(execute)
        except Exception:
            return 'Centinela no está disponible en este momento.'
