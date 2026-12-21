// Synthetic test data only; never loaded by the application runtime.
const fixtures = {
  operatorBearer: 'fixture-operator-not-a-real-secret-0123456789',
};

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import './helpers/test-env';
import { API_VERSION } from '@uiep/agent-spec';
import { saveSpec } from '../services/spec-registry.service';
import { buildRuntimeConversation, createSession, runAgent, getSession } from '../services/agent-runtime.service';
import { CLOCK_TOOL_SEED } from '../services/tool-registry.service';

type MockCall = { id?: string; function: { name: string; arguments: unknown } };
type WireMessage = { role: string; content?: string; tool_name?: string; tool_calls?: Array<{ function: { name: string; index: number } }> };
const oldFetch = globalThis.fetch;
let planned: MockCall[] = [];
let chats: WireMessage[][] = [];
let effects = 0;
let providerDelayMs = 0;
let providerAbortCount = 0;
let ignoreProviderAbort = false;
const json = (body: unknown) => Response.json(body);
const call = (name: string, id?: string): MockCall => ({ id, function: { name, arguments: {} } });

before(async () => {
  process.env.OLLAMA_BASE_URL = 'https://fake-provider.invalid';
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === 'https://fake-provider.invalid/api/tags') return json({ models: [{ name: 'fixture', capabilities: ['tools'] }] });
    if (url === 'https://fake-provider.invalid/api/chat') {
      const body = JSON.parse(String(init?.body)) as { messages: WireMessage[] };
      chats.push(body.messages);
      if (providerDelayMs) await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, providerDelayMs);
        if (!ignoreProviderAbort) {
          const abort = () => { providerAbortCount++; clearTimeout(timer); reject(new Error('fixture aborted')); };
          if (init?.signal?.aborted) abort(); else init?.signal?.addEventListener('abort', abort, { once: true });
        }
      });
      return json({ message: body.messages.at(-1)?.role === 'tool'
        ? { content: 'DONE' }
        : { content: 'calling tools', tool_calls: planned }, done: true });
    }
    if (url === 'https://effect.invalid/send') {
      effects++;
      return json({ sent: true });
    }
    throw new Error('Unmocked network forbidden: ' + url);
  };
  await saveSpec({ apiVersion: API_VERSION, kind: 'ModelProfile', metadata: { id: 'fixture-profile', name: 'Fixture', version: '1.0.0' },
    spec: { provider: 'ollama', model: 'fixture', endpointEnv: 'OLLAMA_BASE_URL', capabilities: ['chat', 'tools'] } });
  await saveSpec(CLOCK_TOOL_SEED);
  await saveSpec({ apiVersion: API_VERSION, kind: 'Integration', metadata: { id: 'effect-integration', name: 'Effect', version: '1.0.0' },
    spec: { type: 'http-api', baseUrl: 'https://effect.invalid' } });
  await saveSpec({ apiVersion: API_VERSION, kind: 'Tool', metadata: { id: 'effect', name: 'Effect', version: '1.0.0' },
    spec: { description: 'test effect', inputSchema: { type: 'object', properties: {}, required: [] }, permissions: ['effect:write'], execution: { adapter: 'http-call', config: { integrationId: 'effect-integration', method: 'POST', path: '/send' } } } });
  for (const [id, approval] of [['fixture-agent', []], ['approval-agent', ['clock']]] as const) {
    await saveSpec({ apiVersion: API_VERSION, kind: 'Agent', metadata: { id, name: id, version: '1.0.0' }, spec: {
      identity: { role: 'assistant', objective: 'test' }, instructions: { system: 'test' }, model: { profile: 'fixture-profile' },
      tools: [{ id: 'clock', permissions: ['clock:read'] }, { id: 'effect', permissions: ['effect:write'] }],
      security: { approvalRequired: approval }, orchestration: { mode: 'single-agent', maxIterations: 4 },
    } });
  }
});
after(() => { globalThis.fetch = oldFetch; });
async function turn(agentId: string, calls: MockCall[], operator?: import('../services/agent-runtime-store.service').ApprovalOperatorIdentity) {
  planned = calls;
  chats = [];
  const session = await createSession(agentId, operator);
  assert.equal(session.ok, true);
  if (!session.ok) throw new Error('session not created');
  const result = await runAgent(session.session.sessionId, 'perform fixture', operator);
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('run not created');
  const stored = await getSession(session.session.sessionId);
  assert.ok(stored);
  return { record: result.record, stored };
}

