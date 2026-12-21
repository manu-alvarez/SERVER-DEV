/** Portable Node.js contract lab. Contract values remain data in contract.json. */
export const SOURCE_VALIDATOR = String.raw`'use strict';
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
function validate(fields, input) {
  const values = Object.create(null), errors = [];
  if (!record(input)) return { ok: false, values, errors: [{ field: '$', reason: 'object_required' }] };
  const names = new Set(fields.map(f => f.name));
  for (const key of Object.keys(input)) if (!names.has(key)) errors.push({ field: key, reason: 'unknown_field' });
  for (const field of fields) {
    const value = own(input, field.name) ? input[field.name] : undefined;
    const error = reason => errors.push({ field: field.name, reason });
    if (value === undefined || value === null || value === '') {
      if (field.required !== false) error('required');
      continue;
    }
    const valid = field.type === 'array' ? Array.isArray(value) : field.type === 'object' ? record(value) :
      field.type === 'number' ? typeof value === 'number' && Number.isFinite(value) : typeof value === field.type;
    if (!valid) { error('expected_' + field.type); continue; }
    for (const c of field.constraints ?? []) {
      if (c.kind === 'min' && value < c.value) error('min');
      if (c.kind === 'max' && value > c.value) error('max');
      if (c.kind === 'maxLength' && value.length > c.value) error('maxLength');
      if (c.kind === 'enum' && !c.value.split('|').includes(value)) error('enum');
      if (c.kind === 'pattern' && !new RegExp(c.value, 'u').test(value)) error('pattern');
    }
    values[field.name] = value;
  }
  return { ok: errors.length === 0, values, errors };
}
function fromQuery(fields, params) {
  const output = Object.create(null);
  const map = new Map(fields.map(f => [f.name, f]));
  for (const [name, raw] of params) {
    if (own(output, name)) throw Error('duplicate_query_field');
    const type = map.get(name)?.type;
    if (type === 'number' && raw.trim() && Number.isFinite(Number(raw))) output[name] = Number(raw);
    else if (type === 'boolean' && ['true', 'false'].includes(raw)) output[name] = raw === 'true';
    else if (type === 'object' || type === 'array') {
      try { output[name] = JSON.parse(raw); } catch { output[name] = raw; }
    } else output[name] = raw;
  }
  return output;
}
module.exports = { validate, fromQuery };
`;

