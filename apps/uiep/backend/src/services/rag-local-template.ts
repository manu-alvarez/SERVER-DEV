/**
 * Deterministic local text retrieval for portable RagSystem exports.
 * Independent of the native embedding-backed RAG runtime: no network or LLM.
 */
export const RAG_LOCAL_SOURCE = String.raw`import { open, lstat } from 'node:fs/promises';
import { readFileSync, constants } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
const MAX_FILE = 1024 * 1024;
const MAX_TOTAL = 8 * MAX_FILE;
const MAX_FILES = 32;
const MAX_QUERY = 2000;
const CHUNK = 1200;
const OVERLAP = 120;
const extensions = new Set(['.txt', '.md', '.markdown', '.csv', '.json', '.log']);
const stopwords = new Set(('el la los las un una unos unas de del al a y o que como por para con es en se su sus mi tu no hay sobre cual cuales cuando donde quien quiero necesito puedes puedo dime texto the a an and or to of for from with is are be by in on at as my your can could would should what which when where who how need want please about').split(' '));
const hash = text => createHash('sha256').update(text).digest('hex');
function tokenize(text) {
  return (text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter(term => !stopwords.has(term));
}
const fail = message => { throw new Error(message); };
function parseArgs(argv) {
  const files = [];
  let query, topK = manifest.spec.retrieval.topK, minCoverage = 0.5;
  if (argv.length === 1 && ['--help', '-h'].includes(argv[0])) return null;
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i], value = argv[++i];
    if (value === undefined || value.startsWith('--')) fail('Missing value for ' + key);
    switch (key) {
      case '--file': files.push(value); break;
      case '--query': if (query !== undefined) fail('Duplicate --query'); query = value; break;
      case '--top-k': topK = Number(value); break;
      case '--min-coverage': minCoverage = Number(value); break;
      default: fail('Unknown option: ' + key);
    }
  }
  if (!query?.trim() || query.length > MAX_QUERY) fail('Provide a non-empty --query, at most ' + MAX_QUERY + ' characters');
  if (!files.length || files.length > MAX_FILES) fail('Provide 1 to ' + MAX_FILES + ' explicit --file paths');
  if (!Number.isInteger(topK) || topK < 1 || topK > 20) fail('top-k must be integer 1..20');
  if (!Number.isFinite(minCoverage) || minCoverage < 0 || minCoverage > 1) fail('min-coverage must be 0..1');
  return { files, query, topK, minCoverage };
}

async function ingest(file, remaining) {
  if (!extensions.has(path.extname(file).toLowerCase())) fail('Unsupported local text format: ' + file);
  const initial = await lstat(file);
  if (!initial.isFile() || initial.isSymbolicLink()) fail('Only explicit regular files are accepted: ' + file);
  const limit = Math.min(MAX_FILE, remaining);
  if (initial.size > limit) fail('Document or corpus size limit exceeded: ' + file);
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) fail('Document or corpus size limit exceeded: ' + file);
    const bytes = Buffer.alloc(limit + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const result = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!result.bytesRead) break;
      offset += result.bytesRead;
    }
    if (offset > limit) fail('Document grew beyond allowed size: ' + file);
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset)); }
    catch { fail('File is not valid UTF-8: ' + file); }
    if (text.includes('\0')) fail('Binary/NUL content is not accepted: ' + file);
    return { source: file, text: text.replace(/\r\n?/g, '\n'), bytes: offset };
  } finally { await handle.close(); }
}

function lineAt(starts, offset) {
  let lo = 0, hi = starts.length;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (starts[mid] <= offset) lo = mid; else hi = mid;
  }
  return lo + 1;
}

function safeBoundary(text, offset) {
  if (offset > 0 && offset < text.length && /[\uDC00-\uDFFF]/.test(text[offset]) && /[\uD800-\uDBFF]/.test(text[offset - 1])) return offset - 1;
  return offset;
}

function chunksFor(doc, sourceIndex) {
  const starts = [0];
  for (let i = 0; i < doc.text.length; i++) if (doc.text[i] === '\n') starts.push(i + 1);
  const results = [];
  for (let start = 0; start < doc.text.length;) {
    let end = safeBoundary(doc.text, Math.min(doc.text.length, start + CHUNK));
    if (end < doc.text.length) {
      const breakAt = Math.max(doc.text.lastIndexOf('\n', end - 1), doc.text.lastIndexOf(' ', end - 1));
      if (breakAt >= start + CHUNK / 2) end = breakAt + 1;
    }
    const text = doc.text.slice(start, end);
    const tokens = tokenize(text);
    if (tokens.length) {
      const tf = new Map();
      for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1);
      results.push({ source: doc.source, sourceIndex, sourceHash: doc.hash, startOffset: start, endOffset: end,
        startLine: lineAt(starts, start), endLine: lineAt(starts, Math.max(start, end - 1)),
        length: tokens.length, tf, text });
    }
    if (end === doc.text.length) break;
    start = Math.max(start + 1, safeBoundary(doc.text, end - OVERLAP));
  }
  return results;
}

function retrieve(query, chunks, topK, minCoverage) {
  const terms = [...new Set(tokenize(query))];
  if (!terms.length) fail('Query has no searchable terms');
  if (!chunks.length) return [];
  const n = chunks.length;
  const avg = chunks.reduce((sum, chunk) => sum + chunk.length, 0) / n;
  const weights = new Map();
  for (const term of terms) {
    const df = chunks.reduce((sum, chunk) => sum + Number(chunk.tf.has(term)), 0);
    // BM25 inverse document frequency (strictly positive).
    weights.set(term, Math.log(1 + (n - df + 0.5) / (df + 0.5)));
  }
  const totalWeight = [...weights.values()].reduce((sum, weight) => sum + weight, 0);
  const ranked = [];
  for (const chunk of chunks) {
    let matchedWeight = 0, bm25 = 0;
    const matchedTerms = [];
    for (const [term, weight] of weights) {
      const tf = chunk.tf.get(term);
      if (!tf) continue;
      matchedWeight += weight;
      matchedTerms.push(term);
      bm25 += weight * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * chunk.length / avg));
    }
    const coverage = matchedWeight / totalWeight;
    if (matchedWeight > 0 && coverage >= minCoverage) ranked.push({ ...chunk, coverage, bm25, matchedTerms });
  }
  ranked.sort((a, b) => b.coverage - a.coverage || b.bm25 - a.bm25 ||
    a.sourceIndex - b.sourceIndex || a.startOffset - b.startOffset);
  return ranked.slice(0, topK).map((chunk, i) => ({
    citation: '[' + (i + 1) + ']', source: chunk.source, sourceHash: chunk.sourceHash,
    startLine: chunk.startLine, endLine: chunk.endLine, startOffset: chunk.startOffset, endOffset: chunk.endOffset,
    coverage: Number(chunk.coverage.toFixed(6)), bm25: Number(chunk.bm25.toFixed(6)), matchedTerms: chunk.matchedTerms, text: chunk.text,
  }));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args) {
    process.stdout.write('Usage: node rag.mjs --query "query" --file document.txt [--file other.md] [--top-k 4] [--min-coverage 0.5]\n');
    return;
  }
  let remaining = MAX_TOTAL;
  const documents = [], seen = new Set();
  for (const file of args.files) {
    const resolved = path.resolve(file);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    const doc = await ingest(file, remaining);
    remaining -= doc.bytes;
    doc.hash = hash(doc.text);
    documents.push(doc);
  }
  const chunks = documents.flatMap(chunksFor);
  const hits = retrieve(args.query, chunks, args.topK, args.minCoverage);
  process.stdout.write(JSON.stringify({
    mode: 'lexical-retrieval-only', algorithm: 'idf-weighted-query-coverage+bm25-ranking',
    query: args.query, topK: args.topK, minCoverage: args.minCoverage,
    documents: documents.length, chunks: chunks.length, hits,
    context: hits.map(hit => hit.citation + ' ' + hit.source + ':' + hit.startLine + '-' + hit.endLine + '\n' + hit.text).join('\n\n'),
  }, null, 2) + '\n');
}

main().catch(error => {
  process.stderr.write('Local RAG: ' + error.message + '\n');
  process.exitCode = 2;
});
`;
