# LangGraph export P3 — bounded text-role graph

This adapter generates a valid Python source project with the official
LangGraph 1.3.5 and LangChain OpenAI integration 1.8.11. The generated
`pyproject.toml` is real TOML, `requirements.txt` pins both direct
runtime dependencies, and the module entrypoint is present. Python 3.12
was used for acceptance on macOS Intel.

## Real execution contract

- `StateGraph` contains prepare, bounded role nodes (at most eight), and
  finish. Input must contain 1–32000 characters. Preparation trims and
  validates input, traverses the actual graph, and reports `prepared`;
  it does not invent an AI answer.
- Agents, multi-agent-system and workflow exports support explicit
  text-only model execution, with roles executed sequentially once and
  prior output handed to the next role. Other entity types are preparation
  scaffolds only and reject live mode. This is not a general automation engine.
- `--check` runs a real local LangGraph with no model request.
  A live CLI call requires `--live --allow-paid --model MODEL` and a locally
  configured `OPENAI_API_KEY`; model provider pricing remains external.
  No paid requests were made during acceptance. One bounded model call per
  role (1024 output tokens, 30s timeout, zero retries); output cap 8000 chars.
- No external tools, MCP, memory, file operations, secrets, or autonomous
  loops are attached. Architecture recommendations are listed but not
  represented as implemented tools. No automatic provider fallback.

## Run acceptance

From the generated directory:

```sh
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
PYTHONPATH=src python -m uiep_graph --check
PYTHONPATH=src python -m uiep_graph 'synthetic input'
```

From `apps/uiep` once the CLI is built, point to a Python interpreter whose
venv has the pinned packages installed:

```sh
UIEP_ACCEPTANCE_LANGGRAPH_PYTHON=/path/to/venv/bin/python \
  pnpm --filter @uiep/cli test:generated
```

Tests exercise agent, five-role multi-agent system and workflow exports with
actual LangGraph execution, TOML parsing, special characters, invalid input,
no-model preparation, keyless live refusal and an explicitly synthetic injected
callable to verify role-to-role state/data flow. If the environment variable
is not supplied, artifact-level SDK acceptance is explicitly skipped.
The real provider itself is not contacted or quality-tested. The other
framework adapters CrewAI, n8n and Flowise remain unverified scaffolds.

Official contract: <https://docs.langchain.com/oss/python/langgraph/overview>
and <https://docs.langchain.com/oss/python/langgraph/use-graph-api>.