export const SOURCE_SERVER = String.raw`'use strict';
const http = require('node:http');
const { readFileSync } = require('node:fs');
const { timingSafeEqual } = require('node:crypto');
const path = require('node:path');
const contract = require('./contract.json');
const { validate, fromQuery } = require('./validator');
const maxBody = 64 * 1024;
const endpoints = contract.spec.endpoints;
const fixed = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/assets/style.css', ['public/style.css', 'text/css; charset=utf-8']],
  ['/assets/app.js', ['public/app.js', 'text/javascript; charset=utf-8']],
  ['/contract.json', ['contract.json', 'application/json; charset=utf-8']],
]);
function reply(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'" });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}
function auth(req, env) {
  if (contract.spec.auth.type === 'none') return true;
  const token = env.SOURCE_PROJECT_TOKEN;
  if (typeof token !== 'string' || token.length < 16) return false;
  const expected = Buffer.from('Bearer ' + token), actual = Buffer.from(req.headers.authorization ?? '');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
async function body(req) {
  if ((req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') {
    if (req.headers['content-length'] || req.headers['transfer-encoding']) throw Object.assign(Error('json_content_type_required'), { status: 415 });
    return {};
  }
  if (Number(req.headers['content-length'] || 0) > maxBody) {
    req.resume(); throw Object.assign(Error('payload_too_large'), { status: 413 });
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, settled = false;
    req.on('data', chunk => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBody) {
        settled = true; chunks.length = 0;
        reject(Object.assign(Error('payload_too_large'), { status: 413 }));
      } else chunks.push(chunk);
    });
    req.once('end', () => {
      if (settled) return;
      settled = true;
      try { resolve(size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(Object.assign(Error('invalid_json'), { status: 400 })); }
    });
    req.once('error', err => { if (!settled) { settled = true; reject(err); } });
  });
}
function createServer(env = process.env) {
  const windows = new Map();
  function rateAllow(ep) {
    if (!ep.rateLimit) return true;
    const now = Date.now(), limit = ep.rateLimit;
    let record = windows.get(ep.id);
    if (!record || now - record.start >= limit.windowMs) { record = { start: now, count: 0 }; windows.set(ep.id, record); }
    return ++record.count <= limit.max;
  }
  return http.createServer({ requestTimeout: 10000, headersTimeout: 8000, maxHeaderSize: 16384 }, async (req, res) => {
    try {
      const host = req.headers.host ?? '';
      if (!/^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/.test(host)) return reply(res, 403, { error: 'local_host_required' });
      if (typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//')) return reply(res, 400, { error: 'invalid_path' });
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && fixed.has(url.pathname)) {
        const [file, type] = fixed.get(url.pathname), contents = readFileSync(path.join(__dirname, file), 'utf8');
        return reply(res, 200, type.startsWith('application/json') ? JSON.parse(contents) : contents, type);
      }
      if (req.method === 'GET' && url.pathname === '/health')
        return reply(res, 200, { ok: true, mode: 'contract-lab', origin: contract.metadata.id + '@' + contract.metadata.version });
      let ep;
      const responseCheck = url.pathname === '/__uiep/validate-response';
      if (responseCheck) {
        if (req.method !== 'POST') return reply(res, 405, { error: 'method_not_allowed' });
        ep = endpoints.find(e => e.id === url.searchParams.get('endpoint'));
      } else {
        const matches = endpoints.filter(e => e.path === url.pathname);
        if (!matches.length) return reply(res, 404, { error: 'unknown_endpoint' });
        ep = matches.find(e => e.method === req.method);
        if (!ep) return reply(res, 405, { error: 'method_not_allowed', allowed: matches.map(e => e.method) });
      }
      if (!ep) return reply(res, 404, { error: 'unknown_endpoint' });
      if (!auth(req, env)) return reply(res, 401, { error: 'local_preview_token_required' });
      if (!responseCheck && !rateAllow(ep)) return reply(res, 429, { error: 'rate_limited' });
      const fields = responseCheck ? ep.response : ep.request;
      let input;
      try { input = req.method === 'GET' ? fromQuery(fields, url.searchParams) : await body(req); }
      catch (err) { return reply(res, err.status || 422, { error: err.message }); }
      const result = validate(fields, input);
      if (!result.ok) return reply(res, 422, { error: 'contract_validation_failed', details: result.errors });
      if (responseCheck) return reply(res, 200, { endpoint: ep.id, mode: 'response-validation', valid: true, validated: result.values });
      if (ep.agentBinding) return reply(res, 501, { endpoint: ep.id, error: 'agent_integration_required', validated: result.values, businessImplemented: false });
      return reply(res, 200, { endpoint: ep.id, mode: 'request-validation', validated: result.values, businessImplemented: false });
    } catch { if (!res.headersSent) reply(res, 500, { error: 'internal_error' }); }
  });
}
if (require.main === module) {
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('Invalid PORT');
  const server = createServer();
  server.listen(port, '127.0.0.1', () => console.log('Contract Lab on http://127.0.0.1:' + server.address().port));
}
module.exports = { createServer };
`;

export const SOURCE_HTML = `<!doctype html>
<html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>UIEP · API Contract Lab</title><link rel="stylesheet" href="/assets/style.css">
<main><header><span>UIEP · ENTORNO LOCAL</span><h1 id="title">API Contract Lab</h1><p>Explora y valida el contrato API sin ejecutar negocio, agentes ni conexiones externas.</p></header>
<section class="panel"><h2>Contrato</h2><p id="description"></p><label>Endpoint<select id="endpoint"></select></label><p id="summary"></p>
<label>Operación<select id="mode"><option value="request">Validar solicitud</option><option value="response">Validar respuesta de ejemplo</option></select></label>
<label id="auth-box" hidden>Token local del laboratorio<input id="token" type="password" autocomplete="off"></label>
<h3>Campos declarados</h3><div id="fields"></div><label>Entrada (JSON)<textarea id="payload" rows="8">{}</textarea></label>
<button id="run" type="button">Validar</button></section>
<section class="panel"><h2>Resultado</h2><p id="status" role="status">Carga un endpoint y valida una entrada.</p><pre id="result"></pre></section></main>
<script src="/assets/app.js"></script></html>`;

export const SOURCE_CSS = `*{box-sizing:border-box}body{margin:0;background:#080e1a;color:#ecf5ff;font:16px/1.5 system-ui,sans-serif}main{max-width:1000px;margin:auto;padding:2rem}header{border-bottom:1px solid #264a87;padding-bottom:1rem;margin-bottom:1rem}header span{font-size:.77rem;letter-spacing:.18em;color:#57c9ff}h1{font-size:clamp(2rem,4vw,3rem);margin:.35em 0}h2{margin-top:0}.panel{padding:1.4rem;margin-bottom:1rem;border:1px solid #29446c;border-radius:12px;background:#111b2d}label{display:block;margin:.8rem 0}select,input,textarea{display:block;width:100%;margin-top:.3rem;background:#060b14;color:inherit;border:1px solid #365578;border-radius:6px;padding:.65rem;font:inherit}textarea,pre{font:14px/1.5 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere}button{padding:.75rem 1.4rem;border:0;border-radius:6px;background:#45c4ee;color:#021323;font-weight:700;cursor:pointer}button:disabled{opacity:.5}.panel p{color:#bacbe0}#fields{font:14px/1.5 ui-monospace,monospace}.field{padding:.25rem 0;border-bottom:1px solid #263a56}[hidden]{display:none}@media(max-width:600px){main{padding:1rem}.panel{padding:1rem}}`;

