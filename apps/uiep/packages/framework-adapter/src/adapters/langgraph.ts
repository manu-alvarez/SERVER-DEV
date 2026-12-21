import type { Framework } from '@uiep/entity-schema';
import { FrameworkAdapter, type AdapterContext, type AdapterOutput } from '../base';

const dependencies = { langgraph: '1.3.5', 'langchain-openai': '1.8.11' };
const graphSource = `"""Bounded LangGraph text workflow; no tools, storage, or implicit model calls."""
from collections.abc import Callable
import json
from pathlib import Path
from typing import TypedDict
from langgraph.graph import END, START, StateGraph

MANIFEST = json.loads(Path(__file__).with_name("manifest.json").read_text(encoding="utf-8"))
MAX_INPUT = 32000
MAX_OUTPUT = 8000

class State(TypedDict, total=False):
    request: str
    goal: str
    steps: list[dict[str, str]]
    result: str
    status: str
    model_called: bool

ModelRunner = Callable[[str, str], str]


def build_graph(model_runner: ModelRunner | None = None):
    """Compile an actual LangGraph. None is a local preparation-only run."""
    def prepare(state: State) -> State:
        raw = state.get("request", "")
        if not isinstance(raw, str) or not raw.strip() or len(raw) > MAX_INPUT:
            raise ValueError("request must contain 1–32000 characters")
        return {"request": raw.strip(), "goal": MANIFEST["goal"], "steps": [], "model_called": False, "status": "prepared"}

    def role_node(role: dict[str, str]):
        def execute(state: State) -> State:
            if model_runner is None:
                # Record the actual prepared role, without pretending to solve the request.
                step = {"role": role["name"], "status": "prepared"}
                return {"steps": [*state["steps"], step]}
            system = "\\n\\n".join(["Goal: " + state["goal"], role["instructions"], "No external tools are connected. State limits honestly."])
            if MANIFEST["constraints"]:
                system += "\\nConstraints: " + "\\n".join(MANIFEST["constraints"])
            previous = state.get("result", "")
            human = state["request"] + ("\\n\\nPrevious role output:\\n" + previous if previous else "")
            output = model_runner(system, human)
            if not isinstance(output, str) or not output.strip() or len(output) > MAX_OUTPUT:
                raise ValueError("model output must contain 1–8000 characters")
            return {"steps": [*state["steps"], {"role": role["name"], "status": "completed"}], "result": output, "model_called": True}
        return execute

    def finish(state: State) -> State:
        return {"status": "completed" if model_runner is not None else "prepared"}

    graph = StateGraph(State)
    graph.add_node("prepare", prepare)
    graph.add_edge(START, "prepare")
    previous = "prepare"
    for index, role in enumerate(MANIFEST["roles"]):
        name = f"role_{index + 1}"
        graph.add_node(name, role_node(role))
        graph.add_edge(previous, name)
        previous = name
    graph.add_node("finish", finish)
    graph.add_edge(previous, "finish")
    graph.add_edge("finish", END)
    return graph.compile()


def run(request: str, model_runner: ModelRunner | None = None) -> State:
    return build_graph(model_runner).invoke({"request": request})
`;
const mainSource = `import argparse
import json
import os
import sys
from .agent import MANIFEST, run


def main() -> int:
    parser = argparse.ArgumentParser(description="UIEP exported LangGraph workflow")
    parser.add_argument("request", nargs="?")
    parser.add_argument("--check", action="store_true", help="execute the real local graph without a model")
    parser.add_argument("--live", action="store_true", help="explicitly enable live model requests")
    parser.add_argument("--allow-paid", action="store_true", help="acknowledge that model requests may incur API charges")
    parser.add_argument("--model", help="explicit OpenAI model ID for live mode")
    args = parser.parse_args()
    if args.check:
        if args.live:
            parser.error("--check cannot be combined with --live")
        result = run("UIEP local acceptance")
        print(json.dumps({"status": result["status"], "roles": result["steps"], "model_called": result["model_called"]}, ensure_ascii=False))
        return 0
    if not args.request:
        parser.error("provide a request, or use --check")
    runner = None
    if args.live:
        if not MANIFEST["liveSupported"]:
            parser.error("this entity type is a preparation scaffold only")
        if not args.allow_paid or not args.model or not os.environ.get("OPENAI_API_KEY"):
            parser.error("live mode requires --allow-paid, --model and OPENAI_API_KEY; no model request made")
        from langchain_openai import ChatOpenAI
        os.environ["LANGSMITH_TRACING"] = "false"
        os.environ["LANGCHAIN_TRACING_V2"] = "false"
        model = ChatOpenAI(model=args.model, max_tokens=1024, timeout=30, max_retries=0)
        def runner(system: str, human: str) -> str:
            result = model.invoke([("system", system), ("human", human)])
            if not isinstance(result.content, str):
                raise ValueError("model returned a non-text response; not supported by this export")
            return result.content
    try:
        print(json.dumps(run(args.request, runner), ensure_ascii=False))
    except (ValueError, RuntimeError) as error:
        print(str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
`;

