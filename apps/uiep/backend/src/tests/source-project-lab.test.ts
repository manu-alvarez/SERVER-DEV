// Synthetic test data only; never loaded by the application runtime.
const fixtures = {
  labBearer: 'fixture-local-token-with-enough-length',
};

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { promises as fs } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import os from 'node:os';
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

test('SourceProject ZIP contains an executable UI/API/test project derived from actual ApiPlatform', async () => {
  await seedDefaultModelProfile();
  const agent = await runGeneration('agent', { id: 'preview-agent', name: 'Preview agent', role: 'r', objective: 'o', system: 's', memory: { enabled: false, strategy: 'none' } });
  assert.equal(agent.ok, true, JSON.stringify(agent));
  const summary = 'Untrusted "quote" and \'text\'\n<script>must remain data</script>';
  const api = await runGeneration('api-platform', {
    id: 'preview-api', name: 'Preview API', auth: 'bearer', endpoints: [
      { id: 'check-form', method: 'POST', path: '/api/check', summary,
        request: [
          { name: 'code', type: 'string', constraints: [{ kind: 'pattern', value: '^[A-Z]{2}$' }, { kind: 'maxLength', value: 2 }] },
          { name: 'count', type: 'number', constraints: [{ kind: 'min', value: 1 }, { kind: 'max', value: 5 }] },
          { name: 'active', type: 'boolean' }, { name: 'tags', type: 'array' }, { name: 'details', type: 'object' },
          { name: 'level', type: 'string', constraints: [{ kind: 'enum', value: 'low|high' }] },
        ],
        response: [{ name: 'accepted', type: 'boolean' }] },
      { id: 'query-data', method: 'GET', path: '/api/query', summary: 'typed query',
        request: [{ name: 'count', type: 'number' }, { name: 'active', type: 'boolean' }] },
      { id: 'agent-example', method: 'POST', path: '/api/agent', summary: 'agent-bound example', agentBinding: 'preview-agent' },
      { id: 'rate-test', method: 'GET', path: '/api/limited', summary: 'limit fixture', rateLimit: { max: 1, windowMs: 60000 } },
    ],
  });
  assert.equal(api.ok, true, JSON.stringify(api));
  assert.equal((await validateGeneration('source-project', { apiId: 'preview-api' })).ok, true);
  const generated = await runGeneration('source-project', { apiId: 'preview-api' });
  assert.equal(generated.ok, true, JSON.stringify(generated));
  if (!generated.ok) return;
  const exported = await buildArtifactExport('SourceProject', generated.outcome.id);
  assert.equal(exported.ok, true);
  if (!exported.ok) return;
  const zip = bundleToZip(exported), prefix = 'codigo/src-preview-api@1.0.0/';
  assert.deepEqual(zip, bundleToZip(exported));
  const files = readZip(zip);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'uiep-source-fixture-'));
  let server: import('node:http').Server | undefined;
  try {
    for (const [file, contents] of files) {
      if (!file.startsWith(prefix)) continue;
      const dest = path.join(dir, file.slice(prefix.length));
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, contents);
    }
    const contract = JSON.parse(await fs.readFile(path.join(dir, 'contract.json'), 'utf8'));
    assert.equal(contract.spec.endpoints[0].summary, summary);
    assert.ok(!(await fs.readFile(path.join(dir, 'server.js'), 'utf8')).includes(summary), 'data is not executable code');
    const packageJson = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
    assert.equal(packageJson.dependencies, undefined);
    for (const file of ['server.js', 'validator.js', 'public/app.js']) {
      const check = spawnSync(process.execPath, ['--check', file], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } });
      assert.equal(check.status, 0, check.stderr);
    }
    const generatedTests = spawnSync(process.execPath, ['--test', 'test/contract.test.js'], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } });
    assert.equal(generatedTests.status, 0, generatedTests.stdout + generatedTests.stderr);
    const { createServer } = require(path.join(dir, 'server.js')) as { createServer: (env: Record<string, string>) => import('node:http').Server };
    const token = fixtures.labBearer;
    server = createServer({ SOURCE_PROJECT_TOKEN: token }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    const good = { code: 'AB', count: 3, active: true, tags: ['a'], details: { ref: 'a' }, level: 'low' };
    const post = (url: string, value: unknown, auth = true) => fetch(base + url, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(value),
    });
    let r = await post('/api/check', good);
    assert.equal(r.status, 200); assert.equal((await r.json() as { businessImplemented: boolean }).businessImplemented, false);
    for (const wrong of [{ ...good, code: 'abc' }, { ...good, count: 6 }, { ...good, active: 'true' }, { ...good, tags: {} }, { ...good, details: [] }, { ...good, level: 'other' }, { ...good, extra: true }]) {
      r = await post('/api/check', wrong); assert.equal(r.status, 422);
    }
    assert.equal((await post('/api/check', good, false)).status, 401);
    assert.equal((await post('/api/check', { ...good, code: 'A'.repeat(70000) })).status, 413);
    assert.equal((await fetch(base + '/api/check', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'text/plain' }, body: 'x' })).status, 415);
    r = await fetch(base + '/api/query?count=3&active=false', { headers: { authorization: 'Bearer ' + token } });
    assert.equal(r.status, 200); assert.deepEqual((await r.json() as { validated: unknown }).validated, { count: 3, active: false });
    assert.equal((await fetch(base + '/api/query?count=3&count=4&active=false', { headers: { authorization: 'Bearer ' + token } })).status, 422);
    assert.equal((await post('/__uiep/validate-response?endpoint=check-form', { accepted: true })).status, 200);
    assert.equal((await post('/__uiep/validate-response?endpoint=check-form', { accepted: 'true' })).status, 422);
    r = await post('/api/agent', {}); assert.equal(r.status, 501); assert.equal((await r.json() as { error: string }).error, 'agent_integration_required');
    assert.equal((await fetch(base + '/api/limited', { headers: { authorization: 'Bearer ' + token } })).status, 200);
    assert.equal((await fetch(base + '/api/limited', { headers: { authorization: 'Bearer ' + token } })).status, 429);
    const html = await fetch(base + '/');
    assert.equal(html.status, 200); assert.ok((await html.text()).includes('API Contract Lab'));
    assert.ok(html.headers.get('content-security-policy')?.includes("script-src 'self'"));
    assert.equal((await fetch(base + '/api/check')).status, 405);
    assert.equal((await fetch(base + '/missing')).status, 404);
    assert.ok(!zip.includes(Buffer.from(token)));
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test('SourceProject rejects unsupported paths and unsafe regex before generating any code', async () => {
  const api = await runGeneration('api-platform', {
    id: 'invalid-preview-contract', name: 'Invalid preview', endpoints: [
      { id: 'unsafe-path', path: '/api/:id', method: 'GET', summary: 'dynamic path' },
      { id: 'unsafe-pattern', path: '/api/regex', method: 'POST', summary: 'unsafe pattern', request: [{ name: 'x', type: 'string', constraints: [{ kind: 'pattern', value: '^(a+)+$' }] }] },
    ],
  });
  assert.equal(api.ok, true, JSON.stringify(api));
  const result = await validateGeneration('source-project', { apiId: 'invalid-preview-contract' });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(JSON.stringify(result.errors).includes('unsafe-path'));
    assert.ok(JSON.stringify(result.errors).includes('unsafe-pattern'));
  }
  assert.equal((await runGeneration('source-project', { apiId: 'invalid-preview-contract' })).ok, false);
});
