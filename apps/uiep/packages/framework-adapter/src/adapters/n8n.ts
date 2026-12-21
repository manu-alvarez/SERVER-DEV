import type { Framework } from '@uiep/entity-schema';
import { FrameworkAdapter, type AdapterContext, type AdapterOutput } from '../base';

// A fresh import identity avoids replacing a separately imported workflow.
// This is an identifier, not a credential. Browser and Node runtimes supported.
function uuid(): string {
  return globalThis.crypto?.randomUUID?.() ?? 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const n = Math.floor(Math.random() * 16);
    return (c === 'x' ? n : (n & 3) | 8).toString(16);
  });
}

export class N8nAdapter extends FrameworkAdapter {
  readonly framework = 'n8n' as Framework;
  readonly name = 'n8n';
  readonly description = 'Adapter for n8n workflow automation';

  adapt(ctx: AdapterContext): AdapterOutput {
    const { intent, architecture, factory } = ctx.pipelineResult;
    const title = intent.refinedGoal.replace(/\s+/g, ' ').trim().slice(0, 110) || 'Review work item';
    const manifest = {
      goal: intent.goal,
      entityType: ctx.entityType,
      roles: factory.roles.slice(0, 8).map(role => ({ name: role.name, description: role.description })),
      constraints: intent.constraints,
      recommendedTools: [...new Set(architecture.toolRecommendations)],
    };
    // All generated text is a literal, never interpolated into executable code.
    // The node code is fixed and only prepares work items; no network or tools.
    const inputCode = `// UIEP deterministic request normalization (no side effects).
const defaultRequest = ${JSON.stringify(intent.goal)};
const items = $input.all();
if (!Array.isArray(items) || items.length < 1 || items.length > 100) throw new Error('Provide 1 to 100 input items');
return items.map(item => {
  const value = item.json?.request ?? defaultRequest;
  if (typeof value !== 'string' || !value.trim() || value.length > 32000) throw new Error('Request must contain 1–32000 characters');
  return { json: { request: value.trim() } };
});`;
    const outputCode = `// UIEP review packet, not execution of external actions.
const manifest = ${JSON.stringify(manifest)};
return $input.all().map(item => ({ json: {
  ...manifest,
  request: item.json.request,
  status: 'requires_review',
  connectedTools: [],
  modelCalled: false,
  externalActionsExecuted: false,
} }));`;
    const nodes = [
      { id: uuid(), name: 'Manual Trigger', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 300], parameters: {} },
      { id: uuid(), name: 'Validate Request', type: 'n8n-nodes-base.code', typeVersion: 2, position: [260, 300], parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: inputCode } },
      { id: uuid(), name: 'Prepare Review Item', type: 'n8n-nodes-base.code', typeVersion: 2, position: [520, 300], parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: outputCode } },
    ];
    // n8n connection keys and destination refs are NODE NAMES. Output ports
    // use an array of arrays, even when there is only one output connection.
    const connections = {
      'Manual Trigger': { main: [[{ node: 'Validate Request', type: 'main', index: 0 }]] },
      'Validate Request': { main: [[{ node: 'Prepare Review Item', type: 'main', index: 0 }]] },
    };
    const workflow = {
      id: uuid().replace(/-/g, '').slice(0, 16),
      name: `UIEP · ${title}`,
      nodes,
      connections,
      active: false,
      isArchived: false,
      settings: { executionOrder: 'v1' },
      versionId: uuid(),
      pinData: {},
      tags: [],
    };
    const workflowJson = JSON.stringify(workflow, null, 2) + '\n';
    const scope = 'Executable local review workflow: validates request and prepares a review packet. Does not execute the requested external business action or call models.';
    const readme = `# ${workflow.name}\n\n${intent.goal}\n\n${scope}\n\n## Import and run\n\n1. Open a self-hosted n8n editor (or use its Server CLI). Import \`workflow.json\` into a new workflow. It is not published.\n2. Select the Manual Trigger and run manually. The workflow validates each input request and creates a structured review item. The default request is the goal; optionally supply an input item's \`request\` string.\n3. Inspect the final Prepare Review Item node output. It includes goal, request, roles, constraints, recommended tools and explicit status \`requires_review\`. No external effects are performed.\n\nServer CLI: \`n8n import:workflow --input=workflow.json\`, followed by \`n8n execute --id ${workflow.id}\` in an isolated test instance. Do not publish or add credentials until the workflow is independently reviewed.\n\n## Limits\n\nManual Trigger v1 and Code v2 are built-in nodes. The exported workflow has no HTTP, webhook, credentials, tool connections, storage, scheduled triggers, model invocation or arbitrary code from the goal. Recommended tools are only metadata (not installed). This export is a review preparation workflow, not a generated implementation of every entity or external action.\n\nReferences: https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.code/ and https://docs.n8n.io/hosting/cli-commands/\n`;
    return { framework: this.framework, projectName: title, files: [
      this.createFile('workflow.json', workflowJson, 'config'),
      this.createFile('README.md', readme, 'documentation'),
    ], instructions: `${scope}\nImport workflow.json into n8n, execute manually, inspect the review packet. No publish or credentials required.`, dependencies: {} };
  }
}
