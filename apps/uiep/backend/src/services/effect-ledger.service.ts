import { mkdir, open, readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { ToolExecutionResult, ToolContext } from './tool-registry.service';
import type { ToolSpecV1 } from '@uiep/agent-spec';

const dir = (id: string) => path.join(process.env.DATA_DIR || path.join(process.cwd(), 'data'), 'runtime', 'effects', id);
const validRun = (id: string) => /^run-[a-f0-9]{12}$/.test(id);
function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new Error('non_json_effect_value');
    return encoded;
  }
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  const record = value as Record<string, unknown>;
  return '{' + Object.keys(record).filter(k => record[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + stable(record[k])).join(',') + '}';
}
const hash = (value: unknown) => createHash('sha256').update(stable(value)).digest('hex');
async function put(file: string, value: unknown): Promise<void> {
  const fd = await open(file, 'wx', 0o600);
  try { await fd.writeFile(JSON.stringify(value), 'utf8'); await fd.sync(); }
  finally { await fd.close(); }
}
type Reservation = { key: string; executionId: string; scopeHash: string; toolId: string; createdAt: string };
type Finish = { key: string; scopeHash: string; status: 'completed' | 'uncertain'; result?: Record<string, unknown> };
async function get<T>(file: string): Promise<T | null> {
  try { return JSON.parse(await readFile(file, 'utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
const blocked = (error: string): ToolExecutionResult => ({ ok: false, error });
export function isEffectBlock(error: string): boolean {
  return ['effect_uncertain', 'effect_conflict', 'effect_ledger_unavailable', 'effect_identity_invalid', 'effect_reconciliation_required'].includes(error);
}

/** Reserve before entering a side-effect adapter. A missing completion after
 * reservation is uncertain even after a crash. Never retry it automatically.
 * Canonical arguments deduplicate equivalent JSON within one execution, not
 * unrelated operations from other users or turns. Call-ID reuse with different
 * arguments is rejected. */
export async function executeEffectOnce(tool: ToolSpecV1, args: Record<string, unknown>, ctx: ToolContext, perform: () => Promise<ToolExecutionResult>): Promise<ToolExecutionResult> {
  if (ctx.signal?.aborted) return blocked('tool_cancelled_before_dispatch');
  if (!validRun(ctx.executionId) || !/^ses-[a-z0-9-]{3,76}$/.test(ctx.sessionId) || !ctx.toolCallId) return blocked('effect_identity_invalid');
  let reservation: Reservation;
  let reservationPath: string;
  let resultPath: string;
  try {
    const key = hash({ executionId: ctx.executionId, toolId: tool.metadata.id, args });
    const scopeHash = hash({ sessionId: ctx.sessionId, agentSpecId: ctx.agentSpecId, input: ctx.input, tool, memoryEnabled: ctx.memoryEnabled });
    const folder = dir(ctx.executionId);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const callPath = path.join(folder, 'call-' + hash(ctx.toolCallId) + '.json');
    try { await put(callPath, { key, scopeHash }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const bound = await get<{ key: string; scopeHash: string }>(callPath);
      if (bound?.key !== key || bound.scopeHash !== scopeHash) return blocked('effect_conflict');
    }
    reservation = { key, executionId: ctx.executionId, scopeHash, toolId: tool.metadata.id, createdAt: new Date().toISOString() };
    reservationPath = path.join(folder, key + '.reserved.json');
    resultPath = path.join(folder, key + '.result.json');
    try { await put(reservationPath, reservation); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const prior = await get<Reservation>(reservationPath);
      if (!prior || prior.key !== key || prior.scopeHash !== scopeHash || prior.executionId !== ctx.executionId || prior.toolId !== tool.metadata.id) return blocked('effect_conflict');
      const completion = await get<Finish>(resultPath);
      if (!completion || completion.status !== 'completed') return blocked('effect_uncertain');
      if (completion.key !== key || completion.scopeHash !== scopeHash || !completion.result || Array.isArray(completion.result) || typeof completion.result !== 'object') return blocked('effect_conflict');
      return { ok: true, result: { ...completion.result, idempotentReplay: true } };
    }
  } catch { return blocked('effect_ledger_unavailable'); }
  // We intentionally classify every async-adapter failure after reservation
  // as uncertain unless its policy was rejected before entering this wrapper.
  // HTTP error codes alone never prove that a remote side effect did not happen.
  let result: ToolExecutionResult;
  try { result = ctx.signal?.aborted ? blocked('effect_uncertain') : await perform(); }
  catch { result = blocked('effect_uncertain'); }
  try {
    await put(resultPath, { key: reservation.key, scopeHash: reservation.scopeHash,
      ...(result.ok ? { status: 'completed', result: result.result } : { status: 'uncertain' }),
    });
  } catch { return blocked('effect_uncertain'); }
  return result.ok ? result : blocked('effect_uncertain');
}

/** Independent of in-memory runtime records. If durable reservation evidence
 * cannot be inspected, conservatively report uncertainty, not no effects. */
export async function effectLedgerState(executionId: string): Promise<'none' | 'attempted' | 'uncertain'> {
  if (!validRun(executionId)) return 'uncertain';
  const folder = dir(executionId);
  let files: string[];
  try { files = await readdir(folder); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'none' : 'uncertain'; }
  const reservations = files.filter(f => /^[a-f0-9]{64}\.reserved\.json$/.test(f));
  try {
    for (const file of reservations) {
      const key = file.slice(0, 64);
      const reservation = await get<Reservation>(path.join(folder, file));
      const completion = await get<Finish>(path.join(folder, key + '.result.json'));
      if (!reservation || reservation.key !== key || reservation.executionId !== executionId || !completion ||
          completion.key !== key || completion.scopeHash !== reservation.scopeHash || completion.status !== 'completed') return 'uncertain';
    }
    return reservations.length ? 'attempted' : 'none';
  } catch { return 'uncertain'; }
}

/** Migration fence for old global HTTP ledger uncertainty. Never discard such
 * records due to TTL or replay old completed results across new executions. */
export async function legacyHttpEffectUncertain(key: string): Promise<boolean> {
  try {
    const file = path.join(process.env.DATA_DIR || path.join(process.cwd(), 'data'), 'reliability', 'idempotency.json');
    const ledger = await get<Record<string, { outcome?: string }>>(file);
    if (!ledger) return false;
    if (typeof ledger !== 'object' || Array.isArray(ledger)) return true;
    const value = ledger[key];
    return !!value && value.outcome !== 'completed';
  } catch { return true; }
}
