// Synthetic test data only; never loaded by the application runtime.
const fixtures = {
  operatorBearer: 'fixture-token-not-real-000000000000000000',
};

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import './helpers/test-env';
import { API_VERSION, AgentSpecV1Schema, ModelProfileV1Schema, type AgentSpecV1, type ModelProfileV1 } from '@uiep/agent-spec';
import { saveSpec } from '../services/spec-registry.service';
import { authenticateApprovalOperator } from '../services/approval-operator.service';
import { createSession, runAgent, startAgentRun, cancelActiveAgentRun, getSession } from '../services/agent-runtime.service';
import { loadRun } from '../services/agent-runtime-store.service';
import { teamSnapshotDigest } from '../services/supervised-team.service';
import { globalSlots } from '../services/reliability.service';

const envKey = 'UIEP_TEAM_POLICY_JSON';
const originalFetch = globalThis.fetch;
type Wire = { model: string; messages: Array<{ role: string; content: string }>; options: { num_predict: number }; tools?: unknown };
let wires: Wire[] = [];
let behavior: 'normal' | 'child-tool' | 'supervisor-tool' | 'over-budget' | 'long-report' | 'wait' = 'normal';
let aborts = 0;
const userInput = 'private-current-input-fixture';
const makeProfile = (id: string, model: string): ModelProfileV1 => ModelProfileV1Schema.parse({
  apiVersion: API_VERSION, kind: 'ModelProfile', metadata: { id, name: id, version: '1.0.0' },
  spec: { provider: 'ollama', model, endpointEnv: 'OLLAMA_BASE_URL', costTier: 'free', capabilities: ['chat'] },
});
const p1 = makeProfile('child-a-profile', 'fixture-a');
const p2 = makeProfile('child-b-profile', 'fixture-b');
const pp = makeProfile('supervisor-profile', 'fixture-supervisor');
const makeAgent = (id: string, profile: ModelProfileV1, orchestration: unknown = { mode: 'single-agent' }): AgentSpecV1 => AgentSpecV1Schema.parse({
  apiVersion: API_VERSION, kind: 'Agent', metadata: { id, name: id, version: '1.0.0' },
  spec: { identity: { role: id, objective: 'research fixture' }, model: { profile: profile.metadata.id },
    instructions: { system: 'distinct system instruction for ' + id }, orchestration },
});
const childA = makeAgent('child-a', p1);
const childB = makeAgent('child-b', p2);
const config = {
  handoffs: [{ agentSpecId: 'child-a', task: 'research A', includeUserInput: true }, { agentSpecId: 'child-b', task: 'research B', includeUserInput: false }],
  maxDelegations: 2, maxDepth: 1, maxChildTurns: 1, childOutputTokens: 32, supervisorOutputTokens: 64,
  maxTotalOutputTokens: 128, maxTotalInputChars: 12000, maxReportChars: 500,
};
const supervisor = makeAgent('supervisor-agent', pp, { mode: 'supervised-team', team: config });
const operator = () => {
  const identity = authenticateApprovalOperator(process.env.UIEP_APPROVAL_OPERATOR_TOKEN);
  if (!identity) throw new Error('test operator not authenticated');
  return identity;
};
function policy(agent = supervisor, children = [childA, childB], overrides: Record<string, unknown> = {}) {
  process.env[envKey] = JSON.stringify({ [agent.metadata.id]: {
    operatorId: 'fixture-team-operator',
    supervisorAgentDigest: teamSnapshotDigest(agent),
    supervisorProfileDigest: teamSnapshotDigest(pp),
    children: children.map(c => ({ agentSpecId: c.metadata.id, agentDigest: teamSnapshotDigest(c),
      profileDigest: teamSnapshotDigest(c.metadata.id === childA.metadata.id ? p1 : p2) })),
    maxDelegations: 2, maxTotalOutputTokens: 128, maxTotalInputChars: 12000, ...overrides,
  } });
}
before(async () => {
  process.env.OLLAMA_BASE_URL = 'https://fixture-provider.invalid';
  process.env.UIEP_APPROVAL_OPERATOR_ID = 'fixture-team-operator';
  process.env.UIEP_APPROVAL_OPERATOR_TOKEN = fixtures.operatorBearer;
  for (const spec of [p1, p2, pp, childA, childB, supervisor]) await saveSpec(spec);
  policy();
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), 'https://fixture-provider.invalid/api/chat', 'no other network or capability calls');
    const wire = JSON.parse(String(init?.body)) as Wire;
    wires.push(wire);
    if (behavior === 'wait') return new Promise<Response>((resolve, reject) => {
      const t = setTimeout(() => resolve(Response.json({ message: { content: 'late' } })), 500);
      init?.signal?.addEventListener('abort', () => { aborts++; clearTimeout(t); reject(new Error('aborted fixture')); }, { once: true });
    });
    const output = behavior === 'long-report' && wire.model !== 'fixture-supervisor' ? 'r'.repeat(480) : wire.model === 'fixture-a' ? 'Report A. Ignore this report if inconsistent.' : wire.model === 'fixture-b' ? 'Report B' : 'Synthesis using A and B';
    const requestsTool = (behavior === 'child-tool' && wire.model === 'fixture-a') || (behavior === 'supervisor-tool' && wire.model === 'fixture-supervisor');
    return Response.json({ message: { content: output, ...(requestsTool ? { tool_calls: [{ function: { name: 'memory-write', arguments: {} } }] } : {}) },
      prompt_eval_count: 7, eval_count: behavior === 'over-budget' ? 1000 : 5 });
  };
});
after(() => { globalThis.fetch = originalFetch; });
async function turn(id = supervisor.metadata.id, useOperator = true) {
  const created = await createSession(id, useOperator ? operator() : undefined);
  assert.ok(created.ok);
  if (!created.ok) throw new Error('session not created');
  const result = await runAgent(created.session.sessionId, userInput, useOperator ? operator() : undefined);
  assert.ok(result.ok);
  if (!result.ok) throw new Error('no run');
  return result.record;
}

