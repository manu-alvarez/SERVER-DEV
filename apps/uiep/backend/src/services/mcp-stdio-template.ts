/**
 * Deterministic, dependency-free external MCP stdio adapter. Export ONLY;
 * does not execute generated code in UIEP. Official protocol:
 * https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning
 * https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle
 */
export const MCP_STDIO_SOURCE = String.raw`import { readFileSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
const modern = '2026-07-28';
const legacy = ['2025-11-25', '2025-06-18', '2024-11-05'];
const supported = [modern, ...legacy];
const prefix = 'io.modelcontextprotocol/';
const info = { name: manifest.spec.serverId, version: manifest.metadata.version };
const configuredTools = new Map(manifest.spec.tools.filter(t => t.exposed).map(t => [t.name, t]));
const prompts = new Map(manifest.spec.prompts.map(p => [p.name, p]));
const capabilities = { tools: { listChanged: false }, ...(prompts.size ? { prompts: { listChanged: false } } : {}) };
const maxFrame = 1024 * 1024;
const maxInflight = 8;
const active = new Map();
let legacyState = 'new';
let shuttingDown = false;
let nextUpstreamId = 0;

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validId = id => typeof id === 'string' || (typeof id === 'number' && Number.isSafeInteger(id));
const write = message => {
  if (!shuttingDown) process.stdout.write(JSON.stringify(message) + '\n');
};
class RpcError extends Error {
  constructor(code, message, data) { super(message); this.code = code; this.data = data; }
}
const fail = (code, message, data) => { throw new RpcError(code, message, data); };
const errorReply = (id, err) => {
  const error = err instanceof RpcError ? err : new RpcError(-32603, 'Internal error');
  return { jsonrpc: '2.0', ...(validId(id) ? { id } : { id: null }), error: { code: error.code, message: error.message, ...(error.data === undefined ? {} : { data: error.data }) } };
};

function upstreamConfig() {
  const raw = process.env.UIEP_MCP_URL;
  const token = process.env.UIEP_RUNTIME_TOKEN;
  if (!raw || typeof token !== 'string' || token.length < 8) fail(-32603, 'UIEP_MCP_URL and UIEP_RUNTIME_TOKEN must be configured');
  let url;
  try { url = new URL(raw); } catch { fail(-32603, 'Invalid UIEP_MCP_URL'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/api/mcp-server') {
    fail(-32603, 'UIEP_MCP_URL requires HTTPS (or loopback HTTP), exact /api/mcp-server path, no inline credentials');
  }
  return { url, token };
}

async function boundedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) fail(-32603, 'Empty upstream response');
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxFrame) { await reader.cancel(); fail(-32603, 'Oversized upstream response'); }
      chunks.push(Buffer.from(value));
    }
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!record(value)) fail(-32603, 'Invalid upstream response');
    return value;
  } finally { reader.releaseLock(); }
}

async function rpc(method, params, signal) {
  const { url, token } = upstreamConfig();
  const id = ++nextUpstreamId;
  const response = await fetch(url, {
    method: 'POST', redirect: 'error',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  }).catch(() => fail(-32603, 'UIEP upstream unavailable or timed out'));
  if (!response.ok) fail(-32603, 'UIEP upstream request failed');
  const body = await boundedJson(response);
  if (body.jsonrpc !== '2.0' || body.id !== id || !record(body.result) || body.error)
    fail(-32603, 'UIEP upstream rejected the operation');
  return body.result;
}

async function availableTools(signal) {
  const result = await rpc('tools/list', {}, signal);
  if (!Array.isArray(result.tools)) fail(-32603, 'Invalid upstream tool list');
  const upstream = new Map(result.tools.filter(t => record(t) && typeof t.name === 'string' &&
    record(t.inputSchema) && t.inputSchema.type === 'object').map(t => [t.name, t]));
  return [...configuredTools.values()].filter(t => upstream.has(t.sourceToolId))
    .map(t => ({ name: t.name, ...(typeof t.description === 'string' && t.description ? { description: t.description } : {}),
      inputSchema: upstream.get(t.sourceToolId).inputSchema }));
}

function modernRequest(params) {
  return record(params._meta) && Object.keys(params._meta).some(key => key.startsWith(prefix));
}

function checkModern(params) {
  const meta = params._meta;
  if (!record(meta) || typeof meta[prefix + 'protocolVersion'] !== 'string')
    fail(-32602, 'Missing protocol version metadata');
  const requested = meta[prefix + 'protocolVersion'];
  if (requested !== modern) fail(-32022, 'Unsupported protocol version', { supported, requested });
  if (!record(meta[prefix + 'clientCapabilities'])) fail(-32602, 'Missing clientCapabilities metadata');
}
function modernResult(payload) { return { ...payload, resultType: 'complete', _meta: { [prefix + 'serverInfo']: info } }; }

async function perform(method, params, signal) {
  switch (method) {
    case 'ping': return {};
    case 'tools/list':
      if (params.cursor !== undefined) fail(-32602, 'Unknown cursor');
      return { tools: await availableTools(signal) };
    case 'tools/call': {
      if (typeof params.name !== 'string' || (params.arguments !== undefined && !record(params.arguments)))
        fail(-32602, 'Invalid tool parameters');
      const tool = configuredTools.get(params.name);
      if (!tool) fail(-32602, 'Tool not exposed by this manifest');
      // Both the export allowlist AND live backend allowlist must include it.
      const current = await availableTools(signal);
      if (!current.some(t => t.name === params.name)) fail(-32602, 'Tool not exposed by upstream');
      const result = await rpc('tools/call', { name: tool.sourceToolId, arguments: params.arguments ?? {} }, signal);
      if (!Array.isArray(result.content) || !result.content.every(x => record(x) && x.type === 'text' && typeof x.text === 'string') ||
          typeof result.isError !== 'boolean') fail(-32603, 'Invalid upstream tool response');
      return { content: result.content, isError: result.isError };
    }
    case 'prompts/list':
      if (!prompts.size) fail(-32601, 'Prompts not declared');
      if (params.cursor !== undefined) fail(-32602, 'Unknown cursor');
      return { prompts: [...prompts.values()].map(p => ({ name: p.name })) };
    case 'prompts/get': {
      if (!prompts.size) fail(-32601, 'Prompts not declared');
      const prompt = prompts.get(params.name);
      if (!prompt || (params.arguments !== undefined && (!record(params.arguments) || Object.keys(params.arguments).length)))
        fail(-32602, 'Unknown prompt or arguments; templates are static');
      return { messages: [{ role: 'user', content: { type: 'text', text: prompt.template } }] };
    }
    default: fail(-32601, 'Method not supported');
  }
}

async function request(msg, signal) {
  const params = msg.params ?? {};
  if (!record(params)) fail(-32602, 'Invalid params');
  if (msg.method === 'server/discover' || modernRequest(params)) {
    checkModern(params);
    if (msg.method === 'server/discover')
      return modernResult({ supportedVersions: supported, capabilities });
    return modernResult(await perform(msg.method, params, signal));
  }
  if (msg.method === 'initialize') {
    if (legacyState !== 'new' || typeof params.protocolVersion !== 'string' || !record(params.capabilities) ||
        !record(params.clientInfo) || typeof params.clientInfo.name !== 'string' || typeof params.clientInfo.version !== 'string')
      fail(-32602, 'Invalid initialize request');
    legacyState = 'initializing';
    return { protocolVersion: legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0], capabilities, serverInfo: info };
  }
  if (msg.method === 'ping') return {};
  if (legacyState !== 'ready') fail(-32602, 'Initialize first or provide modern per-request metadata');
  return perform(msg.method, params, signal);
}

function processLine(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { write(errorReply(null, new RpcError(-32700, 'Parse error'))); return; }
  if (!record(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    write(errorReply(msg?.id, new RpcError(-32600, 'Invalid request')));
    return;
  }
  if (!Object.hasOwn(msg, 'id')) {
    if (msg.method === 'notifications/initialized' && legacyState === 'initializing') legacyState = 'ready';
    if (msg.method === 'notifications/cancelled' && validId(msg.params?.requestId)) {
      const running = active.get(msg.params.requestId);
      if (running) { running.cancelled = true; running.controller.abort(); }
    }
    return; // Notifications have no response or tool side effect.
  }
  if (!validId(msg.id) || active.has(msg.id)) {
    write(errorReply(msg.id, new RpcError(-32600, 'Invalid or duplicate request ID')));
    return;
  }
  if (active.size >= maxInflight) {
    write(errorReply(msg.id, new RpcError(-32603, 'Too many in-flight requests')));
    return;
  }
  const running = { controller: new AbortController(), cancelled: false };
  active.set(msg.id, running);
  request(msg, running.controller.signal)
    .then(result => { if (!running.cancelled) write({ jsonrpc: '2.0', id: msg.id, result }); })
    .catch(err => { if (!running.cancelled) write(errorReply(msg.id, err)); })
    .finally(() => active.delete(msg.id));
}

const decoder = new StringDecoder('utf8');
let buffer = '';
process.stdin.on('data', chunk => {
  buffer += decoder.write(chunk);
  let split;
  while ((split = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, split);
    buffer = buffer.slice(split + 1);
    if (Buffer.byteLength(line) > maxFrame) { write(errorReply(null, new RpcError(-32600, 'Frame too large'))); continue; }
    if (line.trim()) processLine(line);
  }
  if (Buffer.byteLength(buffer) > maxFrame) {
    write(errorReply(null, new RpcError(-32600, 'Frame too large')));
    shutdown();
  }
});
function shutdown() {
  shuttingDown = true;
  process.stdin.pause();
  for (const running of active.values()) running.controller.abort();
}
process.stdin.on('end', shutdown);
process.stdin.on('error', shutdown);
process.stdin.resume();
`;
