// Synthetic test data only; never loaded by the application runtime.
const fixtures = {
  runtimeBearer: 'mcp-local-fixture-token',
};

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import express from 'express';
import './helpers/test-env';
import { seedDefaultToolSpecs } from '../services/tool-registry.service';
import { registerMcpServer } from '../routes/mcp-server';
import { runGeneration, validateGeneration } from '../services/engineering-generator.service';
import { buildArtifactExport, bundleToZip } from '../services/engineering-export.service';
import { buildMcpServerFiles } from '../services/mcp-server-export.service';
import { crc32 } from '../services/zip.service';

const VERSION = '2026-07-28';
const META = {
  'io.modelcontextprotocol/protocolVersion': VERSION,
  'io.modelcontextprotocol/clientCapabilities': {},
};

function readZip(buf: Buffer): Map<string, string> {
  const files = new Map<string, string>();
  let i = 0;
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const size = buf.readUInt32LE(i + 18);
    const nameSize = buf.readUInt16LE(i + 26);
    const start = i + 30 + nameSize + buf.readUInt16LE(i + 28);
    const name = buf.subarray(i + 30, i + 30 + nameSize).toString('utf8');
    const data = buf.subarray(start, start + size);
    assert.equal(crc32(data), buf.readUInt32LE(i + 14));
    assert.ok(!files.has(name));
    files.set(name, data.toString('utf8'));
    i = start + size;
  }
  assert.equal(buf.readUInt32LE(i), 0x02014b50);
  return files;
}

class Client {
  child: ChildProcessWithoutNullStreams;
  nextId = 0;
  lines: Array<Record<string, any>> = [];
  constructor(file: string, url: string, token: string) {
    this.child = spawn(process.execPath, [file], { env: { ...process.env, UIEP_MCP_URL: url, UIEP_RUNTIME_TOKEN: token } });
    createInterface({ input: this.child.stdout }).on('line', (line) => this.lines.push(JSON.parse(line)));
  }
  notify(method: string, params = {}) {
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }
  send(method: string, params = {}) {
    const id = ++this.nextId;
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return id;
  }
  async request(method: string, params = {}) {
    const id = this.send(method, params);
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const index = this.lines.findIndex((line) => line.id === id);
      if (index >= 0) return this.lines.splice(index, 1)[0];
      if (this.child.exitCode !== null) assert.fail('MCP subprocess exited');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail('no response for ' + method);
  }
  async close() {
    this.child.stdin.end();
    if (this.child.exitCode === null) {
      const kill = setTimeout(() => this.child.kill('SIGKILL'), 3000);
      await once(this.child, 'exit');
      clearTimeout(kill);
    }
    assert.equal(this.child.exitCode, 0);
  }
}

