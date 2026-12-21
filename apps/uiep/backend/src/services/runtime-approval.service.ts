import { mkdir, open, readFile, rmdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { AgentSpecV1Schema, validateToolInput, type ToolSpecV1 } from '@uiep/agent-spec';
import { getLatestSpec } from './spec-registry.service';
import { getToolSpec, validateToolArguments, type ToolExecutionResult } from './tool-registry.service';
import { sameApprovalOperator } from './approval-operator.service';
import { effectLedgerState } from './effect-ledger.service';
import { loadRun, loadSession, saveRun, saveSession, type ApprovalOperatorIdentity, type AgentRunRecord, type AgentSessionRecord } from './agent-runtime-store.service';

type BatchCall = { id: string; name: string; arguments: unknown };
export type ApprovalRequest = {
  version: 1;
  sessionId: string;
  executionId: string;
  agentSpecId: string;
  iteration: number;
  calls: BatchCall[];
  agentSpecHash: string;
  profileHash: string;
  readOnly?: { operator: ApprovalOperatorIdentity; tools: ToolSpecV1[] };
  blockingReason?: string;
  digest: string;
  createdAt: string;
};
type ApprovalDecision = { sessionId: string; executionId: string; digest: string; decision: 'approval_recorded_no_execution' | 'denied' | 'readonly_claimed'; operator?: ApprovalOperatorIdentity; at: string };
type ReadOnlyResult = { digest: string; results: Array<{ callId: string; name: string; result: Record<string, unknown> }>; resultDigest: string };
type ReadResult<T> = { state: 'missing' } | { state: 'present'; value: T } | { state: 'invalid' };
const safeSessionId = (id: string) => /^ses-[a-z0-9-]{3,76}$/.test(id);
const safeExecutionId = (id: string) => /^run-[a-f0-9]{12}$/.test(id);
const root = () => path.join(process.env.DATA_DIR || path.join(process.cwd(), 'data'), 'runtime', 'approval-ledger');
const sessionDir = (id: string) => path.join(root(), id);
const requestFile = (sessionId: string, executionId: string) => path.join(sessionDir(sessionId), executionId + '.request.json');
const approvalFile = (sessionId: string, executionId: string) => path.join(sessionDir(sessionId), executionId + '.approve.json');
const resultFile = (sessionId: string, executionId: string) => path.join(sessionDir(sessionId), executionId + '.readonly-result.json');
const commitFile = (sessionId: string, executionId: string) => path.join(sessionDir(sessionId), executionId + '.readonly-commit.json');
const denialFile = (sessionId: string, executionId: string) => path.join(sessionDir(sessionId), executionId + '.deny.json');
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function requestDigest(request: Omit<ApprovalRequest, 'digest' | 'createdAt'>): string {
  return hash({
    version: request.version, sessionId: request.sessionId, executionId: request.executionId,
    agentSpecId: request.agentSpecId, iteration: request.iteration, calls: request.calls,
    agentSpecHash: request.agentSpecHash, profileHash: request.profileHash,
    ...(request.readOnly ? { readOnly: request.readOnly } : {}),
    ...(request.blockingReason ? { blockingReason: request.blockingReason } : {}),
  });
}
async function readImmutable<T>(file: string): Promise<ReadResult<T>> {
  try {
    return { state: 'present', value: JSON.parse(await readFile(file, 'utf8')) as T };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { state: 'missing' } : { state: 'invalid' };
  }
}
async function writeImmutable(file: string, value: unknown): Promise<void> {
  const descriptor = await open(file, 'wx', 0o600);
  try {
    await descriptor.writeFile(JSON.stringify(value, null, 2), 'utf8');
    await descriptor.sync();
  } finally { await descriptor.close(); }
}

/** Exclusive, cross-process session execution lock. A process crash leaves a
 * stale lock on purpose: never automatically release a potentially in-flight
 * effect. Operator reconciliation is required before unlocking. */
export async function acquireSessionExecutionLock(sessionId: string): Promise<(() => Promise<void>) | null> {
  if (!safeSessionId(sessionId)) return null;
  try {
    await mkdir(sessionDir(sessionId), { recursive: true, mode: 0o700 });
    const lock = path.join(sessionDir(sessionId), 'execution.lock');
    await mkdir(lock, { mode: 0o700 });
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      // Do not turn a successfully executed effect into a retryable exception;
      // if release fails the stale lock itself remains fail-closed.
      await rmdir(lock).catch(() => undefined);
    };
  } catch { return null; }
}

/** Only audited built-ins with no effects, no network/credential access and no
 * dynamic dispatch qualify. Every call, including siblings, is validated. */
