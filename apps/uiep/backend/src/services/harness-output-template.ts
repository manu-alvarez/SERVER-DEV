/** Deterministic contract checks over captured outputs supplied by the user. */
export const HARNESS_OUTPUT_SOURCE = String.raw`import { readFileSync, openSync, readSync, fstatSync, closeSync, constants } from 'node:fs';
import { createHash } from 'node:crypto';

const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
const offline = manifest.spec.offlineChecks;
const MAX_OUTPUT = 64000, MAX_FILE = 8 * 1024 * 1024;
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const idPattern = /^[a-z0-9][a-z0-9-]{2,63}$/;
class InputError extends Error { constructor(code) { super(code); this.code = code; } }
const fail = code => { throw new InputError(code); };
const hash = text => createHash('sha256').update(text, 'utf8').digest('hex');

function configuredCases() {
  if (!offline || offline.version !== 'uiep-output-checks-v1' || !Array.isArray(offline.cases) ||
      !offline.cases.length || offline.cases.length > 100) fail('no_offline_cases');
  const ids = new Set();
  for (const c of offline.cases) {
    if (!record(c) || !idPattern.test(c.id ?? '') || ids.has(c.id) || !Array.isArray(c.checks) || !c.checks.length || c.checks.length > 32)
      fail('invalid_case_manifest');
    ids.add(c.id);
  }
  return offline.cases;
}
function readLocal(file) {
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_FILE) fail('results_file_limit');
    const buf = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buf.length) {
      const n = readSync(fd, buf, offset, buf.length - offset, offset);
      if (!n) break;
      offset += n;
    }
    if (offset > stat.size) fail('results_file_changed');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, offset)));
  } finally { closeSync(fd); }
}
function loadResults(raw, cases) {
  if (!record(raw) || raw.version !== 'uiep-output-results-v1' || !Array.isArray(raw.results) ||
      raw.results.length > 100 || Object.keys(raw).some(key => !['version', 'results'].includes(key))) fail('invalid_results');
  const known = new Set(cases.map(item => item.id)), outputs = new Map();
  for (const row of raw.results) {
    if (!record(row) || typeof row.caseId !== 'string' || typeof row.output !== 'string' ||
        row.output.length > MAX_OUTPUT || Object.keys(row).some(key => !['caseId', 'output'].includes(key))) fail('invalid_result');
    if (!known.has(row.caseId)) fail('unknown_case');
    if (outputs.has(row.caseId)) fail('duplicate_case');
    outputs.set(row.caseId, row.output);
  }
  return outputs;
}
function jsonPointer(value, pointer) {
  if (typeof pointer !== 'string' || pointer.length > 256 || !/^(?:\/(?:[^~/]|~[01])*)*$/.test(pointer)) fail('invalid_pointer');
  if (pointer === '') return { found: true, value };
  for (const raw of pointer.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(value)) {
      if (!/^(?:0|[1-9]\d*)$/.test(key) || !Number.isSafeInteger(Number(key)) || !own(value, key)) return { found: false };
    } else if (!record(value) || !own(value, key)) return { found: false };
    value = value[key];
  }
  return { found: true, value };
}
function jsonType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number' && !Number.isFinite(value)) return 'nonfinite';
  return typeof value;
}
function evaluateCheck(check, output, parsed) {
  const pass = value => ({ passed: Boolean(value), reason: value ? 'matched' : 'mismatch' });
  if (!record(check)) fail('invalid_check');
  switch (check.kind) {
    case 'text-equals':
    case 'text-contains':
    case 'text-excludes':
      if (typeof check.value !== 'string' || (check.kind !== 'text-equals' && !check.value)) fail('invalid_check');
      if (check.kind === 'text-equals') return pass(output === check.value);
      return pass(check.kind === 'text-contains' ? output.includes(check.value) : !output.includes(check.value));
    case 'max-chars':
    case 'min-chars':
      if (!Number.isInteger(check.value) || check.value < 0 || check.value > MAX_OUTPUT) fail('invalid_check');
      return pass(check.kind === 'max-chars' ? output.length <= check.value : output.length >= check.value);
    case 'json-valid': return { passed: parsed.ok, reason: parsed.ok ? 'matched' : 'invalid_json' };
    case 'json-exists':
    case 'json-absent':
    case 'json-type':
    case 'json-equals': {
      if (!parsed.ok) return { passed: false, reason: 'invalid_json' };
      const found = jsonPointer(parsed.value, check.pointer);
      if (check.kind === 'json-exists') return pass(found.found);
      // Invalid JSON never passes an absence assertion.
      if (check.kind === 'json-absent') return pass(!found.found);
      if (!found.found) return { passed: false, reason: 'missing_pointer' };
      if (check.kind === 'json-type') {
        if (!['object', 'array', 'string', 'number', 'boolean', 'null'].includes(check.value)) fail('invalid_check');
        return pass(jsonType(found.value) === check.value);
      }
      if (!(check.value === null || ['string', 'number', 'boolean'].includes(typeof check.value)) ||
          (typeof check.value === 'number' && !Number.isFinite(check.value))) fail('invalid_check');
      return pass(found.value === check.value);
    }
    default: fail('invalid_check');
  }
}
function evaluate(cases, outputs) {
  const results = cases.map(c => {
    if (!outputs.has(c.id)) return { caseId: c.id, ...(c.label ? { label: c.label } : {}), passed: false, reason: 'missing_output',
      checks: c.checks.map((check, index) => ({ index, kind: check.kind, passed: false, reason: 'missing_output' })) };
    const output = outputs.get(c.id);
    let parsed;
    try { parsed = { ok: true, value: JSON.parse(output) }; } catch { parsed = { ok: false }; }
    const checks = c.checks.map((check, index) => ({
      index, kind: check.kind, ...(check.label ? { label: check.label } : {}), ...evaluateCheck(check, output, parsed),
    }));
    return { caseId: c.id, ...(c.label ? { label: c.label } : {}), passed: checks.every(check => check.passed),
      sha256: hash(output), outputChars: output.length, checks };
  });
  const passed = results.filter(c => c.passed).length;
  return { version: 'uiep-output-report-v1', mode: 'captured-output-contract-checks',
    ok: passed === results.length, total: results.length, passed, failed: results.length - passed,
    missing: results.filter(c => c.reason === 'missing_output').length, cases: results };
}
function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === '--help') {
    process.stdout.write('node harness.mjs list\nnode harness.mjs evaluate --results <captured-output.json>\n');
    return;
  }
  const cases = configuredCases();
  if (command === 'list' && !args.length) {
    process.stdout.write(JSON.stringify({ version: offline.version, cases: cases.map(c => ({ caseId: c.id, label: c.label, checkKinds: c.checks.map(x => x.kind) })) }, null, 2) + '\n');
    return;
  }
  if (command !== 'evaluate' || args.length !== 2 || args[0] !== '--results') fail('invalid_cli');
  const report = evaluate(cases, loadResults(readLocal(args[1]), cases));
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (!report.ok) process.exitCode = 1;
}
try { main(); } catch (error) {
  // Never report actual output, expected text, parse excerpts or path contents.
  process.stderr.write(JSON.stringify({ error: error instanceof InputError ? error.code : 'invalid_input' }) + '\n');
  process.exitCode = 2;
}
`;