function projectName(title: string): string {
  const slug = title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100).replace(/-+$/g, '');
  return `uiep-${slug || 'langgraph'}`;
}

export class LangGraphAdapter extends FrameworkAdapter {
  readonly framework = 'langgraph' as Framework;
  readonly name = 'LangGraph';
  readonly description = 'Adapter for LangGraph stateful text workflows';

  adapt(ctx: AdapterContext): AdapterOutput {
    const { intent, architecture, factory } = ctx.pipelineResult;
    const name = projectName(intent.refinedGoal);
    const liveSupported = ['agent', 'multi-agent-system', 'workflow'].includes(ctx.entityType);
    const roles = factory.roles.slice(0, 8).map(role => ({ name: role.name, instructions: role.systemPrompt || role.description }));
    if (!roles.length) roles.push({ name: 'Main Agent', instructions: 'Assist with the goal.' });
    const manifest = { goal: intent.goal, constraints: intent.constraints, roles, liveSupported, recommendedTools: [...new Set(architecture.toolRecommendations)] };
    const requirements = Object.entries(dependencies).map(([pkg, version]) => `${pkg}==${version}`).join('\n') + '\n';
    const pyproject = `[build-system]\nrequires = ["setuptools>=68"]\nbuild-backend = "setuptools.build_meta"\n\n[project]\nname = "${name}"\nversion = "0.1.0"\nrequires-python = ">=3.10"\ndependencies = ["langgraph==${dependencies.langgraph}", "langchain-openai==${dependencies['langchain-openai']}"]\n\n[tool.setuptools.packages.find]\nwhere = ["src"]\n\n[tool.setuptools.package-data]\nuiep_graph = ["manifest.json"]\n`;
    const scope = liveSupported ? 'Bounded text-role workflow: actual local preparation graph and explicit optional live text-model execution.' : `Preparation scaffold only for requested entity type ${ctx.entityType}; live mode disabled.`;
    const readme = `# ${name}\n\n${intent.goal}\n\n${scope}\n\n## Installation and local acceptance\n\nRun from the generated directory using Python 3.12 (tested), optionally in a new venv:\n\n\`\`\`sh\npython3 -m venv .venv\n. .venv/bin/activate\npython -m pip install -r requirements.txt\nPYTHONPATH=src python -m uiep_graph --check\nPYTHONPATH=src python -m uiep_graph "your request"\n\`\`\`\n\nPreparation runs LangGraph with input validation and role traversal only; it reports prepared, never claims an AI answer. Live execution is opt-in and may incur charges: set OPENAI_API_KEY locally, then use \`PYTHONPATH=src python -m uiep_graph --live --allow-paid --model YOUR_MODEL "your request"\`. Each role runs once in order, at most eight calls. No tools, storage, background agent loops or arbitrary actions are enabled. Recommended tools are not connected: ${manifest.recommendedTools.join(', ') || 'none'}. Live provider response quality and costs are not part of local acceptance.\n\nContract: https://docs.langchain.com/oss/python/langgraph/overview\n`;
    return { framework: this.framework, projectName: name, files: [
      this.createFile('src/uiep_graph/__init__.py', 'from .agent import build_graph, run\n', 'code'),
      this.createFile('src/uiep_graph/agent.py', graphSource, 'code'),
      this.createFile('src/uiep_graph/__main__.py', mainSource, 'code'),
      this.createFile('src/uiep_graph/manifest.json', JSON.stringify(manifest, null, 2) + '\n', 'config'),
      this.createFile('requirements.txt', requirements, 'config'),
      this.createFile('pyproject.toml', pyproject, 'config'),
      this.createFile('README.md', readme, 'documentation'),
    ], instructions: `${scope}\nFrom the generated output directory: install requirements and run PYTHONPATH=src python -m uiep_graph --check; live requires explicit consent.`, dependencies };
  }
}
