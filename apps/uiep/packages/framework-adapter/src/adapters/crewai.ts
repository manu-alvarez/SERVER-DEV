import type { Framework } from '@uiep/entity-schema';
import { FrameworkAdapter, type AdapterContext, type AdapterOutput } from '../base';

const version = '1.15.54';
const planSource = `"""Prepare a bounded CrewAI task plan without importing an SDK or contacting a model."""
import json
from pathlib import Path

MANIFEST = json.loads(Path(__file__).with_name("manifest.json").read_text(encoding="utf-8"))

def prepare(request: str) -> dict:
    if not isinstance(request, str) or not request.strip() or len(request) > 32000:
        raise ValueError("request must contain 1–32000 characters")
    roles = MANIFEST["roles"]
    if not isinstance(roles, list) or not 1 <= len(roles) <= 8:
        raise ValueError("expected 1–8 roles")
    for role in roles:
        if not isinstance(role.get("name"), str) or not role["name"].strip() or not isinstance(role.get("instructions"), str) or not role["instructions"].strip():
            raise ValueError("invalid role descriptor")
    return {
        "status": "prepared",
        "model_called": False,
        "external_actions_executed": False,
        "goal": MANIFEST["goal"],
        "request": request.strip(),
        "roles": [{"id": f"role_{index + 1}", "name": role["name"], "instructions": role["instructions"]} for index, role in enumerate(roles)],
        "constraints": MANIFEST["constraints"],
        "recommended_tools": MANIFEST["recommendedTools"],
        "connected_tools": [],
    }
`;
const crewSource = `"""Construct proper official CrewAI objects with an explicitly provided model.
No provider is selected, configured or contacted by importing this module.
"""
import os
from .plan import MANIFEST, prepare

def build_crew(llm, request: str):
    if not MANIFEST["crewSupported"]:
        raise ValueError("this entity type supports preparation only")
    if llm is None:
        raise ValueError("explicit CrewAI BaseLLM required; no default provider")
    os.environ["OTEL_SDK_DISABLED"] = "true"
    os.environ["CREWAI_DISABLE_TELEMETRY"] = "true"
    os.environ["CREWAI_TRACING_ENABLED"] = "false"
    from crewai import Agent, Task, Crew, Process, BaseLLM
    if not isinstance(llm, BaseLLM):
        raise TypeError("explicit CrewAI BaseLLM required")
    plan = prepare(request)
    agents = []
    tasks = []
    inputs = {"request": plan["request"], "goal": plan["goal"], "constraints": "\\n".join(plan["constraints"]) or "None"}
    for index, role in enumerate(plan["roles"]):
        key = role["id"]
        inputs[key + "_name"] = role["name"]
        inputs[key + "_instructions"] = role["instructions"]
        # Values are interpolated once by CrewAI rather than embedded in format templates.
        agent = Agent(
            role="{" + key + "_name}",
            goal="{goal}",
            backstory="{" + key + "_instructions}",
            llm=llm, tools=[], allow_delegation=False, allow_code_execution=False,
            max_iter=3, max_retry_limit=0, verbose=False,
        )
        task = Task(
            name=key,
            description="Address this request: {request}\\nGoal: {goal}\\nConstraints: {constraints}\\nUse the prior task context if available. State limits honestly; no external tools are connected.",
            expected_output="A concise text response for the given role, with any unresolved uncertainty.",
            agent=agent, tools=[], context=tasks[-1:] if index else [],
            async_execution=False, human_input=False,
        )
        agents.append(agent)
        tasks.append(task)
    crew = Crew(agents=agents, tasks=tasks, process=Process.sequential, memory=False,
                cache=False, planning=False, verbose=False, share_crew=False, tracing=False)
    return crew, inputs

def run_with_llm(llm, request: str):
    """External opt-in integration: caller chooses model, permissions and costs."""
    crew, inputs = build_crew(llm, request)
    return crew.kickoff(inputs=inputs)
`;
const mainSource = `import argparse
import json
import sys
from .plan import prepare

def main() -> int:
    parser = argparse.ArgumentParser(description="UIEP CrewAI local preparation (no model)")
    parser.add_argument("request", nargs="?")
    parser.add_argument("--check", action="store_true", help="validate preparation with synthetic input")
    args = parser.parse_args()
    if args.check and args.request:
        parser.error("--check cannot be combined with a request")
    if not args.check and not args.request:
        parser.error("provide a request or --check")
    try:
        print(json.dumps(prepare("UIEP local acceptance" if args.check else args.request), ensure_ascii=False))
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 1
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
`;
function projectName(title: string): string {
  const slug = title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100).replace(/-+$/g, '');
  return `uiep-${slug || 'crewai'}`;
}

