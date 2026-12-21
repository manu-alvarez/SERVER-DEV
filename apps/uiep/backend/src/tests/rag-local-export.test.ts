// Synthetic test data only; never loaded by the application runtime.
const fixtures = {
  nativeContentMarker: 'PRIVATE-NATIVE-KB-CONTENT-B991 should remain in the native knowledge store',
};

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { promises as fs } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import './helpers/test-env';
import { seedDefaultModelProfile } from '../services/model-gateway.service';
import { createSource } from '../services/ingestion.service';
import { runGeneration } from '../services/engineering-generator.service';
import { buildArtifactExport, buildProjectExport, bundleToZip } from '../services/engineering-export.service';
import { buildLocalRagFiles } from '../services/rag-local-export.service';
import { generateComposition } from '../services/engineering-composition.service';
import { crc32 } from '../services/zip.service';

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

test('generated RagSystem exports an actual deterministic local lexical retriever with exact citations', async () => {
  await seedDefaultModelProfile();
  const agent = await runGeneration('agent', { id: 'local-rag-agent', name: 'Local RAG agent', role: 'r', objective: 'o', system: 's', memory: { enabled: false, strategy: 'none' } });
  assert.equal(agent.ok, true, JSON.stringify(agent));
  const nativeSecret = fixtures.nativeContentMarker;
  const nativeSource = await createSource({ type: 'text', title: 'Private native fixture', text: nativeSecret });
  assert.equal(nativeSource.ok, true);
  if (!nativeSource.ok) return;
  const generated = await runGeneration('rag-system', { id: 'local-rag-lab', name: 'Local RAG Lab', agents: ['local-rag-agent'],
    bindings: [{ agent: 'local-rag-agent', sourceIds: [nativeSource.source.sourceId] }], topK: 1, minScore: 0.99 });
  assert.equal(generated.ok, true, JSON.stringify(generated));
  if (!generated.ok) return;
  const composed = await generateComposition({
    apiVersion: 'uiep.io/ues/v1', kind: 'Project', metadata: { id: 'local-rag-project', name: 'Local RAG Project', version: '1.0.0' },
    artifacts: [{ ref: 'rag', type: 'rag-system', specRef: { kind: 'RagSystem', id: 'local-rag-lab', version: '1.0.0' } }],
  });
  assert.equal(composed.ok, true, JSON.stringify(composed));
  const direct = await buildArtifactExport('RagSystem', 'local-rag-lab');
  const bundled = await buildProjectExport('local-rag-project');
  assert.equal(direct.ok, true); assert.equal(bundled.ok, true);
  if (!direct.ok || !bundled.ok) return;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'uiep-rag-fixture-'));
  const prefix = 'rag/local-rag-lab@1.0.0/';
  const secretFixture = 'LOCAL-DO-NOT-EXPORT-AD42';
  try {
    const zip = bundleToZip(direct);
    assert.deepEqual(zip, bundleToZip(direct));
    assert.ok(!zip.includes(Buffer.from(secretFixture)));
    assert.ok(!zip.includes(Buffer.from(nativeSecret)), 'bound private native source content must not leak');
    assert.ok(zip.includes(Buffer.from(nativeSource.source.sourceId)), 'retain opaque source ID for provenance');
    for (const result of [direct, bundled]) {
      const files = readZip(bundleToZip(result));
      assert.ok(JSON.parse(files.get('manifest.json')!).files.includes(prefix + 'rag.mjs'));
      assert.ok(files.has('artifacts/RagSystem/local-rag-lab@1.0.0.json'));
      for (const fname of ['manifest.json', 'rag.mjs', 'README.md']) {
        await fs.writeFile(path.join(dir, fname), files.get(prefix + fname)!);
      }
    }
    const normalized = [
      ...Array.from({ length: 60 }, () => 'Información de logística sin conexión.'),
      'Para la VPN, renueva los certificados: ' + secretFixture + ' y comprueba la vigencia.',
      'Después, verifica los registros de acceso.',
    ].join('\n');
    const guide = path.join(dir, 'guide.md');
    const partial = path.join(dir, 'partial.txt');
    const unselected = path.join(dir, 'private.txt');
    await fs.writeFile(guide, normalized.replace(/\n/g, '\r\n'));
    await fs.writeFile(partial, 'El indicador VPN está en la pantalla de red.\n');
    await fs.writeFile(unselected, 'VPN certificados certificados VPN archivo no seleccionado');
    const execute = (...args: string[]) => spawnSync(process.execPath, [path.join(dir, 'rag.mjs'), ...args], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } });
    const args = ['--query', 'certificados VPN', '--file', guide, '--file', partial];
    const first = execute(...args);
    assert.equal(first.status, 0, first.stderr);
    const result = JSON.parse(first.stdout);
    assert.equal(result.mode, 'lexical-retrieval-only');
    assert.equal(result.algorithm, 'idf-weighted-query-coverage+bm25-ranking');
    assert.equal(result.documents, 2);
    assert.equal(result.topK, 1, 'default topK from the artifact');
    assert.equal(result.minCoverage, 0.5, 'semantic minScore must not become lexical threshold');
    assert.equal(result.hits.length, 1);
    const hit = result.hits[0];
    assert.equal(hit.source, guide);
    assert.equal(hit.citation, '[1]');
    assert.equal(hit.coverage, 1);
    assert.ok(hit.bm25 > 0);
    assert.deepEqual(hit.matchedTerms, ['certificados', 'vpn']);
    assert.ok(hit.startLine <= 61 && hit.endLine >= 61);
    assert.equal(hit.text, normalized.slice(hit.startOffset, hit.endOffset));
    assert.equal(hit.sourceHash, createHash('sha256').update(normalized).digest('hex'));
    assert.ok(result.context.includes(secretFixture));
    assert.ok(!result.context.includes('archivo no seleccionado'));
    assert.equal(execute(...args).stdout, first.stdout, 'identical corpus/input yields identical output');
    const noHit = execute('--query', 'xilofono extraterrestre', '--file', guide);
    assert.equal(noHit.status, 0, noHit.stderr);
    assert.deepEqual(JSON.parse(noHit.stdout).hits, []);
    assert.equal(JSON.parse(noHit.stdout).context, '');
    const strict = execute('--query', 'VPN certificados', '--file', partial, '--min-coverage', '1');
    assert.equal(strict.status, 0);
    assert.deepEqual(JSON.parse(strict.stdout).hits, []);
    const relaxed = execute('--query', 'VPN certificados', '--file', partial, '--min-coverage', '0');
    assert.equal(relaxed.status, 0);
    assert.equal(JSON.parse(relaxed.stdout).hits.length, 1);
    assert.equal(execute('--query', 'VPN').status, 2);
    assert.equal(execute('--query', 'VPN', '--file', guide, '--top-k', '100').status, 2);
    const fakePdf = path.join(dir, 'sample.pdf');
    await fs.writeFile(fakePdf, 'VPN');
    assert.equal(execute('--query', 'VPN', '--file', fakePdf).status, 2);
    const badUtf8 = path.join(dir, 'bad.txt');
    await fs.writeFile(badUtf8, Buffer.from([0xff, 0xfe, 0x00]));
    assert.equal(execute('--query', 'VPN', '--file', badUtf8).status, 2);
    const link = path.join(dir, 'link.txt');
    await fs.symlink(guide, link);
    assert.equal(execute('--query', 'VPN', '--file', link).status, 2);
    const large = path.join(dir, 'large.txt');
    await fs.writeFile(large, Buffer.alloc(1024 * 1024 + 1, 'x'));
    assert.equal(execute('--query', 'VPN', '--file', large).status, 2);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('Local RAG exporter validates the artifact ID and leaves native config intact', () => {
  const raw = {
    apiVersion: 'uiep.io/v1', kind: 'RagSystem',
    metadata: { id: 'rag-config', name: 'Config', version: '1.0.0' },
    spec: { bindings: [], retrieval: { topK: 5, minScore: 0.83 }, citations: { format: '[n]' } },
  };
  const manifest = buildLocalRagFiles(raw).find((file) => file.path.endsWith('/manifest.json'))!;
  assert.deepEqual(JSON.parse(manifest.content).spec.retrieval, raw.spec.retrieval);
  assert.throws(() => buildLocalRagFiles({ ...raw, metadata: { ...raw.metadata, id: '../escape' } }), /Invalid RagSystem/);
});