export const SOURCE_UI = String.raw`'use strict';
const $ = id => document.getElementById(id);
let contract;
function endpoint() { return contract.spec.endpoints.find(e => e.id === $('endpoint').value); }
function update() {
  const ep = endpoint(), fields = $('mode').value === 'response' ? ep.response : ep.request;
  $('summary').textContent = ep.summary + (ep.agentBinding ? ' · Agente declarado (no conectado a este laboratorio)' : '');
  $('fields').replaceChildren();
  for (const field of fields) {
    const line = document.createElement('div');
    line.className = 'field';
    line.textContent = field.name + ': ' + field.type + (field.required ? ' · obligatorio' : ' · opcional') +
      (field.constraints?.length ? ' · ' + field.constraints.map(c => c.kind + '=' + c.value).join(', ') : '');
    $('fields').append(line);
  }
  $('payload').value = '{}';
}
async function init() {
  contract = await (await fetch('/contract.json')).json();
  $('title').textContent = contract.spec.title || contract.metadata.name;
  $('description').textContent = 'Validación local · ' + contract.metadata.id + '@' + contract.metadata.version;
  $('auth-box').hidden = contract.spec.auth.type === 'none';
  for (const ep of contract.spec.endpoints) {
    const option = document.createElement('option');
    option.value = ep.id; option.textContent = ep.method + ' ' + ep.path;
    $('endpoint').append(option);
  }
  $('endpoint').addEventListener('change', update);
  $('mode').addEventListener('change', update);
  update();
}
$('run').addEventListener('click', async () => {
  $('run').disabled = true;
  try {
    const ep = endpoint(), data = JSON.parse($('payload').value);
    const responseCheck = $('mode').value === 'response';
    const method = responseCheck ? 'POST' : ep.method;
    let url = responseCheck ? '/__uiep/validate-response?endpoint=' + encodeURIComponent(ep.id) : ep.path;
    const headers = { 'content-type': 'application/json' };
    if ($('token').value) headers.authorization = 'Bearer ' + $('token').value;
    if (method === 'GET') {
      const query = new URLSearchParams(Object.entries(data).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
      if (query.size) url += '?' + query.toString();
    }
    const response = await fetch(url, { method, headers, ...(method === 'GET' ? {} : { body: JSON.stringify(data) }) });
    $('status').textContent = 'HTTP ' + response.status + ' · Resultado del laboratorio';
    $('result').textContent = JSON.stringify(await response.json(), null, 2);
  } catch (error) { $('status').textContent = 'No se pudo validar'; $('result').textContent = String(error.message); }
  finally { $('run').disabled = false; }
});
init().catch(error => { $('status').textContent = String(error.message); $('run').disabled = true; });
`;

export const SOURCE_TEST = String.raw`'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('../server');
const { validate } = require('../validator');
const contract = require('../contract.json');
test('portable project: validation engine handles real constraints and rejects unknown fields', () => {
  const fields = [{ name: 'value', type: 'number', required: true, constraints: [{ kind: 'min', value: 2 }] }];
  assert.equal(validate(fields, { value: 3 }).ok, true);
  assert.equal(validate(fields, { value: 1 }).ok, false);
  assert.equal(validate(fields, { value: 3, unknown: true }).ok, false);
});
test('portable project: real loopback server and contract explorer', async () => {
  const labFixture = { bearer: 'local-test-only-contract-token' };
  const token = labFixture.bearer;
  const server = createServer({ SOURCE_PROJECT_TOKEN: token }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    assert.equal((await (await fetch(base + '/health')).json()).ok, true);
    assert.ok((await (await fetch(base + '/')).text()).includes('API Contract Lab'));
    assert.equal((await (await fetch(base + '/contract.json')).json()).metadata.id, contract.metadata.id);
    let missing = '/__uiep-missing';
    while (contract.spec.endpoints.some(e => e.path === missing)) missing += '-x';
    assert.equal((await fetch(base + missing)).status, 404);
    const ep = contract.spec.endpoints[0], opts = { method: ep.method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, ...(ep.method === 'GET' ? {} : { body: '{}' }) };
    const response = await fetch(base + ep.path, opts);
    assert.ok([200, 422, 501].includes(response.status), 'contract endpoint exists and is not simulated');
    if (contract.spec.auth.type !== 'none') {
      const noAuth = await fetch(base + ep.path, { ...opts, headers: { 'content-type': 'application/json' } });
      assert.equal(noAuth.status, 401);
    }
  } finally { await new Promise(resolve => server.close(resolve)); }
});
`;