test('round trip preserves assistant tool call order and unique call IDs (native and generated)', async () => {
  const { record, stored } = await turn('fixture-agent', [call('clock', 'native-call'), call('clock')]);
  assert.equal(record.status, 'completed');
  assert.equal(chats.length, 2);
  assert.deepEqual(chats[1].slice(-3).map((m) => m.role), ['assistant', 'tool', 'tool']);
  assert.deepEqual(chats[1].at(-3)?.tool_calls?.map((t) => t.function.index), [0, 1]);
  assert.deepEqual(chats[1].slice(-2).map((m) => m.tool_name), ['clock', 'clock']);
  const assistant = stored.messages.find((m) => m.toolCalls);
  const toolResults = stored.messages.filter((m) => m.role === 'tool');
  assert.equal(assistant?.toolCalls?.[0].id, 'native-call');
  assert.ok(assistant?.toolCalls?.[1].id);
  assert.deepEqual(assistant?.toolCalls?.map((t) => t.id), toolResults.map((m) => m.toolCallId));
  assert.deepEqual(record.result.toolExecutions.map((t) => t.toolCallId), toolResults.map((m) => m.toolCallId));
});

test('approval anywhere in a batch prevents all effects, regardless of order', async () => {
  for (const batch of [[call('effect'), call('clock')], [call('clock'), call('effect')]]) {
    const { record, stored } = await turn('approval-agent', batch);
    assert.equal(record.status, 'requires_approval');
    assert.equal(effects, 0);
    assert.equal(chats.length, 1);
    assert.deepEqual(record.result.toolExecutions.map((t) => t.error).sort(), ['batch_blocked_for_approval', 'requires_approval']);
    assert.equal(stored.messages.filter((m) => m.role === 'tool').length, 2);
  }
});

test('duplicate IDs or oversized tool call batch fails without side effects', async () => {
  for (const batch of [[call('effect', 'duplicate'), call('effect', 'duplicate')], Array.from({length: 9}, () => call('effect'))]) {
    const { record } = await turn('fixture-agent', batch);
    assert.equal(record.status, 'failed');
    assert.match(record.errors.join(' '), /invalid_tool_call_batch/);
    assert.equal(effects, 0);
  }
});

test('history compaction preserves a complete newest turn; legacy orphan results stay stored but are not sent', () => {
  const at = new Date().toISOString();
  const old = [{ role: 'user' as const, content: 'old'.repeat(80), at }, { role: 'tool' as const, content: 'legacy', toolName: 'clock', at }];
  const recent = [{ role: 'user' as const, content: 'new', at },
    { role: 'assistant' as const, content: '', toolCalls: [{ name: 'clock', id: 'id-1', arguments: {} }], at },
    { role: 'tool' as const, content: 'result', toolName: 'clock', toolCallId: 'id-1', at }];
  assert.deepEqual(buildRuntimeConversation('system', [...old, ...recent], 100)?.map((m) => m.role), ['system', 'user', 'assistant', 'tool']);
  assert.deepEqual(buildRuntimeConversation('system', old, 400)?.map((m) => m.role), ['system', 'user']);
  assert.equal(buildRuntimeConversation('system', recent, 10), null);
  assert.equal(old.length, 2);
});

