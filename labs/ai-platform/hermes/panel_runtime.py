"""Private, workspace-free Hermes text endpoint through the pinned free model."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hmac
import json
import os
from pathlib import Path
from threading import BoundedSemaphore
from run_agent import AIAgent
from tools.registry import registry
from calculator import NAME, TOOLSET, SCHEMA, calculate

registry.register(name=NAME, toolset=TOOLSET, schema=SCHEMA, handler=calculate)

SLOT=BoundedSemaphore(1)
BASE='http://ai-suite-hermes-provider:8788/v1'
MODEL='liquid/lfm-3-1.7b:free'


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(8)

    def log_message(self, *_):
        pass

    def send_json(self,status,payload):
        data=json.dumps(payload,ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type','application/json')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        auth=('Bearer '+os.environ['PANEL_TOKEN']).encode()
        if not hmac.compare_digest(self.headers.get('Authorization','').encode(),auth):
            return self.send_json(401,{'error':'Authentication required'})
        if self.path!='/prompt':
            return self.send_json(404,{'error':'Unsupported path'})
        try:
            n=int(self.headers.get('Content-Length','0'))
            if not 0<n<=10000 or self.headers.get('Transfer-Encoding'):
                raise ValueError
            j=json.loads(self.rfile.read(n))
            text=j['text']
            if set(j)!={'text'} or not isinstance(text,str) or not 1<=len(text.encode())<=4000:
                raise ValueError
        except (ValueError,TypeError,KeyError,OSError):
            return self.send_json(400,{'error':'A single text field is required'})
        if not SLOT.acquire(False):
            return self.send_json(429,{'error':'Hermes is busy'})
        try:
            using_tool = text.casefold().startswith("calcula:")
            if using_tool:
                text="Usa suite_calculate y devuelve el resultado del cálculo. Petición: "+text[8:].strip()
            agent=AIAgent(base_url=BASE,api_key=os.environ['OPENAI_API_KEY'],provider='custom',
                          api_mode='chat_completions',model=MODEL,enabled_toolsets=[TOOLSET] if using_tool else [],max_iterations=3,
                          run_budget_seconds=46,quiet_mode=True,skip_memory=True,skip_context_files=True,
                          skip_background_review=True,max_tokens=512,cwd='/tmp')
            out=agent.run_conversation(text)
            answer=out.get('final_response')
            if not isinstance(answer,str) or not answer.strip() or out.get('failed'):
                return self.send_json(503,{'error':'Hermes free model unavailable'})
            calls=[c for m in out.get("messages",[]) if isinstance(m,dict) for c in (m.get("tool_calls") or [])]
            if using_tool and not any(isinstance(c,dict) and c.get("function",{}).get("name")==NAME for c in calls):
                return self.send_json(503,{"error":"Hermes did not invoke the calculator"})
            self.send_json(200,{"text":answer,"calculator":using_tool})
        except (ValueError,TypeError,KeyError,OSError,RuntimeError):
            self.send_json(503,{'error':'Hermes free model unavailable'})
        finally:
            SLOT.release()


if __name__=='__main__':
    root=Path(os.environ['HERMES_HOME'])
    root.mkdir(exist_ok=True)
    (root/'config.yaml').write_text('model:\n  context_length: 64000\ntools:\n  tool_search:\n    enabled: "off"\n')
    with ThreadingHTTPServer(('0.0.0.0',8786),Handler) as server:
        server.serve_forever()
