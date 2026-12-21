import { validateEngineeringArtifact } from '@uiep/agent-spec';
import { type ZipEntry } from './zip.service';
import { RAG_LOCAL_SOURCE } from './rag-local-template';

export function buildLocalRagFiles(raw: unknown): ZipEntry[] {
  const validated = validateEngineeringArtifact(raw);
  if (!validated.ok || validated.spec.kind !== 'RagSystem') {
    throw new Error('Invalid RagSystem export');
  }
  const doc = validated.spec;
  const prefix = 'rag/' + doc.metadata.id + '@' + doc.metadata.version;
  const readme = [
    '# Portable local retrieval · UIEP RagSystem',
    '',
    'Run with Node.js >= 20 (no additional dependencies). Example:',
    '',
    'node rag.mjs --query "certificados vpn" --file guia.md --file notas.txt',
    '',
    'This program builds an in-memory lexical index from explicit local UTF-8 files.',
    'It returns matching passages with [n] citations, input path, SHA-256 of',
    'LF-normalized text, 1-based line range and zero-based UTF-16 offsets.',
    'The end offset is exclusive. No documents are included automatically.',
    '',
    'IDF-weighted query coverage is a value 0..1, not a probability or',
    'a semantic embedding score. BM25 is the rank tie-breaker. topK defaults',
    'to the RagSystem manifest; --min-coverage defaults to 0.5 and can be',
    'adjusted independently. No-hit queries produce empty context, not generated answers.',
    '',
    'Limits: 32 explicit .txt/.md/.markdown/.csv/.json/.log files, 1 MiB per file,',
    '8 MiB total, 2,000 query characters, 20 maximum hits, no recursion or symlinks.',
    'JSON/CSV are treated as plain text; PDF, Office, OCR, embeddings and LLM',
    'answer synthesis are not included. Output contains the input paths and excerpts;',
    'handle it as private data. No network, credentials, or persistent index.',
    '',
    'The existing UIEP semantic retrieval runtime is unchanged. The manifest',
    'bindings/source IDs remain provenance only and its semantic minScore and',
    'evaluation thresholds are not used in this separate lexical retrieval program.',
    '',
  ].join('\n');
  return [
    { path: prefix + '/manifest.json', content: JSON.stringify(doc, null, 2) + '\n' },
    { path: prefix + '/rag.mjs', content: RAG_LOCAL_SOURCE },
    { path: prefix + '/README.md', content: readme },
  ];
}