export class CrewAIAdapter extends FrameworkAdapter {
  readonly framework = 'crewai' as Framework;
  readonly name = 'CrewAI';
  readonly description = 'Adapter for bounded sequential CrewAI text tasks';

  adapt(ctx: AdapterContext): AdapterOutput {
    const { intent, factory, architecture } = ctx.pipelineResult;
    const name = projectName(intent.refinedGoal);
    const crewSupported = ['agent', 'multi-agent-system', 'workflow'].includes(ctx.entityType);
    const roles = factory.roles.slice(0, 8).map(role => ({ name: role.name, instructions: role.systemPrompt || role.description }));
    if (!roles.length) roles.push({ name: 'Main Agent', instructions: 'Assist with the goal.' });
    const manifest = { goal: intent.goal, constraints: intent.constraints, roles, crewSupported, recommendedTools: [...new Set(architecture.toolRecommendations)] };
    const scope = crewSupported ? 'Bounded sequential text-role crew; local preparation with optional external SDK integration.' : `Preparation only for ${ctx.entityType}; CrewAI construction disabled.`;
    const pyproject = `[build-system]\nrequires = ["setuptools>=68"]\nbuild-backend = "setuptools.build_meta"\n\n[project]\nname = "${name}"\nversion = "0.1.0"\nrequires-python = ">=3.10,<3.14"\n\n[project.optional-dependencies]\ncrew = ["crewai==${version}"]\n\n[tool.setuptools.packages.find]\nwhere = ["src"]\n\n[tool.setuptools.package-data]\nuiep_crew = ["manifest.json"]\n`;
    const readme = `# ${name}\n\n${scope}\n\n## Local preparation (Python 3.10–3.13, standard library only)\n\nFrom the generated directory:\n\n\`\`\`sh\nPYTHONPATH=src python -m uiep_crew --check\nPYTHONPATH=src python -m uiep_crew "your request"\n\`\`\`\n\nThe preparation function reports prepared, not a finished task or AI response. No model or tools are invoked. Recommended tools are listed in the manifest but not connected.\n\n## External CrewAI SDK integration\n\nOptionally install the pinned official SDK with \`python -m pip install -e '.[crew]'\`. The library function \`uiep_crew.crew.build_crew(llm, request)\` accepts a caller-created CrewAI BaseLLM and creates actual Agent, Task, Crew and Process.sequential objects. \`run_with_llm\` explicitly calls kickoff using that caller-controlled model. There is deliberately no live command, no default provider, no keys, tools, code execution or delegation enabled. Model calls may incur charges; the caller must independently authorize and configure them. Only text-role agent/multi-agent/workflow manifests support SDK construction.\n\nThe exporter is checked against the official CrewAI ${version} wheel/source contract; the local preparation fixture needs no SDK. Full SDK execution, live providers and model quality are not certified by this export.\n\nOfficial references: https://docs.crewai.com/v1.15.53/en/concepts/crews · https://docs.crewai.com/v1.15.53/en/learn/sequential-process · https://pypi.org/project/crewai/${version}/\n`;
    return { framework: this.framework, projectName: name, files: [
      this.createFile('src/uiep_crew/__init__.py', 'from .plan import prepare\n', 'code'),
      this.createFile('src/uiep_crew/plan.py', planSource, 'code'),
      this.createFile('src/uiep_crew/crew.py', crewSource, 'code'),
      this.createFile('src/uiep_crew/__main__.py', mainSource, 'code'),
      this.createFile('src/uiep_crew/manifest.json', JSON.stringify(manifest, null, 2) + '\n', 'config'),
      this.createFile('pyproject.toml', pyproject, 'config'),
      this.createFile('README.md', readme, 'documentation'),
    ], instructions: `${scope}\nFrom the generated output directory: PYTHONPATH=src python -m uiep_crew --check. SDK integration is explicitly optional and caller-controlled.`, dependencies: { crewai: version } };
  }
}
