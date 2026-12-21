import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import './helpers/test-env';
import { IntegrationSpecV1Schema, API_VERSION, type IntegrationSpecV1 } from '@uiep/agent-spec';
import { prepareConnector, resolveConnectorAddress, addressAllowed } from '../services/integration-policy.service';
import { callIntegration } from '../services/integration.service';

const id = 'policy-test';
const env = 'UIEP_CONNECTOR_SECRET_TEST_POLICY';
const synthetic = 'fixture-auth-token-not-real';
const spec = (baseUrl: string, options: Partial<IntegrationSpecV1['spec']> = {}) => IntegrationSpecV1Schema.parse({
  apiVersion: API_VERSION, kind: 'Integration', metadata: { id, name: id, version: '1.0.0' },
  spec: { type: 'http-api', baseUrl, auth: { type: 'bearer', secretEnv: env }, ...options },
});
const policy = (baseUrl: string, trustedPrivateAddresses: string[] = [], maxRequestBytes = 64) => {
  process.env.UIEP_CONNECTOR_POLICY_JSON = JSON.stringify({ [id]: {
    baseUrl, trustedPrivateAddresses, auth: { type: 'bearer', secretEnv: env },
    routes: ['/echo', '/redirect', '/big', '/slow'].map((path) => ({ path, methods: ['POST'] })),
    maxRequestBytes, maxResponseBytes: 100,
  } });
};
const testUrl = 'https://connector.example';
process.env[env] = synthetic;
test('spec registration grants neither destination nor secret access; exact policy, auth and routes required', () => {
  delete process.env.UIEP_CONNECTOR_POLICY_JSON;
  assert.deepEqual(prepareConnector(spec(testUrl), { method: 'POST', path: '/echo' }), { ok: false, error: 'connector_policy_not_registered' });
  policy(testUrl);
  assert.deepEqual(prepareConnector(spec('https://elsewhere.example'), { method: 'POST', path: '/echo' }), { ok: false, error: 'connector_policy_endpoint_not_allowed' });
  assert.deepEqual(prepareConnector(spec(testUrl, { auth: { type: 'bearer', secretEnv: 'UIEP_RUNTIME_TOKEN' } }), { method: 'POST', path: '/echo' }), { ok: false, error: 'connector_policy_secret_reference_not_allowed' });
  assert.deepEqual(prepareConnector(spec(testUrl, { auth: { type: 'none' } }), { method: 'POST', path: '/echo' }), { ok: false, error: 'connector_policy_auth_not_allowed' });
  assert.deepEqual(prepareConnector(spec(testUrl), { method: 'POST', path: '/unlisted' }), { ok: false, error: 'connector_policy_route_not_allowed' });
  assert.deepEqual(prepareConnector(spec(testUrl), { method: 'DELETE', path: '/echo' }), { ok: false, error: 'connector_policy_route_not_allowed' });
  delete process.env[env];
  assert.deepEqual(prepareConnector(spec(testUrl), { method: 'POST', path: '/echo' }), { ok: false, error: 'connector_policy_secret_missing_or_invalid' });
  process.env[env] = synthetic;
});
test('rejects smuggled paths, headers, oversized request and URLs with embedded credentials', () => {
  policy(testUrl);
  for (const path of ['//evil.example', '/%2fother', '/%2e%2e/echo', '/a/../echo', '/echo?other=1', '/echo#fragment', '/echo\\other', '/%252e%252e/echo']) {
    assert.equal(prepareConnector(spec(testUrl), { method: 'POST', path }).ok, false, path);
  }
  for (const headers of <Array<Record<string, string>>>[{ Cookie: 'inside' }, { Host: 'evil' }, { Authorization: 'other' }, { 'X-Forwarded-Host': 'evil' }, { 'user-agent': 'x\r\ny' }]) {
    assert.equal(prepareConnector(spec(testUrl, { headers }), { method: 'POST', path: '/echo' }).ok, false);
  }
  assert.equal(prepareConnector(spec(testUrl), { method: 'POST', path: '/echo', body: 'a'.repeat(65) }).ok, false);
  assert.equal(prepareConnector(spec('https://user:pass@connector.example'), { method: 'POST', path: '/echo' }).ok, false);
});
test('DNS mixed answers, rebinding attempts, private mapped ranges and non-HTTPS public endpoints blocked offline', async () => {
  policy(testUrl);
  const prepared = prepareConnector(spec(testUrl), { method: 'POST', path: '/echo' });
  assert.ok(prepared.ok);
  if (!prepared.ok) return;
  const signal = AbortSignal.timeout(1000);
  let dnsCalls = 0;
  assert.equal(await resolveConnectorAddress(prepared.plan, signal, async () => [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }]), null);
  const pinned = await resolveConnectorAddress(prepared.plan, signal, async () => {
    dnsCalls++;
    return [{ address: dnsCalls === 1 ? '8.8.8.8' : '127.0.0.1', family: 4 }];
  });
  assert.deepEqual(pinned, { address: '8.8.8.8', family: 4 });
  assert.equal(dnsCalls, 1);
  for (const addr of ['169.254.169.254', '0.0.0.0', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fe80::1', '224.0.0.1', 'fc00::1', '127.0.0.1', '100.64.0.1']) assert.equal(addressAllowed(addr, [], 'https:'), false, addr);
  assert.equal(addressAllowed('169.254.169.254', ['169.254.169.254'], 'http:'), false);
  assert.equal(addressAllowed('127.0.0.1', ['127.0.0.1'], 'http:'), true);
  assert.equal(addressAllowed('8.8.8.8', [], 'http:'), false);
});
test('trusted private socket is exact, redirects are never followed, mirrored secrets redacted, streamed limit and timeout close connection', async () => {
  let calls = 0;
  const server = createServer((req, res) => {
    calls++;
    req.resume();
    if (req.url === '/redirect') { res.writeHead(302, { Location: 'http://127.0.0.1:1/forbidden' }); res.end(); return; }
    if (req.url === '/big') { res.write('a'.repeat(80)); res.end('b'.repeat(40)); return; }
    if (req.url === '/slow') return;
    res.end(JSON.stringify({ auth: req.headers.authorization }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    policy(base);
    assert.equal((await callIntegration(spec(base), { method: 'POST', path: '/echo' })).error, 'connector_policy_address_not_allowed');
    assert.equal(calls, 0);
    policy(base, ['127.0.0.1']);
    const echo = await callIntegration(spec(base), { method: 'POST', path: '/echo' });
    assert.equal(echo.ok, true);
    assert.equal(echo.body, '{"auth":"Bearer [redacted]"}');
    const redirect = await callIntegration(spec(base), { method: 'POST', path: '/redirect' });
    assert.equal(redirect.error, 'connector_redirect_denied');
    const big = await callIntegration(spec(base), { method: 'POST', path: '/big' });
    assert.equal(big.error, 'connector_error_response_limit');
    const timeout = await callIntegration(spec(base, { timeoutMs: 1000 }), { method: 'POST', path: '/slow' });
    assert.equal(timeout.error, 'connector_error_timeout');
    assert.equal(calls, 4);
  } finally { server.closeAllConnections(); server.close(); }
});

test('external cancellation closes already-dispatched pinned HTTP and MCP sockets; does not retry', async () => {
  const { mcpCallTool } = await import('../services/mcp-client.service');
  let calls = 0;
  let closed = 0;
  let entered: (() => void) | undefined;
  const server = createServer((req, res) => {
    calls++;
    req.resume();
    res.on('close', () => { closed++; });
    entered?.();
    // Intentionally never respond; cancellation must close the socket.
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    policy(base, ['127.0.0.1']);
    const first = new AbortController();
    first.abort();
    assert.equal((await callIntegration(spec(base), { method: 'POST', path: '/echo', signal: first.signal })).error, 'connector_policy_cancelled_before_dispatch');
    assert.equal(calls, 0);
    const httpController = new AbortController();
    const httpEntered = new Promise<void>(resolve => { entered = resolve; });
    const httpResult = callIntegration(spec(base), { method: 'POST', path: '/echo', signal: httpController.signal });
    await Promise.race([httpEntered, new Promise<void>((_, reject) => { const t = setTimeout(() => reject(new Error('HTTP fixture not entered')), 1500); t.unref(); })]);
    httpController.abort();
    assert.equal((await httpResult).error, 'connector_error_cancelled');
    // MCP base endpoint suffix is empty, so approve exact /echo base.
    policy(base + '/echo', ['127.0.0.1'], 1024);
    const mcpController = new AbortController();
    const mcpEntered = new Promise<void>(resolve => { entered = resolve; });
    const mcpResult = mcpCallTool(spec(base + '/echo', { type: 'mcp-server' }), 'fixture', {}, mcpController.signal);
    await Promise.race([mcpEntered, new Promise<void>((_, reject) => { const t = setTimeout(() => reject(new Error('MCP fixture not entered')), 1500); t.unref(); })]);
    mcpController.abort();
    assert.match((await mcpResult).error ?? '', /^connector_error_cancelled/);
    for (let i = 0; i < 100 && closed < 2; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(calls, 2);
    assert.equal(closed, 2);
  } finally { server.closeAllConnections(); server.close(); }
});