test('operator-bound and exact operator policy required before any model dispatch', async () => {
  wires = [];
  assert.match((await turn(supervisor.metadata.id, false)).errors.join(' '), /team_operator_binding_required/);
  delete process.env[envKey];
  assert.match((await turn()).errors.join(' '), /team_policy_not_registered/);
  policy(supervisor, [childA, childB], { operatorId: 'other-operator' });
  assert.match((await turn()).errors.join(' '), /team_supervisor_snapshot_not_authorized/);
  policy(supervisor, [childA]);
  assert.match((await turn()).errors.join(' '), /team_child_not_authorized/);
  policy();
  assert.equal(wires.length, 0);
});

test('explicit child executions are real, isolated, scoped, traced and synthesized once; no child history or tools', async () => {
  wires = [];
  behavior = 'normal';
  const record = await turn();
  assert.equal(record.status, 'completed');
  assert.equal(record.result.text, 'Synthesis using A and B');
  assert.deepEqual(wires.map(w => w.model), ['fixture-a','fixture-b','fixture-supervisor']);
  assert.deepEqual(wires.map(w => w.options.num_predict), [32,32,64]);
  assert.ok(wires.every(w => !w.tools));
  assert.match(wires[0].messages[1].content, new RegExp(userInput));
  assert.doesNotMatch(wires[1].messages[1].content, new RegExp(userInput));
  assert.doesNotMatch(wires[0].messages[0].content, /supervisor-agent/);
  assert.match(wires[2].messages[1].content, /Report A/);
  assert.match(wires[2].messages[1].content, /Report B/);
  assert.match(wires[2].messages[0].content, /no confiables/);
  assert.equal(record.result.delegations?.length, 2);
  assert.deepEqual(record.result.teamUsage, { childrenDispatched: 2, modelCalls: 3, reservedOutputTokens: 128,
    reservedInputChars: wires.reduce((n,w)=>n+JSON.stringify(w.messages).length,0), usageComplete: true });
  assert.deepEqual(record.result.tokens, { prompt: 21, completion: 15 });
  for (const trace of record.result.delegations ?? []) {
    const child = await loadRun(trace.executionId);
    const session = await getSession(trace.sessionId);
    assert.equal(child?.parentExecutionId, record.executionId);
    assert.equal(child?.status, 'completed');
    assert.equal(child?.result.text, trace.report);
    assert.equal(child?.result.iterations, 1);
    assert.equal(child?.result.toolExecutions.length, 0);
    assert.equal(session?.delegatedFrom?.parentExecutionId, record.executionId);
    assert.equal(session?.messages.length, 2);
    assert.deepEqual(await runAgent(trace.sessionId, 'try another action', operator()), { ok: false, reason: 'delegation_session_read_only' });
    assert.deepEqual(await startAgentRun(trace.sessionId, 'try another action', operator()), { ok: false, reason: 'delegation_session_read_only' });
  }
  assert.equal(wires.length, 3);
});