async function snapshotReadOnly(run: AgentRunRecord, calls: BatchCall[], session?: AgentSessionRecord): Promise<{ tools: ToolSpecV1[] } | { reason: string }> {
  if (!session?.approvalOperator) return { reason: 'approval_operator_identity_required' };
  if (await effectLedgerState(run.executionId) !== 'none') return { reason: 'prior_effects_require_reconciliation' };
  const agent = AgentSpecV1Schema.safeParse(run.agentSpec);
  if (!agent.success) return { reason: 'approval_agent_snapshot_invalid' };
  const tools: ToolSpecV1[] = [];
  for (const call of calls) {
    const entry = agent.data.spec.tools.find(t => t.id === call.name);
    const tool = await getToolSpec(call.name);
    if (!entry || !tool || !['clock', 'runtime-info'].includes(tool.spec.execution.adapter)) return { reason: 'approval_batch_not_pure_readonly' };
    const granted = entry.permissions ?? [];
    if (!(tool.spec.permissions ?? []).every(p => granted.includes(p) || granted.includes('*')) ||
        !validateToolInput(tool.spec.inputSchema, call.arguments).ok) return { reason: 'approval_tool_not_authorized' };
    tools.push(tool);
  }
  return { tools };
}

export async function persistApprovalRequest(run: AgentRunRecord, calls: BatchCall[], iteration: number, session?: AgentSessionRecord): Promise<ApprovalRequest> {
  if (!safeSessionId(run.sessionId) || !safeExecutionId(run.executionId)) throw new Error('approval_identity_invalid');
  const snapshot = await snapshotReadOnly(run, calls, session);
  const immutable = {
    version: 1 as const, sessionId: run.sessionId, executionId: run.executionId,
    agentSpecId: run.agentSpecId, iteration, calls: JSON.parse(JSON.stringify(calls)) as BatchCall[],
    agentSpecHash: hash(run.agentSpec), profileHash: hash(run.profileUsed),
    ...('tools' in snapshot && session?.approvalOperator ? { readOnly: { operator: session.approvalOperator, tools: snapshot.tools } } : { blockingReason: 'reason' in snapshot ? snapshot.reason : 'approval_operator_identity_required' }),
  };
  const request: ApprovalRequest = { ...immutable, digest: requestDigest(immutable), createdAt: new Date().toISOString() };
  await mkdir(sessionDir(run.sessionId), { recursive: true, mode: 0o700 });
  await writeImmutable(requestFile(run.sessionId, run.executionId), request);
  return request;
}
type Inspection = { ok: true; request: ApprovalRequest; state: 'pending' | 'approval_recorded_no_execution' | 'denied' | 'readonly_batch_completed_no_agent_resume' | 'readonly_execution_uncertain'; readonlyResult?: ReadOnlyResult } |
  { ok: false; reason: string };