test('exported MCP subprocess interoperates with the real UIEP route over modern and legacy stdio', async () => {
  const TOKEN = fixtures.runtimeBearer;
  process.env.UIEP_RUNTIME_TOKEN = TOKEN;
  process.env.UIEP_MCP_EXPOSED_TOOLS = 'clock,runtime-info';
  await seedDefaultToolSpecs();
  const generated = await runGeneration('mcp-server', {
    serverId: 'clock-bridge', name: 'Clock Bridge', tools: ['clock', 'memory-write'],
    prompts: [{ name: 'guide', template: 'Use UTC and explain the time.' }],
    resources: [{ uri: 'https://never-fetch.invalid', name: 'metadata only' }],
  });
  assert.equal(generated.ok, true, JSON.stringify(generated));
  assert.equal((await validateGeneration('mcp-server', { serverId: 'clock-duplicate', name: 'Duplicate', tools: ['clock'], prompts: [{ name: 'x', template: 'a' }, { name: 'x', template: 'b' }] })).ok, false);
  if (!generated.ok) return;
  const exported = await buildArtifactExport('McpServerManifest', 'clock-bridge');
  assert.equal(exported.ok, true);
  if (!exported.ok) return;
  const zip = bundleToZip(exported);
  assert.deepEqual(zip, bundleToZip(exported));
  assert.ok(!zip.includes(Buffer.from(TOKEN)));
  const files = readZip(zip);
  const base = 'mcp-servers/clock-bridge@1.0.0/';
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'uiep-stdio-'));
  for (const file of ['manifest.json', 'server.mjs', 'README.md']) {
    await fs.writeFile(path.join(dir, file), files.get(base + file)!);
  }
  assert.ok(JSON.parse(files.get('manifest.json')!).files.includes(base + 'server.mjs'));
  assert.ok(files.has('artifacts/McpServerManifest/clock-bridge@1.0.0.json'));
  const app = express();
  app.use(express.json());
  registerMcpServer(app); // real authenticated route and actual clock tool, not a mock
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api/mcp-server';
  const client = new Client(path.join(dir, 'server.mjs'), url, TOKEN);
  const badAuth = new Client(path.join(dir, 'server.mjs'), url, 'wrong-fixture-token');
  try {
    let r = await client.request('server/discover', { _meta: META });
    assert.equal(r.result.resultType, 'complete');
    assert.ok(r.result.supportedVersions.includes(VERSION));
    assert.equal(r.result.capabilities.tools.listChanged, false);
    assert.ok(r.result.capabilities.prompts);
    assert.equal(r.result.capabilities.resources, undefined);
    r = await client.request('tools/list', { _meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } });
    assert.equal(r.error.code, -32022);
    assert.ok(r.error.data.supported.includes(VERSION));
    r = await client.request('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': VERSION } });
    assert.equal(r.error.code, -32602);
    r = await client.request('tools/list', { _meta: META });
    assert.deepEqual(r.result.tools.map((tool: { name: string }) => tool.name), ['clock']);
    assert.equal(r.result.resultType, 'complete');
    assert.equal(r.result.tools[0].inputSchema.type, 'object');
    r = await client.request('tools/call', { _meta: META, name: 'clock', arguments: {} });
    assert.equal(r.result.isError, false);
    const clock = JSON.parse(r.result.content[0].text);
    assert.equal(clock.ok, true);
    assert.equal(clock.result.timezone, 'UTC');
    assert.ok(Math.abs(Date.now() - clock.result.epochMs) < 5000);
    // runtime-info exists and is exposed by UIEP, but not THIS manifest.
    assert.equal((await client.request('tools/call', { _meta: META, name: 'runtime-info' })).error.code, -32602);
    // memory-write declared in manifest but never exposed by the UIEP endpoint.
    assert.equal((await client.request('tools/call', { _meta: META, name: 'memory-write' })).error.code, -32602);
    assert.deepEqual((await client.request('prompts/list', { _meta: META })).result.prompts, [{ name: 'guide' }]);
    assert.equal((await client.request('prompts/get', { _meta: META, name: 'guide' })).result.messages[0].content.text, 'Use UTC and explain the time.');
    assert.equal((await client.request('resources/read', { _meta: META, uri: 'https://never-fetch.invalid' })).error.code, -32601);
    assert.equal((await badAuth.request('tools/list', { _meta: META })).error.code, -32603);
    // Queue cancellation immediately; even if upstream work has begun, the bridge never replies after cancellation.
    const cancelled = client.send('tools/list', { _meta: META });
    client.notify('notifications/cancelled', { requestId: cancelled });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(!client.lines.some((line) => line.id === cancelled));
    // Legacy client can negotiate the same process, but must initialize first.
    assert.equal((await client.request('tools/list')).error.code, -32602);
    r = await client.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } });
    assert.equal(r.result.protocolVersion, '2025-11-25');
    client.notify('notifications/initialized');
    r = await client.request('tools/list');
    assert.deepEqual(r.result.tools.map((tool: { name: string }) => tool.name), ['clock']);
    assert.equal(r.result.resultType, undefined);
    const legacy = await client.request('tools/call', { name: 'clock', arguments: {} });
    assert.equal(legacy.result.isError, false);
    assert.equal(client.lines.length, 0, 'no responses to notifications');
  } finally {
    await Promise.all([client.close(), badAuth.close()]);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('export rejects invalid manifest paths and preserves explicit exposure settings', () => {
  const raw = {
    apiVersion: 'uiep.io/v1', kind: 'McpServerManifest',
    metadata: { id: 'mcp-export', name: 'Export', version: '1.0.0' },
    spec: { serverId: 'mcp-export', tools: [{ name: 'clock', sourceToolId: 'clock', exposed: false }] },
  };
  const manifest = buildMcpServerFiles(raw).find((file) => file.path.endsWith('/manifest.json'))!;
  assert.equal(JSON.parse(manifest.content).spec.tools[0].exposed, false);
  assert.throws(() => buildMcpServerFiles({ ...raw, metadata: { ...raw.metadata, id: '../escape' } }), /Invalid MCP manifest/);
  assert.throws(() => buildMcpServerFiles({ ...raw, spec: { ...raw.spec, prompts: [{ name: 'p', template: 'A' }, { name: 'p', template: 'B' }] } }), /Duplicate MCP prompt names/);
});