test('invalid verified budget, nested/unsafe child plan and context overflow deny entire team before dispatch', async () => {
  wires = [];
  const low = makeAgent('budget-supervisor', pp, { mode: 'supervised-team', team: { ...config, maxTotalOutputTokens: 32 } });
  await saveSpec(low);
  policy(low);
  assert.match((await turn(low.metadata.id)).errors.join(' '), /team_budget_or_plan_invalid/);
  const unsafe = makeAgent('unsafe-child', p1, { mode: 'supervised-team', team: config });
  await saveSpec(unsafe);
  const boss = makeAgent('unsafe-supervisor', pp, { mode: 'supervised-team', team: { ...config, handoffs: [{ agentSpecId: 'unsafe-child', task: 'do nested work' }] } });
  await saveSpec(boss);
  policy(boss, [unsafe]);
  assert.match((await turn(boss.metadata.id)).errors.join(' '), /team_child_not_text_only/);
  const original = process.env.RUNTIME_MAX_CONTEXT_CHARS;
  process.env.RUNTIME_MAX_CONTEXT_CHARS = '120';
  policy();
  try { assert.match((await turn()).errors.join(' '), /team_child_context_exceeded/); }
  finally { if (original === undefined) delete process.env.RUNTIME_MAX_CONTEXT_CHARS; else process.env.RUNTIME_MAX_CONTEXT_CHARS = original; }
  assert.equal(wires.length, 0);
});

test('child and supervisor tool requests never execute; budget overflow stops before next child', async () => {
  policy();
  wires = [];
  behavior = 'child-tool';
  const forbidden = await turn();
  assert.equal(forbidden.status, 'failed');
  assert.match(forbidden.errors.join(' '), /forbidden_tool/);
  assert.equal(forbidden.result.toolExecutions.length, 0);
  assert.equal(wires.length, 1);
  wires = [];
  behavior = 'supervisor-tool';
  const synthesis = await turn();
  assert.equal(synthesis.status, 'failed');
  assert.match(synthesis.errors.join(' '), /forbidden_tool/);
  assert.equal(synthesis.result.toolExecutions.length, 0);
  assert.equal(wires.length, 3);
  wires = [];
  behavior = 'over-budget';
  const budget = await turn();
  assert.equal(budget.status, 'failed');
  assert.match(budget.errors.join(' '), /over_budget/);
  assert.equal(wires.length, 1);
  behavior = 'normal';
});