function sameIdentity(value: ApprovalDecision, request: ApprovalRequest): boolean {
  return value?.sessionId === request.sessionId && value.executionId === request.executionId && value.digest === request.digest;
}
async function inspectApproval(session: AgentSessionRecord, run: AgentRunRecord): Promise<Inspection> {
  if (run.sessionId !== session.sessionId || run.agentSpecId !== session.agentSpecId || !session.runExecutionIds.includes(run.executionId) ||
      !safeSessionId(session.sessionId) || !safeExecutionId(run.executionId)) return { ok: false, reason: 'approval_not_found' };
  const loaded = await readImmutable<ApprovalRequest>(requestFile(session.sessionId, run.executionId));
  if (loaded.state !== 'present') return { ok: false, reason: loaded.state === 'missing' ? 'approval_legacy_unresumable' : 'approval_ledger_invalid' };
  const request = loaded.value;
  try {
    if (request.version !== 1 || request.sessionId !== session.sessionId || request.executionId !== run.executionId ||
        request.agentSpecId !== run.agentSpecId || request.agentSpecHash !== hash(run.agentSpec) || request.profileHash !== hash(run.profileUsed) ||
        request.digest !== requestDigest(request) || run.result.approvalRequest?.digest !== request.digest ||
        run.result.iterations !== request.iteration) return { ok: false, reason: 'approval_batch_changed' };
    // Only the most recent pending turn can be decided. Later history must
    // never implicitly adopt a previously proposed operation.
    if (session.runExecutionIds.at(-1) !== run.executionId) return { ok: false, reason: 'approval_stale_session' };
    const assistant = [...session.messages].reverse().find((m) => m.role === 'assistant' && m.toolCalls?.length);
    if (!assistant?.toolCalls || hash(assistant.toolCalls) !== hash(request.calls)) return { ok: false, reason: 'approval_batch_changed' };
  } catch { return { ok: false, reason: 'approval_ledger_invalid' }; }
  const approved = await readImmutable<ApprovalDecision>(approvalFile(session.sessionId, run.executionId));
  const denied = await readImmutable<ApprovalDecision>(denialFile(session.sessionId, run.executionId));
  if (approved.state === 'invalid' || denied.state === 'invalid') return { ok: false, reason: 'approval_ledger_invalid' };
  if (approved.state === 'present' && (!sameIdentity(approved.value, request) || !['approval_recorded_no_execution', 'readonly_claimed'].includes(approved.value.decision))) return { ok: false, reason: 'approval_ledger_invalid' };
  if (denied.state === 'present' && (!sameIdentity(denied.value, request) || denied.value.decision !== 'denied')) return { ok: false, reason: 'approval_ledger_invalid' };
  if (request.readOnly && (!session.approvalOperator || !sameApprovalOperator(session.approvalOperator, request.readOnly.operator))) return { ok: false, reason: 'approval_batch_changed' };
  if (approved.state === 'present' && approved.value.decision === 'readonly_claimed') {
    if (denied.state === 'present' || !request.readOnly || !approved.value.operator || !sameApprovalOperator(request.readOnly.operator, approved.value.operator)) return { ok: false, reason: 'approval_ledger_invalid' };
    const outcome = await readImmutable<ReadOnlyResult>(resultFile(session.sessionId, run.executionId));
    const commit = await readImmutable<{ digest: string; resultDigest: string }>(commitFile(session.sessionId, run.executionId));
    if (outcome.state !== 'present' || commit.state !== 'present') return { ok: true, request, state: 'readonly_execution_uncertain' };
    try {
      const result = outcome.value;
      if (result.digest !== request.digest || result.resultDigest !== hash(result.results) || commit.value.digest !== request.digest ||
          commit.value.resultDigest !== result.resultDigest || run.result.approvalExecution?.resultDigest !== result.resultDigest ||
          result.results.length !== request.calls.length) return { ok: false, reason: 'approval_ledger_invalid' };
      const last = session.messages.slice(-result.results.length);
      if (!result.results.every((entry, i) => entry.callId === request.calls[i].id && last[i]?.role === 'tool' &&
          last[i].toolCallId === entry.callId && last[i].toolName === entry.name &&
          hash(JSON.parse(last[i].content)) === hash({ ok: true, result: entry.result }))) return { ok: false, reason: 'approval_batch_changed' };
      return { ok: true, request, state: 'readonly_batch_completed_no_agent_resume', readonlyResult: result };
    } catch { return { ok: false, reason: 'approval_ledger_invalid' }; }
  }
  return { ok: true, request, state: denied.state === 'present' ? 'denied' : approved.state === 'present' ? 'approval_recorded_no_execution' : 'pending' };
}

export async function inspectSessionApproval(sessionId: string, executionId: string, operator?: ApprovalOperatorIdentity): Promise<Inspection> {
  if (!safeSessionId(sessionId) || !safeExecutionId(executionId)) return { ok: false, reason: 'approval_not_found' };
  const [session, run] = await Promise.all([loadSession(sessionId), loadRun(executionId)]);
  if (!session || !run || run.status !== 'requires_approval') return { ok: false, reason: 'approval_not_found' };
  if (!sameApprovalOperator(session.approvalOperator, operator)) return { ok: false, reason: 'approval_operator_mismatch' };
  return inspectApproval(session, run);
}

/** New chat input never acts as approval. A lost or corrupted ledger cannot
 * unblock an old requires_approval turn. Explicit rejection or a committed
 * verified read-only result frees it for a new independent turn; another session makes
 * no change to the original blocked run. */
export async function sessionApprovalBlock(session: AgentSessionRecord): Promise<string | null> {
  const latest = session.runExecutionIds.at(-1);
  if (!latest) return null;
  const run = await loadRun(latest);
  if (!run) return 'approval_state_unavailable';
  if (run.status !== 'requires_approval') return null;
  const inspected = await inspectApproval(session, run);
  if (!inspected.ok) return inspected.reason;
  return inspected.state === 'denied' || inspected.state === 'readonly_batch_completed_no_agent_resume' ? null : 'approval_pending';
}
export type DecisionResult = { ok: true; state: 'denied'; executed: false } |
  { ok: true; state: 'readonly_batch_completed_no_agent_resume'; executed: true; results: ReadOnlyResult['results'] } |
  { ok: false; reason: string; recorded?: boolean; executed: false };

/** An approval may dispatch ONLY the exact local pure batch bound to the
 * separate operator credential. Other approvals remain recorded without
 * execution; no decision invokes a model or resumes external effects. */
