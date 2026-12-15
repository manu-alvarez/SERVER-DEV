"""Native OpenHands SDK, with one parameterless read tool and no default shell."""
import os
import tempfile
from pathlib import Path

from pydantic import ConfigDict
from openhands.sdk import Agent, AgentContext, Conversation, LLM, Tool
from openhands.sdk.event import ActionEvent, ObservationEvent
from openhands.sdk.tool import Action, Observation, ToolDefinition, ToolExecutor, register_tool

from contract import MODEL, PROMPT, READ, SOURCE, SYSTEM, read_readme


class ReadAction(Action):
    model_config = ConfigDict(extra="forbid")


class ReadObservation(Observation):
    pass


class ReadExecutor(ToolExecutor):
    def __init__(self):
        self.calls = 0

    def __call__(self, action, conversation=None):
        self.calls += 1
        if self.calls != 1:
            raise RuntimeError("Only one read permitted")
        return ReadObservation.from_text(text=read_readme())


def main():
    if os.geteuid() != 10001 or Path("/var/run/docker.sock").exists():
        raise RuntimeError("Runs only in the isolated worker")
    executor = ReadExecutor()
    calls, reads = [], []

    class ReadPublicReadmeTool(ToolDefinition[ReadAction, ReadObservation]):
        @classmethod
        def create(cls, conv_state=None, **params):
            if params:
                raise ValueError("No configurable path")
            return [cls(name=READ, description="Read the pinned public Suite de Soporte README.",
                        action_type=ReadAction, observation_type=ReadObservation, executor=executor)]

    def track(event):
        if isinstance(event, ActionEvent):
            calls.append((event.tool_name, getattr(event.action, "message", None)))
        if isinstance(event, ObservationEvent) and event.tool_name == READ:
            reads.append(isinstance(event.observation, ReadObservation) and not event.observation.is_error)

    register_tool(READ, ReadPublicReadmeTool)
    llm = LLM(model="openai/" + MODEL, base_url="http://ai-suite-openhands-docs-relay:8789/v1",
              api_key=os.environ["OPENAI_API_KEY"], stream=False, force_string_serializer=True,
              num_retries=0, timeout=30)
    agent = Agent(llm=llm, tools=[Tool(name=READ)], include_default_tools=["FinishTool"],
                  system_prompt=SYSTEM, agent_context=AgentContext(load_public_skills=False))
    with tempfile.TemporaryDirectory() as td:
        conv = Conversation(agent=agent, workspace=td, callbacks=[track], max_iteration_per_run=4)
        conv.send_message(PROMPT)
        conv.run()
    if [name for name, _ in calls] != [READ, "finish"] or reads != [True] or executor.calls != 1:
        raise RuntimeError("No verified OpenHands review")
    report = calls[-1][1]
    if not isinstance(report, str) or not 100 <= len(report.strip()) <= 2400:
        raise RuntimeError("Invalid review length")
    print(SOURCE + "\n\n" + report.strip())


if __name__ == "__main__":
    main()