test('approval ledger binds identity and exact digest, blocks chat and async runs, records approval once without effects', async () => {
  const { decideSessionApproval, inspectSessionApproval } = await import('../services/runtime-approval.service');
  const { startAgentRun } = await import('../services/agent-runtime.service');
  const { record, stored } = await turn('approval-agent', [call('effect'), call('clock')]);
  const digest = record.result.approvalRequest?.digest;
  assert.ok(digest);
  assert.equal(record.result.approvalRequest?.executionSupported, false);
  const oldChats = chats.length;
  const inspected = await inspectSessionApproval(stored.sessionId, record.executionId);
  assert.ok(inspected.ok);
  if (!inspected.ok) return;
  assert.equal(inspected.state, 'pending');
  assert.equal(inspected.request.calls.length, 2);
  assert.deepEqual(await runAgent(stored.sessionId, 'sí, ejecuta'), { ok: false, reason: 'approval_pending' });
  assert.deepEqual(await startAgentRun(stored.sessionId, 'sí'), { ok: false, reason: 'approval_pending' });
  const unrelated = await createSession('fixture-agent');
  assert.ok(unrelated.ok);
  if (!unrelated.ok) return;
  assert.deepEqual(await decideSessionApproval(unrelated.session.sessionId, record.executionId, digest, 'approve'), { ok: false, reason: 'approval_not_found', executed: false });
  assert.deepEqual(await decideSessionApproval(stored.sessionId, record.executionId, '0'.repeat(64), 'approve'), { ok: false, reason: 'approval_batch_changed', executed: false });
  assert.deepEqual(await decideSessionApproval(stored.sessionId, record.executionId, digest, 'approve'), { ok: false, reason: 'approval_resume_unavailable', recorded: true, executed: false });
  assert.deepEqual(await decideSessionApproval(stored.sessionId, record.executionId, digest, 'approve'), { ok: false, reason: 'approval_already_decided', executed: false });
  assert.deepEqual(await runAgent(stored.sessionId, 'continuar'), { ok: false, reason: 'approval_pending' });
  assert.equal(chats.length, oldChats);
  assert.equal(effects, 0);
  assert.deepEqual(await decideSessionApproval(stored.sessionId, record.executionId, digest, 'deny'), { ok: true, state: 'denied', executed: false });
  assert.deepEqual(await decideSessionApproval(stored.sessionId, record.executionId, digest, 'approve'), { ok: false, reason: 'approval_already_decided', executed: false });
  planned = [];
  const newTurn = await runAgent(stored.sessionId, 'new independent question');
  assert.ok(newTurn.ok);
  if (newTurn.ok) assert.equal(newTurn.record.status, 'completed');
});

test('tampering with persisted call arguments cannot be approved, even with originally correct digest', async () => {
  const { decideSessionApproval } = await import('../services/runtime-approval.service');
  const { saveSession } = await import('../services/agent-runtime-store.service');
  const { record, stored } = await turn('approval-agent', [call('clock')]);
  const digest = record.result.approvalRequest?.digest;
  assert.ok(digest);
  const assistant = stored.messages.find((m) => m.role === 'assistant' && m.toolCalls?.length);
  assert.ok(assistant?.toolCalls?.length);
  assistant.toolCalls[0].arguments = { altered: true };
  await saveSession(stored);
  assert.deepEqual(await decideSessionApproval(stored.sessionId, record.executionId, digest, 'approve'), { ok: false, reason: 'approval_batch_changed', executed: false });
  const blocked = await runAgent(stored.sessionId, 'continue');
  assert.deepEqual(blocked, { ok: false, reason: 'approval_batch_changed' });
  assert.equal(effects, 0);
});

test('one session execution lock rejects competing runs; no model call or implicit approval', async () => {
  const { acquireSessionExecutionLock, decideSessionApproval } = await import('../services/runtime-approval.service');
  const { startAgentRun } = await import('../services/agent-runtime.service');
  const { record, stored } = await turn('approval-agent', [call('clock')]);
  const digest = record.result.approvalRequest?.digest;
  assert.ok(digest);
  const release = await acquireSessionExecutionLock(stored.sessionId);
  assert.ok(release);
  const beforeChats = chats.length;
  try {
    assert.equal(await acquireSessionExecutionLock(stored.sessionId), null);
    assert.deepEqual(await runAgent(stored.sessionId, 'execute'), { ok: false, reason: 'session_busy' });
    assert.deepEqual(await startAgentRun(stored.sessionId, 'execute'), { ok: false, reason: 'session_busy' });
    assert.deepEqual(await decideSessionApproval(stored.sessionId, record.executionId, digest, 'approve'), { ok: false, reason: 'session_busy', executed: false });
  } finally { await release(); }
  assert.equal(chats.length, beforeChats);
});

test('uncertain effect stops remaining tool batch and blocks later turns even after a new tool call ID', async () => {
  const { record, stored } = await turn('fixture-agent', [call('effect'), call('clock')]);
  assert.equal(record.status, 'failed');
  assert.deepEqual(record.result.toolExecutions.map(t => t.error), ['effect_uncertain', 'batch_blocked_for_uncertain_effect']);
  assert.match(record.errors.join(' '), /effect_reconciliation_required/);
  assert.deepEqual(await runAgent(stored.sessionId, 'retry'), { ok: false, reason: 'effect_reconciliation_required' });
  assert.equal(chats.length, 1);
});

