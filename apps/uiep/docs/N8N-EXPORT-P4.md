# n8n export P4 — deterministic local review workflow

The adapter generates workflow JSON with n8n's official **Manual Trigger v1**
and **Code node v2**. Connection keys and targets are node names, and output
ports use the required nested arrays. Fresh workflow, version and node IDs
prevent the exporter from deliberately replacing a previous import. The workflow
is inactive/unpublished and has no credentials, webhooks, schedules, model
nodes, network calls or external tool execution.

## Executable scope

Manual Trigger → Validate Request → Prepare Review Item. The workflow accepts
one to 100 input items, trims and validates `request` (1–32000 characters),
and produces actual structured review items containing goal, request, entity
type, role metadata, constraints, recommended tools and `requires_review`.
The default request is the exported goal. Strings are escaped as literals.
`connectedTools=[]`, `modelCalled=false`, `externalActionsExecuted=false`.
It neither simulates tool execution nor pretends to implement arbitrary
business actions or AI agents. Recommended tools are not connected. Human
review and explicit connector configuration are necessary for further effects.

## Acceptance on actual n8n

Current npm release `n8n@2.50.17` (Node >=24) was installed in a separate
private temporary directory. Node 24.24.0 official Darwin x64 distribution
was verified against its SHA-256 list. The runtime dependencies were installed
without lifecycle scripts; sqlite3 5.1.7 official prebuilt was obtained
separately. Native isolated-vm has no Darwin x64 prebuilt in this release;
the officially supported QuickJS expression engine was selected **only for
this isolated fixture**, not for production.

Actual `n8n import:workflow --input=workflow.json` succeeded (one workflow).
Actual `n8n execute --id <id>` completed with `status=success`, `finished=true`,
last node `Prepare Review Item`, and the correct `requires_review` item.
No models, external actions, credentials or user data were used; task runner
was bound to loopback and telemetry disabled. The fixture was never published.

A separate test imports official `n8n-workflow@2.50.14` Workflow constructor
and actual `n8n-nodes-base@2.50.16` ManualTrigger/Code definitions, traverses
connections, normalizes parameters, and runs both fixed-code nodes with
synthetic items and validation failures. The optional official-schema check
uses `UIEP_ACCEPTANCE_N8N_RUNTIME` (local installation root) and
`UIEP_ACCEPTANCE_N8N_NODE` (Node >=24 executable). Without these, the fixture
still validates shape, connection names, escaped literals and node behavior,
and explicitly reports that the official constructor was skipped.

```sh
UIEP_ACCEPTANCE_N8N_RUNTIME=/path/to/isolated-n8n \
UIEP_ACCEPTANCE_N8N_NODE=/path/to/node24/bin/node \
  pnpm --filter @uiep/cli test:generated
```

Manual CLI reproduction must use a separate n8n user folder and no real
credentials; do not use the test import on an existing user instance. The
full runtime install was intentionally not added as a UIEP dependency. Other
n8n integrations, automatic activation, business-specific workflow generation,
model-driven nodes and runtime credentials remain outside this acceptance.

Official contract: <https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.code/>,
<https://docs.n8n.io/hosting/cli-commands/>, and
<https://github.com/n8n-io/n8n/blob/master/packages/nodes-base/nodes/ManualTrigger/ManualTrigger.node.ts>.
