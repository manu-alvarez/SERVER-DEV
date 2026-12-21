import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import './helpers/test-env';
import { executeEffectOnce, effectLedgerState } from '../services/effect-ledger.service';
import { CLOCK_TOOL_SEED, type ToolContext } from '../services/tool-registry.service';

const fixture = { ...CLOCK_TOOL_SEED, metadata: { ...CLOCK_TOOL_SEED.metadata, id: 'fixture-effect' } };
const context = (n: number): ToolContext => ({ executionId: 'run-' + n.toString(16).padStart(12, '0'), sessionId: 'ses-effect-test', agentSpecId: 'effect-agent', toolCallId: 'call-1', input: 'test', memoryEnabled: false });

test('concurrent identical effects reserve once and replay exact canonical args only within an execution', async () => {
  let effects = 0;
  let entered!: () => void;
  let release!: () => void;
  const enteredPromise = new Promise<void>(r => { entered = r; });
  const held = new Promise<void>(r => { release = r; });
  const perform = async () => { effects++; entered(); await held; return { ok: true as const, result: { count: effects } }; };
  const ctx = context(1);
  const first = executeEffectOnce(fixture, { b: 2, a: 1 }, ctx, perform);
  await enteredPromise;
  const competing = await executeEffectOnce(fixture, { a: 1, b: 2 }, { ...ctx, toolCallId: 'call-2' }, perform);
  assert.deepEqual(competing, { ok: false, error: 'effect_uncertain' });
  assert.equal(effects, 1);
  release();
  assert.ok((await first).ok);
  const replay = await executeEffectOnce(fixture, { a: 1, b: 2 }, { ...ctx, toolCallId: 'call-3' }, perform);
  assert.deepEqual(replay, { ok: true, result: { count: 1, idempotentReplay: true } });
  assert.equal(effects, 1);
  assert.equal(await effectLedgerState(ctx.executionId), 'attempted');
  const unrelated = await executeEffectOnce(fixture, { a: 1, b: 2 }, context(2), perform);
  assert.ok(unrelated.ok);
  assert.equal(effects, 2, 'distinct execution is not silently suppressed');
});

test('same call ID with modified arguments or tool snapshot never executes twice', async () => {
  const ctx = context(3);
  let effects = 0;
  const perform = async () => { effects++; return { ok: true as const, result: {} }; };
  assert.ok((await executeEffectOnce(fixture, { a: 1 }, ctx, perform)).ok);
  assert.deepEqual(await executeEffectOnce(fixture, { a: 2 }, ctx, perform), { ok: false, error: 'effect_conflict' });
  assert.deepEqual(await executeEffectOnce({ ...fixture, metadata: { ...fixture.metadata, version: '2.0.0' } }, { a: 1 }, { ...ctx, toolCallId: 'call-2' }, perform), { ok: false, error: 'effect_conflict' });
  assert.equal(effects, 1);
});

test('ambiguous error is permanently fenced and cannot replay; unknown execution context denied', async () => {
  const ctx = context(4);
  let effects = 0;
  const perform = async () => { effects++; return { ok: false as const, error: 'mock_remote_500' }; };
  assert.deepEqual(await executeEffectOnce(fixture, {}, ctx, perform), { ok: false, error: 'effect_uncertain' });
  assert.deepEqual(await executeEffectOnce(fixture, {}, { ...ctx, toolCallId: 'retry' }, perform), { ok: false, error: 'effect_uncertain' });
  assert.equal(await effectLedgerState(ctx.executionId), 'uncertain');
  assert.deepEqual(await executeEffectOnce(fixture, {}, { ...ctx, executionId: 'mcp' }, perform), { ok: false, error: 'effect_identity_invalid' });
  assert.equal(effects, 1);
});

test('actual process restart after reservation before durable completion cannot repeat the effect', async () => {
  const ctx = context(5);
  const service = path.resolve(__dirname, '../services/effect-ledger.service.js');
  const script = `const {executeEffectOnce}=require(${JSON.stringify(service)}); executeEffectOnce(${JSON.stringify(fixture)}, {}, ${JSON.stringify(ctx)}, async()=>{process.stdout.write('dispatched'); process.exit(0)})`;
  const output = execFileSync(process.execPath, ['-e', script], { env: { ...process.env }, encoding: 'utf8' });
  assert.equal(output, 'dispatched');
  let repeats = 0;
  const retry = await executeEffectOnce(fixture, {}, ctx, async () => { repeats++; return { ok: true, result: {} }; });
  assert.deepEqual(retry, { ok: false, error: 'effect_uncertain' });
  assert.equal(await effectLedgerState(ctx.executionId), 'uncertain');
  assert.equal(repeats, 0);
});

test('abort before dispatch creates no effect; abort after dispatch permanently fences the uncertain operation', async () => {
  const before = new AbortController();
  before.abort();
  let dispatches = 0;
  let entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const fresh = context(6);
  assert.deepEqual(await executeEffectOnce(fixture, {}, { ...fresh, signal: before.signal }, async () => {
    dispatches++; return { ok: true, result: {} };
  }), { ok: false, error: 'tool_cancelled_before_dispatch' });
  assert.equal(await effectLedgerState(fresh.executionId), 'none');
  const controller = new AbortController();
  const active = executeEffectOnce(fixture, {}, { ...fresh, signal: controller.signal }, async () => {
    dispatches++;
    entered();
    return new Promise(resolve => controller.signal.addEventListener('abort', () => resolve({ ok: false, error: 'remote_cancelled_uncertain' }), { once: true }));
  });
  await ready;
  controller.abort();
  assert.deepEqual(await active, { ok: false, error: 'effect_uncertain' });
  assert.equal(await effectLedgerState(fresh.executionId), 'uncertain');
  assert.deepEqual(await executeEffectOnce(fixture, {}, { ...fresh, toolCallId: 'retry' }, async () => {
    dispatches++; return { ok: true, result: {} };
  }), { ok: false, error: 'effect_uncertain' });
  assert.equal(dispatches, 1);
});