async function waitWorkflow(id: string) {
  const { loadWorkflowRun } = await import('../services/workflow-store.service');
  for (let i = 0; i < 200; i++) {
    const run = await loadWorkflowRun(id);
    if (run && !['running','cancelling'].includes(run.status)) {
      // The persisted terminal record may be observed before lock release.
      await new Promise(resolve => setTimeout(resolve, 10));
      return run;
    }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('workflow fixture timeout');
}
async function workflowFixture(id: string, agentSpecId: string) {
  await saveSpec({ apiVersion: API_VERSION, kind: 'Workflow', metadata: { id, name: id, version: '1.0.0' },
    spec: { start: 'node-1', nodes: [{ id: 'node-1', type: 'agent', agentSpecId, input: '{{input}}', retries: 3 }] } });
  const { startWorkflowRun } = await import('../services/workflow-runtime.service');
  const started = await startWorkflowRun(id, 'test');
  assert.ok(started.ok);
  if (!started.ok) throw new Error('fixture workflow failed to start');
  return waitWorkflow(started.workflowRunId);
}
test('workflow with approval-required node never retries or restarts the pending batch', async () => {
  const { resumeWorkflowRun } = await import('../services/workflow-runtime.service');
  planned = [call('clock')];
  chats = [];
  const run = await workflowFixture('wf-approval-fence', 'approval-agent');
  assert.equal(run.status, 'failed');
  assert.equal(run.steps['node-1'].attempts, 1);
  assert.equal(run.steps['node-1'].retryBlocked, 'approval_required');
  assert.ok(run.steps['node-1'].agentSessionId);
  assert.ok(run.steps['node-1'].agentExecutionId);
  assert.deepEqual(await resumeWorkflowRun(run.workflowRunId), { ok: false, reason: 'workflow_approval_required' });
  assert.equal(chats.length, 1);
});
test('workflow with uncertain effect or node timeout never retries; late model cannot authorize resume', async () => {
  const { resumeWorkflowRun } = await import('../services/workflow-runtime.service');
  planned = [call('effect')];
  chats = [];
  const effect = await workflowFixture('wf-uncertain-fence', 'fixture-agent');
  assert.equal(effect.steps['node-1'].attempts, 1);
  assert.equal(effect.steps['node-1'].retryBlocked, 'effect_uncertain');
  assert.deepEqual(await resumeWorkflowRun(effect.workflowRunId), { ok: false, reason: 'workflow_effect_reconciliation_required' });
  assert.equal(chats.length, 1);
  const prior = process.env.WORKFLOW_NODE_TIMEOUT_MS;
  process.env.WORKFLOW_NODE_TIMEOUT_MS = '45';
  planned = [];
  chats = [];
  providerDelayMs = 150;
  const aborts = providerAbortCount;
  try {
    const timedOut = await workflowFixture('wf-timeout-fence', 'fixture-agent');
    assert.equal(timedOut.steps['node-1'].attempts, 1);
    assert.equal(timedOut.steps['node-1'].retryBlocked, 'node_execution_uncertain');
    assert.deepEqual(await resumeWorkflowRun(timedOut.workflowRunId), { ok: false, reason: 'workflow_effect_reconciliation_required' });
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(chats.length, 1);
    assert.equal(providerAbortCount, aborts + 1);
    assert.deepEqual(await resumeWorkflowRun(timedOut.workflowRunId), { ok: false, reason: 'workflow_effect_reconciliation_required' });
  } finally {
    providerDelayMs = 0;
    if (prior === undefined) delete process.env.WORKFLOW_NODE_TIMEOUT_MS; else process.env.WORKFLOW_NODE_TIMEOUT_MS = prior;
  }
});

async function fixtureApprovalOperator() {
  const { authenticateApprovalOperator } = await import('../services/approval-operator.service');
  process.env.UIEP_APPROVAL_OPERATOR_ID = 'fixture-operator';
  process.env.UIEP_APPROVAL_OPERATOR_TOKEN = fixtures.operatorBearer;
  const operator = authenticateApprovalOperator(process.env.UIEP_APPROVAL_OPERATOR_TOKEN);
  assert.ok(operator);
  return operator;
}
test('exact authenticated read-only batch actually executes once, persists correlated outputs, never calls model on approval', async () => {
  const operator = await fixtureApprovalOperator();
  const { decideSessionApproval, inspectSessionApproval } = await import('../services/runtime-approval.service');
  const { loadRun } = await import('../services/agent-runtime-store.service');
  const { record, stored } = await turn('approval-agent', [call('clock', 'first'), call('clock', 'second')], operator);
  const digest = record.result.approvalRequest?.digest;
  assert.ok(digest);
  assert.equal(record.result.approvalRequest?.executionSupported, true);
  assert.deepEqual(await decideSessionApproval(stored.sessionId, record.executionId, digest, 'approve'), { ok: false, reason: 'approval_operator_mismatch', executed: false });
  assert.deepEqual(await decideSessionApproval(stored.sessionId, record.executionId, digest, 'approve', { ...operator, fingerprint: 'wrong' }), { ok: false, reason: 'approval_operator_mismatch', executed: false });
  assert.deepEqual(await runAgent(stored.sessionId, 'execute without operator'), { ok: false, reason: 'approval_operator_mismatch' });
  assert.equal((await inspectSessionApproval(stored.sessionId, record.executionId, operator)).ok, true);
  const decisions = await Promise.all([
    decideSessionApproval(stored.sessionId, record.executionId, digest, 'approve', operator),
    decideSessionApproval(stored.sessionId, record.executionId, digest, 'approve', operator),
  ]);
  assert.equal(decisions.filter(d => d.ok && d.executed).length, 1);
  const execution = decisions.find(d => d.ok && d.executed);
  assert.ok(execution && execution.ok && execution.executed);
  assert.equal(execution.state, 'readonly_batch_completed_no_agent_resume');
  assert.deepEqual(execution.results.map(r => r.callId), ['first', 'second']);
  assert.ok(execution.results.every(r => typeof r.result.epochMs === 'number'));
  assert.equal(chats.length, 1, 'approval does not call the model again');
  const storedRun = await loadRun(record.executionId);
  assert.equal(storedRun?.result.approvalExecution?.status, 'readonly_batch_completed_no_agent_resume');
  const sessionAfter = await getSession(stored.sessionId);
  assert.deepEqual(sessionAfter?.messages.slice(-2).map(m => JSON.parse(m.content).ok), [true,true]);
  const inspected = await inspectSessionApproval(stored.sessionId, record.executionId, operator);
  assert.ok(inspected.ok);
  if (inspected.ok) assert.equal(inspected.state, 'readonly_batch_completed_no_agent_resume');
  assert.deepEqual(await decideSessionApproval(stored.sessionId, record.executionId, digest, 'approve', operator), { ok: false, reason: 'approval_already_decided', executed: false });
  planned = [];
  const next = await runAgent(stored.sessionId, 'new independent question', operator);
  assert.ok(next.ok && next.record.status === 'completed');
});
test('changed ToolSpec, even a pure adapter, invalidates the historical approval snapshot', async () => {
  const operator = await fixtureApprovalOperator();
  const tool = { ...CLOCK_TOOL_SEED, metadata: { ...CLOCK_TOOL_SEED.metadata, id: 'snapshot-clock', name: 'Snapshot clock' } };
  await saveSpec(tool);
  await saveSpec({ apiVersion: API_VERSION, kind: 'Agent', metadata: { id: 'snapshot-agent', name: 'Snapshot agent', version: '1.0.0' }, spec: {
    identity: { role: 'assistant', objective: 'test' }, instructions: { system: 'test' }, model: { profile: 'fixture-profile' },
    tools: [{ id: 'snapshot-clock', permissions: ['clock:read'] }], security: { approvalRequired: ['snapshot-clock'] }, orchestration: { mode: 'single-agent', maxIterations: 4 },
  } });
  const { record, stored } = await turn('snapshot-agent', [call('snapshot-clock')], operator);
  const digest = record.result.approvalRequest?.digest;
  assert.ok(digest);
  assert.equal(record.result.approvalRequest?.executionSupported, true);
  await saveSpec({ ...tool, metadata: { ...tool.metadata, version: '2.0.0' } });
  const { decideSessionApproval } = await import('../services/runtime-approval.service');
  assert.deepEqual(await decideSessionApproval(stored.sessionId, record.executionId, digest, 'approve', operator), { ok: false, reason: 'approval_snapshot_changed', executed: false });
  assert.equal(chats.length, 1);
});
test('mixed effectful batch remains fail-closed even for the bound operator; no model/new effects', async () => {
  const operator = await fixtureApprovalOperator();
  const { record, stored } = await turn('approval-agent', [call('clock'), call('effect')], operator);
  const digest = record.result.approvalRequest?.digest;
  assert.ok(digest);
  assert.equal(record.result.approvalRequest?.executionSupported, false);
  assert.equal(record.result.approvalRequest?.blockingReason, 'approval_batch_not_pure_readonly');
  const { decideSessionApproval } = await import('../services/runtime-approval.service');
  assert.deepEqual(await decideSessionApproval(stored.sessionId, record.executionId, digest, 'approve', operator), { ok: false, reason: 'approval_resume_unavailable', recorded: true, executed: false });
  assert.equal(chats.length, 1);
  assert.equal(effects, 0);
});

async function waitForChat() {
  for (let i = 0; i < 200; i++) {
    if (chats.length) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('model never dispatched');
}
test('cancel active async run aborts in-flight gateway, does not call tool or model again, releases global slot', async () => {
  const { startAgentRun, cancelActiveAgentRun } = await import('../services/agent-runtime.service');
  const { loadRun } = await import('../services/agent-runtime-store.service');
  const { globalSlots } = await import('../services/reliability.service');
  const session = await createSession('fixture-agent');
  assert.ok(session.ok);
  if (!session.ok) return;
  const beforeSlots = globalSlots().agentRunsInFlight;
  planned = [call('effect')];
  chats = [];
  providerDelayMs = 250;
  const beforeAborts = providerAbortCount;
  try {
    const started = await startAgentRun(session.session.sessionId, 'cancel me');
    assert.ok(started.ok);
    if (!started.ok) return;
    await waitForChat();
    assert.deepEqual(await cancelActiveAgentRun(started.executionId), { ok: true });
    let record;
    for (let i = 0; i < 200; i++) {
      record = await loadRun(started.executionId);
      if (record?.status === 'cancelled' && globalSlots().agentRunsInFlight === beforeSlots) break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(record?.status, 'cancelled');
    assert.equal(globalSlots().agentRunsInFlight, beforeSlots);
    assert.equal(providerAbortCount, beforeAborts + 1);
    assert.equal(chats.length, 1);
    assert.equal(record?.result.toolExecutions.length, 0);
    assert.equal(effects, 0);
    assert.deepEqual(await cancelActiveAgentRun(started.executionId), { ok: false, reason: 'run_not_active' });
  } finally { providerDelayMs = 0; }
});
test('late response from cancellation-ignoring provider cannot dispatch tools', async () => {
  const session = await createSession('fixture-agent');
  assert.ok(session.ok);
  if (!session.ok) return;
  const controller = new AbortController();
  chats = [];
  planned = [call('effect')];
  ignoreProviderAbort = true;
  providerDelayMs = 80;
  try {
    const task = runAgent(session.session.sessionId, 'cancel late result', undefined, controller.signal);
    await waitForChat();
    controller.abort();
    const result = await task;
    assert.ok(result.ok);
    if (result.ok) {
      assert.equal(result.record.status, 'cancelled');
      assert.equal(result.record.result.toolExecutions.length, 0);
    }
    assert.equal(chats.length, 1);
    assert.equal(effects, 0);
  } finally { ignoreProviderAbort = false; providerDelayMs = 0; }
});
test('manual workflow cancellation during node aborts gateway, never retries or resumes interrupted attempt', async () => {
  const { startWorkflowRun, cancelWorkflowRun, resumeWorkflowRun } = await import('../services/workflow-runtime.service');
  await saveSpec({ apiVersion: API_VERSION, kind: 'Workflow', metadata: { id: 'wf-cancel-inflight', name: 'Cancel fixture', version: '1.0.0' },
    spec: { start: 'node-1', nodes: [{ id: 'node-1', type: 'agent', agentSpecId: 'fixture-agent', input: '{{input}}', retries: 3 }] } });
  chats = [];
  planned = [call('effect')];
  providerDelayMs = 250;
  const beforeAborts = providerAbortCount;
  try {
    const started = await startWorkflowRun('wf-cancel-inflight', 'cancel me');
    assert.ok(started.ok);
    if (!started.ok) return;
    await waitForChat();
    assert.deepEqual(await cancelWorkflowRun(started.workflowRunId), { ok: true });
    const run = await waitWorkflow(started.workflowRunId);
    assert.equal(run.status, 'cancelled');
    assert.equal(run.steps['node-1'].attempts, 1);
    assert.equal(run.steps['node-1'].status, 'cancelled');
    assert.equal(providerAbortCount, beforeAborts + 1);
    assert.equal(chats.length, 1);
    assert.deepEqual(await resumeWorkflowRun(run.workflowRunId), { ok: false, reason: 'workflow_effect_reconciliation_required' });
  } finally { providerDelayMs = 0; }
});
