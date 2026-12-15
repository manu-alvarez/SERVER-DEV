import os
import json
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import sys
import tempfile
import threading
from openhands.sdk import Agent, AgentContext, Conversation, LLM
from openhands.sdk.event import ActionEvent

fix = "return price * (1 + tax)"
assert os.geteuid() != 0
assert not Path("/var/run/docker.sock").exists()
sample = "def total(price, tax):\n    return price + tax\n"
class Endpoint(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass
    def do_POST(self):
        q = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert self.path == "/v1/chat/completions"
        assert {t["function"]["name"] for t in q.get("tools", [])} == {"finish"}
        assert "return price + tax" in json.dumps(q["messages"])
        data = {"id":"chatcmpl-fixture","object":"chat.completion","created":0,"model":"gpt-4o-mini","choices":[{"index":0,"finish_reason":"tool_calls","message":{"role":"assistant","content":None,"tool_calls":[{"id":"call_fixture","type":"function","function":{"name":"finish","arguments":json.dumps({"message":fix})}}]}}],"usage":{"prompt_tokens":0,"completion_tokens":0,"total_tokens":0}}
        payload = json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

with tempfile.TemporaryDirectory() as td, ThreadingHTTPServer(("127.0.0.1",0), Endpoint) as server:
    f = Path(td)/"total.py"
    f.write_text(sample)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        llm = LLM(model="openai/gpt-4o-mini",base_url=f"http://127.0.0.1:{server.server_port}/v1",api_key=os.urandom(16).hex())
        agent = Agent(llm=llm,tools=[],include_default_tools=["FinishTool"],agent_context=AgentContext(load_public_skills=False))
        actions = []
        def check_event(event):
            if isinstance(event, ActionEvent):
                actions.append((event.tool_name, getattr(event.action,"message",None)))
        conv = Conversation(agent=agent,workspace=td,callbacks=[check_event])
        conv.send_message(f"Suggest only the corrected return expression for tax as a fractional rate:\n{f.read_text()}")
        conv.run()
        assert actions == [("finish",fix)], actions
        assert f.read_text() == sample
        print("PASS: OpenHands SDK completed a fixture turn; no source mutation; mock model, no real provider")
    finally:
        server.shutdown()
