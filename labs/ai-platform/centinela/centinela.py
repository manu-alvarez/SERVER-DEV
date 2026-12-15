"""Private, read-only health collector and durable LangGraph triage."""
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.request import build_opener, ProxyHandler, HTTPRedirectHandler
from urllib.error import HTTPError, URLError
from uuid import uuid4
import json
from typing import TypedDict
from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.graph import END, START, StateGraph

TARGETS = {
    'n8n': 'http://n8n:5678/healthz/readiness',
    'modelos': 'http://gateway:8765/healthz',
}
class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

opener = build_opener(ProxyHandler({}), NoRedirect())
class Report(TypedDict, total=False):
    captured_at: str
    checks: dict[str, int | None]
    status: str
    proposal: str
    requires_review: bool

def collect(_state: Report) -> Report:
    checks = {}
    for name, url in TARGETS.items():
        try:
            with opener.open(url, timeout=4) as response:
                checks[name] = response.status
        except HTTPError as exc:
            checks[name] = exc.code
        except (URLError, TimeoutError, OSError):
            checks[name] = None
    return {'checks': checks, 'captured_at': datetime.now(timezone.utc).isoformat()}

def triage(state: Report) -> Report:
    failed = sorted(name for name, code in state['checks'].items() if code != 200)
    if failed:
        return {'status': 'review', 'requires_review': True,
                'proposal': 'Revisar manualmente las sondas de: ' + ', '.join(failed)}
    return {'status': 'ok', 'requires_review': False,
            'proposal': 'Las sondas HTTP responden; esto no comprueba inferencia ni apps externas.'}

def make_graph(checkpointer):
    graph = StateGraph(Report)
    graph.add_node('collect', collect)
    graph.add_node('triage', triage)
    graph.add_edge(START, 'collect')
    graph.add_edge('collect', 'triage')
    graph.add_edge('triage', END)
    return graph.compile(checkpointer=checkpointer)

class Handler(BaseHTTPRequestHandler):
    def write_json(self, status, data):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == '/healthz':
            return self.write_json(200, {'status': 'ok'})
        self.write_json(404, {'error': 'not_found'})

    def do_POST(self):
        if self.path != '/run':
            return self.write_json(404, {'error': 'not_found'})
        if self.headers.get('Content-Length', '0') != '0' or self.headers.get('Transfer-Encoding'):
            return self.write_json(400, {'error': 'body_not_supported'})
        run_id = str(uuid4())
        try:
            with SqliteSaver.from_conn_string('/state/checkpoints.sqlite') as saver:
                result = make_graph(saver).invoke({}, {'configurable': {'thread_id': run_id}})
        except Exception:
            return self.write_json(503, {'error': 'diagnostic_unavailable'})
        self.write_json(200, {'run_id': run_id, **result})

if __name__ == '__main__':
    HTTPServer(('0.0.0.0', 8780), Handler).serve_forever()
