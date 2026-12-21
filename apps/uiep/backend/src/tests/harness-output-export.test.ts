import assert from 'node:assert/strict';
import { test } from 'node:test';
import { promises as fs } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import './helpers/test-env';
import { seedDefaultModelProfile } from '../services/model-gateway.service';
import { runGeneration, validateGeneration } from '../services/engineering-generator.service';
import { buildArtifactExport, bundleToZip } from '../services/engineering-export.service';
import { crc32 } from '../services/zip.service';

function readZip(buf: Buffer): Map<string, string> {
  const files = new Map<string, string>();
  let i = 0;
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const size = buf.readUInt32LE(i + 18), nameSize = buf.readUInt16LE(i + 26);
    const start = i + 30 + nameSize + buf.readUInt16LE(i + 28);
    const name = buf.subarray(i + 30, i + 30 + nameSize).toString('utf8');
    const data = buf.subarray(start, start + size);
    assert.equal(crc32(data), buf.readUInt32LE(i + 14)); assert.ok(!files.has(name));
    files.set(name, data.toString('utf8')); i = start + size;
  }
  assert.equal(buf.readUInt32LE(i), 0x02014b50);
  return files;
}
const checks = {
  version: 'uiep-output-checks-v1',
  cases: [
    { id: 'text-result', checks: [
      { kind: 'text-equals', value: 'Approved fixture only' }, { kind: 'text-contains', value: 'Approved' },
      { kind: 'text-excludes', value: 'FORBIDDEN-PRIVATE' }, { kind: 'max-chars', value: 30 }, { kind: 'min-chars', value: 10 },
    ] },
    { id: 'json-result', checks: [
      { kind: 'json-valid' }, { kind: 'json-type', pointer: '', value: 'object' },
      { kind: 'json-equals', pointer: '/items/0', value: 3 },
      { kind: 'json-exists', pointer: '/a~1b/~0key' }, { kind: 'json-equals', pointer: '/a~1b/~0key', value: true },
      { kind: 'json-absent', pointer: '/constructor' }, { kind: 'json-absent', pointer: '/items/length' },
      { kind: 'json-exists', pointer: '/__proto__/flag' },
    ] },
    { id: 'null-result', checks: [{ kind: 'json-type', pointer: '', value: 'null' }, { kind: 'json-equals', pointer: '', value: null }] },
  ],
};