export async function decideSessionApproval(sessionId: string, executionId: string, digest: string, decision: 'approve' | 'deny', operator?: ApprovalOperatorIdentity): Promise<DecisionResult> {
  if (!safeSessionId(sessionId) || !safeExecutionId(executionId) || !/^[a-f0-9]{64}$/.test(digest) || !['approve','deny'].includes(decision)) return { ok: false, reason: 'approval_request_invalid', executed: false };
  if (!(await loadSession(sessionId))) return { ok: false, reason: 'approval_not_found', executed: false };
  const release = await acquireSessionExecutionLock(sessionId);
  if (!release) return { ok: false, reason: 'session_busy', executed: false };
  try {
    const inspected = await inspectSessionApproval(sessionId, executionId, operator);
    if (!inspected.ok) return { ok: false, reason: inspected.reason, executed: false };
    if (inspected.request.digest !== digest) return { ok: false, reason: 'approval_batch_changed', executed: false };
    if (inspected.state === 'denied' || inspected.state === 'readonly_batch_completed_no_agent_resume' || inspected.state === 'readonly_execution_uncertain' || (decision === 'approve' && inspected.state === 'approval_recorded_no_execution')) return { ok: false, reason: 'approval_already_decided', executed: false };
    if (decision === 'approve' && inspected.request.readOnly && operator) {
      const session = await loadSession(sessionId);
      const run = await loadRun(executionId);
      if (!session || !run) return { ok: false, reason: 'approval_not_found', executed: false };
      const request = inspected.request;
      const readOnly = request.readOnly!;
      const snapshot = await snapshotReadOnly(run, request.calls, session);
      const latestAgent = AgentSpecV1Schema.safeParse(await getLatestSpec(run.agentSpecId));
      if (!('tools' in snapshot) || !latestAgent.success || hash(latestAgent.data) !== request.agentSpecHash || hash(snapshot.tools) !== hash(readOnly.tools) || !sameApprovalOperator(readOnly.operator, operator)) {
        return { ok: false, reason: 'approval_snapshot_changed', executed: false };
      }
      // Before claiming, validate the original correlated blocked results
      // (not merely the assistant's calls). Corrupt history cannot dispatch.
      const last = session.messages.slice(-request.calls.length);
      const lastExecutions = run.result.toolExecutions.slice(-request.calls.length);
      try {
        if (!request.calls.every((call, i) => {
          const message = last[i];
          const execution = lastExecutions[i];
          if (message?.role !== 'tool' || message.toolCallId !== call.id || message.toolName !== call.name ||
              execution?.toolCallId !== call.id || execution.name !== call.name || execution.ok) return false;
          const payload = JSON.parse(message.content);
          return payload?.ok === false && ['requires_approval', 'batch_blocked_for_approval'].includes(payload.error) && payload.error === execution.error;
        })) return { ok: false, reason: 'approval_batch_changed', executed: false };
      } catch { return { ok: false, reason: 'approval_batch_changed', executed: false }; }
      // Exact read-only batch claim persists before running any pure adapter.
      // No model continuation, no network, no async adapters.
      await writeImmutable(approvalFile(sessionId, executionId), { sessionId, executionId, digest, decision: 'readonly_claimed', operator, at: new Date().toISOString() } satisfies ApprovalDecision);
      const results: ReadOnlyResult['results'] = [];
      for (let i = 0; i < request.calls.length; i++) {
        const call = request.calls[i];
        const tool = snapshot.tools[i];
        const output: ToolExecutionResult = validateToolArguments(tool, call.arguments);
        if (!output.ok) return { ok: false, reason: 'approval_readonly_execution_uncertain', executed: false };
        results.push({ callId: call.id, name: call.name, result: output.result });
      }
      const resultDigest = hash(results);
      await writeImmutable(resultFile(sessionId, executionId), { digest, results, resultDigest } satisfies ReadOnlyResult);
      // Replace only the matching final synthetic results, never append a
      // second tool result or replay the model turn.
      for (let i = 0; i < results.length; i++) last[i].content = JSON.stringify({ ok: true, result: results[i].result });
      run.result.toolExecutions = [
        ...run.result.toolExecutions.slice(0, -results.length),
        ...results.map(entry => ({ name: entry.name, toolCallId: entry.callId, ok: true, result: entry.result })),
      ];
      run.result.approvalExecution = { status: 'readonly_batch_completed_no_agent_resume', resultDigest };
      await saveSession(session);
      await saveRun(run);
      await writeImmutable(commitFile(sessionId, executionId), { digest, resultDigest });
      return { ok: true, state: 'readonly_batch_completed_no_agent_resume', executed: true, results };
    }
    const record: ApprovalDecision = { sessionId, executionId, digest, decision: decision === 'approve' ? 'approval_recorded_no_execution' : 'denied', ...(operator ? { operator } : {}), at: new Date().toISOString() };
    await writeImmutable(decision === 'approve' ? approvalFile(sessionId, executionId) : denialFile(sessionId, executionId), record);
    return decision === 'approve'
      ? { ok: false, reason: 'approval_resume_unavailable', recorded: true, executed: false }
      : { ok: true, state: 'denied', executed: false };
  } catch { return { ok: false, reason: 'approval_ledger_unavailable', executed: false }; }
  finally { await release(); }
}
