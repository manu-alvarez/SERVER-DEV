import { mkdir, mkdtemp, open, readFile, readdir, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { WorkflowRunRecord } from './workflow-store.service';

const safeId = (id: string) => /^[a-z0-9-]{1,80}$/.test(id);
const root = (runId: string) => path.join(process.env.DATA_DIR || path.join(process.cwd(), 'data'), 'runtime', 'workflow-safety', runId);
type Outcome = 'safe_no_effects' | 'completed' | 'approval_required' | 'effect_uncertain' | 'node_execution_uncertain';
async function put(file: string, value: unknown): Promise<void> {
  const fd = await open(file, 'wx', 0o600);
  try { await fd.writeFile(JSON.stringify(value)); await fd.sync(); } finally { await fd.close(); }
}
export async function acquireWorkflowExecution(runId: string): Promise<(() => Promise<void>) | null> {
  if (!safeId(runId)) return null;
  try {
    await mkdir(root(runId), { recursive: true, mode: 0o700 });
    const lock = path.join(root(runId), 'execution.lock');
    await mkdir(lock, { mode: 0o700 });
    return async () => { await rmdir(lock).catch(() => undefined); };
  } catch { return null; }
}
/** Independent receipts survive stale workflow records and process crashes. */
export async function reserveWorkflowAttempt(runId: string, nodeId: string): Promise<((outcome: Outcome) => Promise<void>) | null> {
  if (!safeId(runId) || !safeId(nodeId)) return null;
  try {
    const nodeDir = path.join(root(runId), 'node-' + nodeId);
    await mkdir(nodeDir, { recursive: true, mode: 0o700 });
    const attemptDir = await mkdtemp(path.join(nodeDir, 'attempt-'));
    await put(path.join(attemptDir, 'reserved.json'), { runId, nodeId, at: new Date().toISOString() });
    return async (outcome) => { await put(path.join(attemptDir, 'outcome.json'), { outcome }); };
  } catch { return null; }
}
export async function workflowResumeBlock(run: WorkflowRunRecord): Promise<string | null> {
  if (!safeId(run.workflowRunId)) return 'workflow_retry_evidence_missing';
  for (const step of Object.values(run.steps)) {
    if (step.type !== 'agent' || step.status === 'completed') continue;
    if (!safeId(step.nodeId)) return 'workflow_retry_evidence_missing';
    const nodeDir = path.join(root(run.workflowRunId), 'node-' + step.nodeId);
    let attempts: string[];
    try { attempts = (await readdir(nodeDir)).filter(d => d.startsWith('attempt-')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || step.attempts > 0) return 'workflow_retry_evidence_missing';
      continue;
    }
    if (!attempts.length && step.attempts > 0) return 'workflow_retry_evidence_missing';
    // Every non-completed attempt must positively prove it had no effects.
    for (const attempt of attempts) {
      try {
        const reservation = JSON.parse(await readFile(path.join(nodeDir, attempt, 'reserved.json'), 'utf8'));
        const outcome = JSON.parse(await readFile(path.join(nodeDir, attempt, 'outcome.json'), 'utf8'));
        if (reservation.runId !== run.workflowRunId || reservation.nodeId !== step.nodeId) return 'workflow_retry_evidence_missing';
        if (outcome.outcome !== 'safe_no_effects') return outcome.outcome === 'approval_required' ? 'workflow_approval_required' : 'workflow_effect_reconciliation_required';
      } catch { return 'workflow_effect_reconciliation_required'; }
    }
  }
  return null;
}

/** Cancellation is independent of competing branch writes to a workflow record. */
export async function requestWorkflowCancellation(runId: string): Promise<boolean> {
  if (!safeId(runId)) return false;
  try {
    await mkdir(root(runId), { recursive: true, mode: 0o700 });
    try { await put(path.join(root(runId), 'cancel.json'), { requestedAt: new Date().toISOString() }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    return true;
  } catch { return false; }
}
export async function hasWorkflowCancellation(runId: string): Promise<boolean> {
  if (!safeId(runId)) return true;
  try { await readFile(path.join(root(runId), 'cancel.json')); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
}
export async function clearWorkflowCancellation(runId: string): Promise<boolean> {
  if (!safeId(runId)) return false;
  try { await unlink(path.join(root(runId), 'cancel.json')); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
}