test('Harness ZIP checks captured text and JSON outputs deterministically, without native agent calls', async () => {
  await seedDefaultModelProfile();
  const agent = await runGeneration('agent', { id: 'harness-offline-agent', name: 'Harness agent', role: 'r', objective: 'o', system: 's', memory: { enabled: false, strategy: 'none' } });
  assert.equal(agent.ok, true, JSON.stringify(agent));
  const input = {
    id: 'captured-harness', name: 'Captured harness', targets: ['harness-offline-agent'],
    fixtures: [{ name: 'Native fixture only', input: 'Native input, not a local output.', expected: 'Native expected' }],
    offlineChecks: checks,
  };
  assert.equal((await validateGeneration('harness', input)).ok, true);
  const generated = await runGeneration('harness', input);
  assert.equal(generated.ok, true, JSON.stringify(generated));
  if (!generated.ok) return;
  const exported = await buildArtifactExport('Harness', generated.outcome.id);
  assert.equal(exported.ok, true);
  if (!exported.ok) return;
  const zip = bundleToZip(exported), prefix = 'harness/captured-harness@1.0.0/';
  assert.deepEqual(zip, bundleToZip(exported));
  const files = readZip(zip);
  assert.ok(files.has('artifacts/Harness/captured-harness@1.0.0.json'));
  assert.ok(JSON.parse(files.get('manifest.json')!).files.includes(prefix + 'harness.mjs'));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'uiep-harness-output-'));
  try {
    for (const file of ['manifest.json', 'harness.mjs', 'README.md']) {
      await fs.writeFile(path.join(dir, file), files.get(prefix + file)!);
    }
    const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.spec.fixtures[0].name, 'Native fixture only');
    assert.deepEqual(manifest.spec.offlineChecks, checks);
    const exec = (...args: string[]) => spawnSync(process.execPath, [path.join(dir, 'harness.mjs'), ...args], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } });
    assert.equal(spawnSync(process.execPath, ['--check', path.join(dir, 'harness.mjs')]).status, 0);
    const plan = exec('list');
    assert.equal(plan.status, 0);
    assert.deepEqual(JSON.parse(plan.stdout).cases.map((c: { caseId: string }) => c.caseId), ['text-result', 'json-result', 'null-result']);
    const actual = path.join(dir, 'captured.json');
    const outputs = [
      { caseId: 'text-result', output: 'Approved fixture only' },
      { caseId: 'json-result', output: '{"items":[3],"a/b":{"~key":true},"__proto__":{"flag":true}}' },
      { caseId: 'null-result', output: 'null' },
    ];
    async function evaluate(results: unknown) {
      await fs.writeFile(actual, JSON.stringify({ version: 'uiep-output-results-v1', results }));
      return exec('evaluate', '--results', actual);
    }
    const pass = await evaluate(outputs);
    assert.equal(pass.status, 0, pass.stdout + pass.stderr);
    const result = JSON.parse(pass.stdout);
    assert.equal(result.mode, 'captured-output-contract-checks');
    assert.equal(result.total, 3); assert.equal(result.passed, 3); assert.equal(result.failed, 0);
    assert.equal(result.cases[0].sha256, createHash('sha256').update(outputs[0].output).digest('hex'));
    assert.ok(!pass.stdout.includes(outputs[0].output));
    assert.ok(!pass.stdout.includes('FORBIDDEN-PRIVATE'));
    assert.equal((await evaluate(outputs)).stdout, pass.stdout);
    const wrong = await evaluate([{ ...outputs[0], output: 'rejected' }, { ...outputs[1], output: 'not JSON' }, outputs[2]]);
    assert.equal(wrong.status, 1, wrong.stdout + wrong.stderr);
    const report = JSON.parse(wrong.stdout);
    assert.equal(report.failed, 2);
    assert.ok(report.cases[1].checks.every((check: { passed: boolean }) => !check.passed), 'invalid JSON cannot pass absence checks');
    assert.ok(report.cases[1].checks.some((check: { reason: string }) => check.reason === 'invalid_json'));
    const missing = await evaluate(outputs.slice(0, 2));
    assert.equal(missing.status, 1); assert.equal(JSON.parse(missing.stdout).missing, 1);
    const duplicate = await evaluate([outputs[0], outputs[0], ...outputs.slice(1)]);
    assert.equal(duplicate.status, 2); assert.equal(JSON.parse(duplicate.stderr).error, 'duplicate_case');
    const unexpected = await evaluate([...outputs, { caseId: 'unknown-case', output: 'text' }]);
    assert.equal(unexpected.status, 2); assert.equal(JSON.parse(unexpected.stderr).error, 'unknown_case');
    const tooLarge = await evaluate([{ ...outputs[0], output: 'x'.repeat(64001) }]);
    assert.equal(tooLarge.status, 2); assert.equal(JSON.parse(tooLarge.stderr).error, 'invalid_result');
    // Legacy/native-only harness remains exportable but cannot claim an offline check pass.
    delete manifest.spec.offlineChecks;
    await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
    const nativeOnly = exec('list');
    assert.equal(nativeOnly.status, 2);
    assert.equal(JSON.parse(nativeOnly.stderr).error, 'no_offline_cases');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('Harness dry-run rejects malformed offline case IDs, duplicate cases, empty checks and invalid pointers', async () => {
  // The target was registered by the preceding case; no provider call occurs.
  const base = { name: 'Invalid captured harness', targets: ['harness-offline-agent'] };
  for (const cases of [
    [{ id: 'bad-case', checks: [] }],
    [{ id: 'bad/id', checks: [{ kind: 'json-valid' }] }],
    [{ id: 'duplicate', checks: [{ kind: 'json-valid' }] }, { id: 'duplicate', checks: [{ kind: 'json-valid' }] }],
    [{ id: 'bad-pointer', checks: [{ kind: 'json-exists', pointer: '/invalid~2escape' }] }],
  ]) {
    const input = { ...base, offlineChecks: { cases } };
    assert.equal((await validateGeneration('harness', input)).ok, false);
    assert.equal((await runGeneration('harness', input)).ok, false);
  }
});