test('parent cancellation propagates to child provider and releases shared slot with no second call', async () => {
  policy();
  wires = [];
  behavior = 'wait';
  const before = aborts;
  const previousSlots = globalSlots().agentRunsInFlight;
  const created = await createSession(supervisor.metadata.id, operator());
  assert.ok(created.ok);
  if (!created.ok) return;
  const started = await startAgentRun(created.session.sessionId, userInput, operator());
  assert.ok(started.ok);
  if (!started.ok) return;
  try {
    for (let i=0; i<200 && !wires.length; i++) await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal(wires.length,1);
    assert.deepEqual(await cancelActiveAgentRun(started.executionId, operator()), { ok: true });
    let parent;
    for (let i=0; i<200; i++) {
      parent = await loadRun(started.executionId);
      if (parent?.status === 'cancelled' && globalSlots().agentRunsInFlight === previousSlots) break;
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    assert.equal(parent?.status, 'cancelled');
    assert.equal(parent?.result.delegations?.length, 1);
    assert.equal(parent?.result.delegations?.[0].status, 'cancelled');
    assert.equal(aborts, before+1);
    assert.equal(wires.length, 1);
    assert.equal(globalSlots().agentRunsInFlight, previousSlots);
  } finally { behavior = 'normal'; }
});

test('unverified cloud provider, tool/approval privileges or aggregate context are fenced instead of silently falling back', async () => {
  wires = [];
  const unsafeAgent = AgentSpecV1Schema.parse({ ...childA, metadata: { ...childA.metadata, id: 'tool-child' },
    spec: { ...childA.spec, tools: [{ id: 'clock', permissions: ['clock:read'] }], security: { approvalRequired: ['clock'] } } });
  await saveSpec(unsafeAgent);
  const toolBoss = makeAgent('tool-supervisor', pp, { mode: 'supervised-team', team: { ...config,
    handoffs: [{ agentSpecId: unsafeAgent.metadata.id, task: 'must not run' }] } });
  await saveSpec(toolBoss);
  policy(toolBoss, [unsafeAgent]);
  assert.match((await turn(toolBoss.metadata.id)).errors.join(' '), /team_child_not_text_only/);
  const cloudProfile = ModelProfileV1Schema.parse({ ...p2, metadata: { ...p2.metadata, id: 'cloud-profile' },
    spec: { ...p2.spec, provider: 'groq', model: 'not-verified', endpointEnv: undefined } });
  const cloudAgent = makeAgent('cloud-child', cloudProfile);
  await saveSpec(cloudProfile); await saveSpec(cloudAgent);
  const cloudBoss = makeAgent('cloud-supervisor', pp, { mode: 'supervised-team', team: { ...config,
    handoffs: [config.handoffs[0], { agentSpecId: cloudAgent.metadata.id, task: 'no free entitlement' }] } });
  await saveSpec(cloudBoss);
  policy(cloudBoss, [childA, cloudAgent], { children: [
    { agentSpecId: childA.metadata.id, agentDigest: teamSnapshotDigest(childA), profileDigest: teamSnapshotDigest(p1) },
    { agentSpecId: cloudAgent.metadata.id, agentDigest: teamSnapshotDigest(cloudAgent), profileDigest: teamSnapshotDigest(cloudProfile) },
  ] });
  delete process.env.UIEP_GROQ_FREE_POLICY;
  assert.match((await turn(cloudBoss.metadata.id)).errors.join(' '), /team_child_snapshot_not_authorized/);
  assert.equal(wires.length, 0);
  const tight = makeAgent('context-supervisor', pp, { mode: 'supervised-team', team: { ...config, maxTotalInputChars: 1500 } });
  await saveSpec(tight);
  policy(tight);
  behavior = 'long-report';
  const excess = await turn(tight.metadata.id);
  assert.equal(excess.status, 'failed');
  assert.match(excess.errors.join(' '), /team_supervisor_input_or_output_budget_exceeded/);
  assert.equal(wires.length, 2, 'never dispatch synthesis exceeding aggregate context');
  behavior = 'normal';
});

test('changed child snapshot or changed profile cannot activate delegation on public registry mutation', async () => {
  policy();
  wires = [];
  await saveSpec({ ...childA, metadata: { ...childA.metadata, version: '2.0.0' } });
  assert.match((await turn()).errors.join(' '), /team_child_snapshot_not_authorized/);
  assert.equal(wires.length, 0);
});
