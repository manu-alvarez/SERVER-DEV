// Synthetic test data only; never loaded by the application runtime.
const fixtures = {
  consolePassword: 'quality-fixture-console-password-24',
};

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import './helpers/test-env';
import { createApp } from '../app';
import { seedDefaultModelProfile } from '../services/model-gateway.service';
import { seedDefaultToolSpecs } from '../services/tool-registry.service';

test('console smoke: validate, generate, export, refresh ZIP history and download exact bytes for six portable types', async () => {
  const password = fixtures.consolePassword;
  process.env.UIEP_CONSOLE_PASSWORD = password;
  await seedDefaultModelProfile();
  await seedDefaultToolSpecs();
  const server = createApp({ trustProxy: 'loopback' }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const route = '/api/console/engineering/';
  let cookie = '';
  async function get(name: string) { return fetch(base + route + name, { headers: { cookie } }); }
  async function post(name: string, value?: unknown) {
    return fetch(base + route + name, { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-uiep-console': '1' }, body: JSON.stringify(value ?? {}) });
  }
  async function generate(type: string, input: unknown): Promise<any> {
    const validation = await post('generators/' + type + '/validate', input);
    assert.equal(validation.status, 200, await validation.clone().text());
    assert.equal((await validation.json() as { ok: boolean }).ok, true);
    const response = await post('generate', { type, input });
    assert.ok([200, 201].includes(response.status), await response.clone().text());
    return response.json();
  }
  try {
    const login = await fetch(base + '/api/console/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) });
    assert.equal(login.status, 200);
    cookie = login.headers.get('set-cookie')!.split(';')[0];
    const cat = await (await get('catalog')).json() as Array<{ type: string; portableExport?: string; capabilities: { generator: boolean; execution: boolean } }>;
    assert.equal(cat.length, 20);
    assert.equal(cat.filter(e => e.capabilities.generator).length, 17);
    assert.equal(cat.filter(e => e.capabilities.execution).length, 9);
    assert.deepEqual(cat.filter(e => e.portableExport).map(e => e.type).sort(), ['harness', 'mcp-server', 'prompt-system', 'rag-system', 'skill-pack', 'source-project']);
    assert.ok(cat.filter(e => e.portableExport && e.type !== 'harness').every(e => !e.capabilities.execution));
    assert.equal(cat.find(e => e.type === 'harness')?.capabilities.execution, true);
    await generate('agent', { id: 'quality-agent', name: 'Quality agent', role: 'r', objective: 'o', system: 's', memory: { enabled: false, strategy: 'none' } });
    await generate('api-platform', { id: 'quality-api', name: 'Quality API', auth: 'none', endpoints: [{ id: 'ping', method: 'GET', path: '/api/ping', summary: 'Ping contract' }] });
    const types = [
      { type: 'harness', input: { id: 'quality-harness', name: 'Quality captured output checks', targets: ['quality-agent'], offlineChecks: { cases: [{ id: 'json-output', checks: [{ kind: 'json-valid' }] }] } }, entry: 'harness/quality-harness@1.0.0/harness.mjs' },
      { type: 'prompt-system', input: { id: 'quality-prompts', name: 'Quality prompts', prompts: [{ name: 'Saludo', template: 'Hola {{name}}', variables: [{ name: 'name', type: 'string' }] }] }, entry: 'prompts/quality-prompts@1.0.0/prompt.mjs' },
      { type: 'skill-pack', input: { id: 'quality-skill', name: 'Quality skill', skills: [{ id: 'editor', description: 'Edita texto', instructions: 'Revisa texto sin escribir.' }] }, entry: 'skills/quality-skill@1.0.0/editor/SKILL.md' },
      { type: 'mcp-server', input: { serverId: 'quality-mcp', name: 'Quality MCP', tools: ['clock'] }, entry: 'mcp-servers/quality-mcp@1.0.0/server.mjs' },
      { type: 'rag-system', input: { id: 'quality-rag', name: 'Quality RAG', agents: ['quality-agent'] }, entry: 'rag/quality-rag@1.0.0/rag.mjs' },
      { type: 'source-project', input: { apiId: 'quality-api' }, entry: 'codigo/src-quality-api@1.0.0/server.js' },
    ];
    const records: Array<{ generated: any; exp: any; entry: string; type: string }> = [];
    for (const item of types) {
      const generated = await generate(item.type, item.input);
      const response = await post('generations/' + generated.generationId + '/export?format=zip');
      assert.equal(response.status, 200, await response.clone().text());
      const exp = await response.json() as any;
      records.push({ generated, exp, entry: item.entry, type: item.type });
      const json = await get('exports/' + encodeURIComponent(exp.filename));
      assert.equal(json.status, 200);
      const bytes = Buffer.from(await json.arrayBuffer());
      assert.equal(bytes.length, exp.sizeBytes);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), exp.sha256, 'exact persisted JSON bytes');
      const zip = await get('exports/' + encodeURIComponent(exp.zip));
      assert.equal(zip.status, 200);
      assert.equal(zip.headers.get('content-type'), 'application/zip');
      const archive = Buffer.from(await zip.arrayBuffer());
      assert.equal(archive.readUInt32LE(0), 0x04034b50);
      assert.ok(archive.includes(Buffer.from(item.entry)), item.type);
      assert.equal((await fetch(base + route + 'exports/' + encodeURIComponent(exp.zip))).status, 401);
    }
    const original = records[0];
    const repeat = await (await post('generations/' + original.generated.generationId + '/export?format=zip')).json() as any;
    if (repeat.sha256 !== original.exp.sha256) assert.notEqual(repeat.filename, original.exp.filename);
    const firstSaved = await get('exports/' + encodeURIComponent(original.exp.filename));
    assert.equal(createHash('sha256').update(Buffer.from(await firstSaved.arrayBuffer())).digest('hex'), original.exp.sha256);
    // Whole-project export, exact selected version after composition.
    const composed = await post('compositions', {
      apiVersion: 'uiep.io/ues/v1', kind: 'Project', metadata: { id: 'quality-project', name: 'Quality Project', version: '1.0.0' },
      artifacts: records.map((r, i) => ({ ref: 'ref-' + i, type: r.type, specRef: { kind: r.generated.outcome.artifactKind, id: r.generated.outcome.id, version: r.generated.outcome.version } })),
    });
    assert.ok([200, 201].includes(composed.status), await composed.clone().text());
    const full = await post('projects/quality-project/export?format=zip&version=1.0.0');
    assert.equal(full.status, 200, await full.clone().text());
    const fullExp = await full.json() as any;
    const projectZip = Buffer.from(await (await get('exports/' + encodeURIComponent(fullExp.zip))).arrayBuffer());
    for (const r of records) assert.ok(projectZip.includes(Buffer.from(r.entry)), r.type);
    // History after reload must include ZIP and JSON; a malformed binary is excluded.
    await fs.writeFile(path.join(process.env.DATA_DIR!, 'engineering', 'exports', 'bad.zip'), 'corrupt');
    const history = await (await get('exports')).json() as { files: Array<{ filename: string; sizeBytes: number; createdAt: string }> };
    for (const exp of [...records.map(r => r.exp), repeat, fullExp]) {
      for (const filename of [exp.filename, exp.zip]) {
        const file = history.files.find(f => f.filename === filename);
        assert.ok(file, filename);
        const saved = await get('exports/' + encodeURIComponent(filename));
        assert.equal(file.sizeBytes, (await saved.arrayBuffer()).byteLength);
        assert.ok(Number.isFinite(Date.parse(file.createdAt)));
      }
    }
    assert.ok(!history.files.some(f => f.filename === 'bad.zip'));
    assert.equal((await get('exports/bad.zip')).status, 404);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
