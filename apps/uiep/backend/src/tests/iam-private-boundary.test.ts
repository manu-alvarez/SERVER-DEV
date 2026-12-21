// Synthetic test data only; never loaded by the application runtime.
const fixtures = {
  iamSigning: 'fixture-only-iam-secret-v2-abcdefghijklmnopqrstuvwxyz',
  consolePassword: 'fixture-only-shared-password',
  runtimeBearer: 'fixture-only-runtime-token',
};

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test, after } from 'node:test';
import { promises as fs } from 'node:fs';
import './helpers/test-env';
import { createApp } from '../app';
import { createUser, deleteUser, verifyUserToken, signUserToken, permissionsOf, canSeeTenant, USER_COOKIE_NAME } from '../services/iam.service';
import type { AddressInfo } from 'node:net';

const secret = fixtures.iamSigning;
const password = fixtures.consolePassword;
const user = { id: 'usr-alice-user', username: 'alice-user', tenantId: 'tenant-alpha', role: 'admin' as const };
const issue = () => signUserToken(user);
const forge = (key: string) => {
  const body = Buffer.from(JSON.stringify({ ...user, exp: Date.now() + 60_000 })).toString('base64url');
  return body + '.' + createHmac('sha256', key).update(body).digest('base64url');
};
let server: ReturnType<ReturnType<typeof createApp>['listen']> | undefined;
after(async () => { if (server) await new Promise<void>((r) => server!.close(() => r())); await fs.rm(process.env.DATA_DIR!, {recursive:true,force:true}); });

test('IAM v2 refuses empty/short secrets, invalid roles and platform account tenancy; account deletion revokes signed tokens', async () => {
  delete process.env.UIEP_SESSION_SECRET;
  assert.equal(verifyUserToken(forge('')), null);
  assert.throws(issue, /iam_session_unavailable/);
  process.env.UIEP_SESSION_SECRET = 'short';
  assert.equal(verifyUserToken(forge('short')), null);
  process.env.UIEP_SESSION_SECRET = secret;
  assert.equal((await createUser({ username: 'invalid-role', password, tenantId: 'tenant-alpha', role: '__proto__' as never }, 'fixture')).ok, false);
  assert.equal((await createUser({ username: 'reserved-admin', password, tenantId: 'platform', role: 'admin' }, 'fixture')).ok, false);
  assert.equal((await createUser({ ...user, password }, 'fixture')).ok, true);
  const token = issue();
  const principal = verifyUserToken(token)!;
  assert.equal(principal.username, user.username);
  assert.equal(permissionsOf(principal).includes('iam:manage'), false);
  assert.equal(canSeeTenant(principal, 'tenant-other'), false);
  assert.equal(verifyUserToken( token+'.extra'), null);
  assert.equal(verifyUserToken(forge(secret)), null, 'legacy v1 token without account revision is rejected');
  assert.throws(() => signUserToken({ ...user, tenantId: 'tenant-other' }), /iam_session_unavailable/);
  assert.equal((await deleteUser(user.username, 'fixture')).ok, true);
  assert.equal(verifyUserToken(token), null);
  assert.equal((await createUser({ ...user, password }, 'fixture')).ok, true);
  assert.equal(verifyUserToken(token), null, 'recreated account must not revive the old token');
  assert.ok(verifyUserToken(issue()));
});

test('production-like private route boundary: owner auth/CSRF, IAM global-store block, secure session, logout', async () => {
  process.env.UIEP_SESSION_SECRET = secret;
  process.env.UIEP_CONSOLE_PASSWORD = password;
  process.env.UIEP_RUNTIME_TOKEN = fixtures.runtimeBearer;
  server = createApp({ trustProxy: 'loopback', protectLegacy: true }).listen(0, '127.0.0.1');
  await new Promise<void>((r) => { if (server!.listening) r(); else server!.once('listening', r); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const anon = (route:string, init:RequestInit={}) => fetch(base+route, init);
  for (const route of ['/api/specs', '/api/profiles', '/api/templates', '/api/mcp']) assert.equal((await anon(route)).status,401,route);
  for (const route of ['/api/specs','/api/generate','/api/templates','/api/mcp']) assert.equal((await anon(route,{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,401,route);
  const login = await anon('/api/console/auth/login-user',{method:'POST',headers:{'content-type':'application/json','x-forwarded-proto':'https'},body:JSON.stringify({username:user.username,password})});
  assert.equal(login.status,200);
  const full = login.headers.get('set-cookie')!;
  assert.match(full,/HttpOnly/i); assert.match(full,/Secure/i); assert.match(full,/SameSite=Lax/i);
  const cookie = full.split(';')[0]; assert.ok(cookie.startsWith(USER_COOKIE_NAME+'='));
  assert.equal((await anon('/api/specs',{headers:{cookie}})).status,401);
  assert.equal((await anon('/api/console/engineering/catalog',{headers:{cookie}})).status,200);
  for (const route of ['/api/console/engineering/artifacts','/api/console/engineering/projects','/api/console/engineering/exports','/api/console/engineering/generations','/api/console/iam/users']) assert.equal((await anon(route,{headers:{cookie}})).status,403,route);
  const userMutation = await anon('/api/console/engineering/generate',{method:'POST',headers:{cookie,'content-type':'application/json','x-uiep-console':'1'},body:'{}'});
  assert.equal(userMutation.status,403);
  const logout = await anon('/api/console/auth/logout',{method:'POST',headers:{cookie}});
  assert.ok(logout.headers.get('set-cookie')!.includes(USER_COOKIE_NAME+'='));
  const owner = await anon('/api/console/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password})});
  assert.equal(owner.status,200);const ownerCookie = owner.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await anon('/api/specs',{headers:{cookie:ownerCookie}})).status,200);
  assert.equal((await anon('/api/templates',{method:'POST',headers:{cookie:ownerCookie,'content-type':'application/json'},body:'{}'})).status,403);
  assert.equal((await anon('/api/specs',{headers:{authorization:'Bearer fixture-only-runtime-token'}})).status,200);
  assert.equal((await anon('/api/specs',{headers:{origin:'https://example.invalid'}})).headers.get('access-control-allow-origin'),null);
  delete process.env.UIEP_SESSION_SECRET;
  assert.equal((await anon('/api/console/auth/login-user',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:user.username,password})})).status,503);
  process.env.UIEP_SESSION_SECRET = secret;
  const attempt = () => anon('/api/console/auth/login-user',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:user.username,password:'wrong'})});
  assert.equal((await attempt()).status,401); assert.equal((await attempt()).status,401); assert.equal((await attempt()).status,429);
});
