"""Native OpenHands SDK tool for the isolated offline app builder worker."""
from pathlib import Path
from pydantic import ConfigDict
from openhands.sdk.tool import Action, Observation, ToolDefinition, ToolExecutor, register_tool

from artifact import generate

NAME = "build_offline_checklist"


class BuildAction(Action):
    model_config = ConfigDict(extra="forbid")
    title: str
    description: str
    items: list[str]


class BuildObservation(Observation):
    pass


class BuildExecutor(ToolExecutor):
    def __init__(self, private_root: Path):
        self.root = private_root.resolve(strict=True)
        self.artifact = None
        self.used = False

    def __call__(self, action, conversation=None):
        if self.used:
            raise ValueError("One artifact per job")
        self.used = True
        self.artifact = generate({"title": action.title, "description": action.description,
                                  "items": action.items}, self.root)
        return BuildObservation.from_text(text="Created index.html and manifest.json.")


def build_native(spec, root):
    """Invoke the bounded native SDK executor directly; no model/network."""
    executor = BuildExecutor(root)
    executor(BuildAction.model_validate(spec))
    return executor.artifact
