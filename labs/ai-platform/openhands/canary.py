import os
import secrets
import tempfile
from pathlib import Path
from pydantic import ConfigDict
from openhands.sdk import Agent, AgentContext, Conversation, LLM, Tool
from openhands.sdk.event import ActionEvent, ObservationEvent
from openhands.sdk.tool import Action, Observation, ToolDefinition, ToolExecutor, register_tool

assert os.geteuid() == 10001
assert not Path("/var/run/docker.sock").exists()

class ReadAction(Action):
    model_config = ConfigDict(extra="forbid")

class ReadObservation(Observation):
    pass

class ReadExecutor(ToolExecutor):
    def __init__(self, path):
        self.path = path
        self.calls = 0

    def __call__(self, action, conversation=None):
        self.calls += 1
        if self.calls != 1 or self.path.is_symlink() or self.path.stat().st_size != 16:
            raise RuntimeError("only one 16-byte synthetic fixture is allowed")
        return ReadObservation.from_text(text=self.path.read_text())

with tempfile.TemporaryDirectory() as td:
    path = Path(td)/"fixture.txt"
    canary = secrets.token_hex(8)
    path.write_text(canary)
    executor = ReadExecutor(path)
    class ReadFixtureTool(ToolDefinition[ReadAction, ReadObservation]):
        @classmethod
        def create(cls, conv_state=None, **params):
            if params:
                raise ValueError("this tool takes no configuration")
            return [cls(name="read_fixture",
                        description="Read the synthetic fixture file. No arguments.",
                        action_type=ReadAction, observation_type=ReadObservation, executor=executor)]
    register_tool("read_fixture", ReadFixtureTool)
    llm = LLM(model="openai/liquid/lfm-3-1.7b:free",base_url="http://ai-suite-openhands-provider:8789/v1",
              api_key=os.environ["OPENAI_API_KEY"],stream=False,force_string_serializer=True,num_retries=0,timeout=22)
    agent = Agent(llm=llm,tools=[Tool(name="read_fixture")],include_default_tools=["FinishTool"],
                  system_prompt="This is a read-only synthetic test. Call read_fixture with empty arguments; then call finish with the exact returned value. No other actions or outputs.",
                  agent_context=AgentContext(load_public_skills=False))
    calls = []
    reads = []
    def on_event(event):
        if isinstance(event, ActionEvent):
            calls.append((event.tool_name,getattr(event.action,"message",None)))
        if isinstance(event, ObservationEvent) and event.tool_name == "read_fixture":
            reads.append(isinstance(event.observation, ReadObservation) and not event.observation.is_error and any(getattr(x,"text",None)==canary for x in event.observation.content))
    conv = Conversation(agent=agent,workspace=td,callbacks=[on_event],max_iteration_per_run=5)
    conv.send_message("Call read_fixture with empty arguments now. After its result call finish with the exact returned value and nothing else in its message. Do not guess, explain or edit anything.")
    conv.run()
    assert calls == [("read_fixture",None),("finish",canary)], (len(calls), executor.calls)
    assert reads == [True], reads
    assert executor.calls == 1 and path.read_text()==canary
    print("LIVE_PASS read_fixture and finish verified; synthetic content only; read-only")
