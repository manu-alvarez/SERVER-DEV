import assert from 'node:assert/strict';
import { test } from 'node:test';
import { promises as fs } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import './helpers/test-env';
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

const input = {
  id: 'prompts-fixture', name: 'Prompt system fixture',
  prompts: [
    { name: 'Saludo', template: 'Hola {{name}} / valor {{count}} / seguro {{safe}} / {{extra}}', variables: [
      { name: 'name', type: 'string' }, { name: 'count', type: 'number', default: 2 },
      { name: 'safe', type: 'boolean', default: true }, { name: 'extra', type: 'string', required: false },
    ] },
    { name: 'Resumen', template: 'Resume: {{previous}}', variables: [{ name: 'previous', type: 'string' }] },
  ],
  compositions: [{ id: 'resumen-compuesto', steps: [
    { prompt: 'Saludo', inputs: { name: '{{who}}', count: '3', safe: '{{flag}}' } },
    { prompt: 'Resumen', inputs: { previous: '{{prev}}' } },
  ] }],
  renderPolicy: { maxOutputChars: 200, requiredIncludes: [' / '], forbiddenIncludes: ['FORBIDDEN_FIXTURE'] },
  fixtures: [
    { name: 'defaults and types', targetKind: 'prompt', targetId: 'saludo', vars: { name: 'Ana' }, expected: 'Hola Ana / valor 2 / seguro true / ' },
    { name: 'two-step metaprompt construction', targetKind: 'composition', targetId: 'resumen-compuesto', vars: { who: 'Ana', flag: false }, expected: 'Resume: Hola Ana / valor 3 / seguro false / ', contains: ['Resume:'], excludes: ['undefined'] },
    { name: 'no recursive interpolation', targetKind: 'prompt', targetId: 'saludo', vars: { name: '{{count}}' }, expected: 'Hola {{count}} / valor 2 / seguro true / ' },
    { name: 'missing required', targetKind: 'prompt', targetId: 'saludo', expectError: 'missing_variable' },
    { name: 'wrong type', targetKind: 'prompt', targetId: 'saludo', vars: { name: 'Ana', count: '2' }, expectError: 'type_mismatch' },
    { name: 'forbidden literal', targetKind: 'prompt', targetId: 'saludo', vars: { name: 'FORBIDDEN_FIXTURE' }, expectError: 'policy_forbidden' },
    { name: 'missing reference', targetKind: 'composition', targetId: 'resumen-compuesto', vars: { who: 'Ana' }, expectError: 'missing_reference' },
    { name: 'no target match', targetKind: 'prompt', targetId: 'missing-prompt', expectError: 'unknown_target' },
  ],
};

test('PromptSystem portable renderer + literal fixture harness works from an exported real artifact', async () => {
  assert.equal((await validateGeneration('prompt-system', input)).ok, true);
  const generated = await runGeneration('prompt-system', input);
  assert.equal(generated.ok, true, JSON.stringify(generated));
  if (!generated.ok) return;
  const exported = await buildArtifactExport('PromptSystem', generated.outcome.id);
  assert.equal(exported.ok, true);
  if (!exported.ok) return;
  const zip = bundleToZip(exported), prefix = 'prompts/prompts-fixture@1.0.0/';
  assert.deepEqual(zip, bundleToZip(exported));
  const files = readZip(zip);
  assert.ok(files.has('artifacts/PromptSystem/prompts-fixture@1.0.0.json'));
  assert.ok(JSON.parse(files.get('manifest.json')!).files.includes(prefix + 'prompt.mjs'));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'uiep-prompt-fixture-'));
  try {
    for (const file of ['manifest.json', 'prompt.mjs', 'README.md']) {
      await fs.writeFile(path.join(dir, file), files.get(prefix + file)!);
    }
    const exec = (...args: string[]) => spawnSync(process.execPath, [path.join(dir, 'prompt.mjs'), ...args], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } });
    const check = spawnSync(process.execPath, ['--check', path.join(dir, 'prompt.mjs')], { encoding: 'utf8' });
    assert.equal(check.status, 0, check.stderr);
    const report = exec('test');
    assert.equal(report.status, 0, report.stdout + report.stderr);
    const result = JSON.parse(report.stdout);
    assert.equal(result.mode, 'literal-render-fixtures');
    assert.equal(result.total, input.fixtures.length);
    assert.equal(result.passed, input.fixtures.length);
    assert.equal(result.failed, 0);
    assert.ok(!report.stdout.includes('FORBIDDEN_FIXTURE'));
    assert.ok(!report.stdout.includes('Hola Ana'));
    assert.equal(exec('test').stdout, report.stdout, 'deterministic report');
    const vars = path.join(dir, 'vars.json');
    await fs.writeFile(vars, JSON.stringify({ who: 'Test', flag: true }));
    const composed = exec('compose', '--id', 'resumen-compuesto', '--vars-file', vars);
    assert.equal(composed.status, 0, composed.stderr);
    assert.equal(JSON.parse(composed.stdout).text, 'Resume: Hola Test / valor 3 / seguro true / ');
    assert.equal(JSON.parse(composed.stdout).steps.length, 2);
    const rendered = exec('render', '--id', 'saludo', '--vars', JSON.stringify({ name: '{{safe}}' }));
    assert.equal(rendered.status, 0);
    assert.equal(JSON.parse(rendered.stdout).text, 'Hola {{safe}} / valor 2 / seguro true / ');
    const bad = exec('render', '--id', 'saludo', '--vars', JSON.stringify({ name: 'X'.repeat(250) }));
    assert.equal(bad.status, 2); assert.equal(JSON.parse(bad.stderr).error, 'output_limit');
    const forbidden = exec('render', '--id', 'saludo', '--vars', JSON.stringify({ name: 'FORBIDDEN_FIXTURE' }));
    assert.equal(forbidden.status, 2); assert.equal(JSON.parse(forbidden.stderr).error, 'policy_forbidden');
    // Change the expected result in the fixture copy: harness must report failure,
    // not succeed merely because rendering produced some content.
    const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
    manifest.spec.fixtures[0].expected = 'Deliberately wrong';
    await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
    const failed = exec('test');
    assert.equal(failed.status, 1, failed.stdout + failed.stderr);
    assert.equal(JSON.parse(failed.stdout).failed, 1);
    manifest.spec.fixtures = [];
    await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
    assert.equal(exec('test').status, 1, 'no test cases is not a pass');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('dry-run rejects undeclared variables, bad defaults, duplicate variables and invalid fixture oracles', async () => {
  const cases = [
    { ...input, id: 'broken-undeclared', prompts: [{ name: 'Bad', template: '{{missing}}', variables: [] }], compositions: [], fixtures: [] },
    { ...input, id: 'broken-default', prompts: [{ name: 'Bad', template: '{{n}}', variables: [{ name: 'n', type: 'number', default: '2' }] }], compositions: [], fixtures: [] },
    { ...input, id: 'broken-duplicate', prompts: [{ name: 'Bad', template: '{{n}}', variables: [{ name: 'n', type: 'number' }, { name: 'n', type: 'number' }] }], compositions: [], fixtures: [] },
    { ...input, id: 'broken-oracle', fixtures: [{ name: 'No checks', targetKind: 'prompt', targetId: 'saludo' }] },
  ];
  for (const item of cases) {
    assert.equal((await validateGeneration('prompt-system', item)).ok, false, item.id);
    assert.equal((await runGeneration('prompt-system', item)).ok, false, item.id);
  }
});
