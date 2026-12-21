import { scryptSync, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';
import { promises as fs, readFileSync } from 'node:fs';
import path from 'node:path';
import { audit } from './observability.service';

/**
 * IAM (Misión FINAL) — identidad, tenants y autorización granular v1.
 *
 * · Usuarios: id + tenant + rol + contraseña (scrypt + salt). El ADMIN de
 *   plataforma (UIEP_CONSOLE_PASSWORD) los gestiona — el admin raíz NUNCA
 *   se persiste aquí.
 * · Tenants: separación LÓGICA de recursos por tenantId. Los recursos
 *   'platform' tiene semántica de recurso compartido en el helper histórico;
 *   los endpoints de stores compartidos quedan reservados al admin raíz.
 * · Roles → permisos granulares; la consola restringe registros globales
 *   hasta disponer de workspaces realmente aislados.
 *
 * Persistencia: JSON atómico (tmp+rename) — evaluación M17: el volumen y la
 * concurrencia actuales no justifican migrar a SQL; los writes atómicos y la
 * serialización por mutex del registry son suficientes (decisión registrada
 * en docs/UIEP-DECISIONES.md).
 */

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
const IAM_FILE = path.join(DATA_DIR, 'iam', 'users.json');

export type IamRole = 'admin' | 'operator' | 'viewer';

export interface IamUser {
  id: string;
  username: string;
  tenantId: string;
  role: IamRole;
  passwordSalt: string;
  passwordHash: string;
  createdAt: string;
}

export type IamPermission =
  | 'engineering:read'
  | 'engineering:write'
  | 'executions:run'
  | 'executions:cancel'
  | 'deployments:manage'
  | 'iam:manage';

const ROLE_PERMISSIONS: Record<IamRole, IamPermission[]> = {
  admin: ['engineering:read', 'engineering:write', 'executions:run', 'executions:cancel', 'deployments:manage', 'iam:manage'],
  operator: ['engineering:read', 'engineering:write', 'executions:run', 'executions:cancel', 'deployments:manage'],
  viewer: ['engineering:read'],
};

export const PLATFORM_TENANT = 'platform';

let mutex: Promise<unknown> = Promise.resolve();

async function readUsers(): Promise<IamUser[]> {
  try {
    const raw = JSON.parse(await fs.readFile(IAM_FILE, 'utf8')) as { users?: IamUser[] };
    return Array.isArray(raw.users) ? raw.users : [];
  } catch {
    return [];
  }
}

async function writeUsers(users: IamUser[]): Promise<void> {
  await fs.mkdir(path.dirname(IAM_FILE), { recursive: true });
  const tmp = `${IAM_FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ users }, null, 2), 'utf8');
  await fs.rename(tmp, IAM_FILE);
}

function hashPassword(password: string, salt: string): string {
  return scryptSync(password, salt, 64).toString('hex');
}

const USER_ID_RE = /^[a-z0-9][a-z0-9-]{2,31}$/;
const TENANT_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;

/** Crea un usuario (solo admin de plataforma). Sin lanzar. */
export async function createUser(input: { username: string; password: string; tenantId: string; role: IamRole }, actor: string): Promise<{ ok: true; user: Pick<IamUser, 'id' | 'username' | 'tenantId' | 'role' | 'createdAt'> } | { ok: false; status: 400 | 409; reason: string }> {
  const username = input.username.trim().toLowerCase();
  const tenantId = input.tenantId.trim().toLowerCase();
  if (!USER_ID_RE.test(username)) {
    return { ok: false, status: 400, reason: 'username_inválido (slug 3-32)' };
  }
  if (!TENANT_ID_RE.test(tenantId) || tenantId === PLATFORM_TENANT) {
    return { ok: false, status: 400, reason: 'tenantId_inválido (slug 2-32)' };
  }
  if (!isIamRole(input.role)) {
    return { ok: false, status: 400, reason: 'rol_inválido' };
  }
  if (typeof input.password !== 'string' || input.password.length < 10 || input.password.length > 1024) {
    return { ok: false, status: 400, reason: 'password_debe_tener_10_a_1024_caracteres' };
  }
  const run = mutex.then(async () => {
    const users = await readUsers();
    if (users.some((u) => u.username === username)) {
      return { ok: false as const, status: 409 as const, reason: 'username_ya_existe' };
    }
    const salt = randomBytes(16).toString('hex');
    const user: IamUser = {
      id: `usr-${username}`,
      username,
      tenantId,
      role: input.role,
      passwordSalt: salt,
      passwordHash: hashPassword(input.password, salt),
      createdAt: new Date().toISOString(),
    };
    users.push(user);
    await writeUsers(users);
    audit({ actor: { kind: 'console' }, action: 'iam.user.create', correlation: { targetId: username }, detail: { tenant: tenantId, role: input.role, via: actor } });
    const { passwordHash: _ph, passwordSalt: _ps, ...pub } = user;
    return { ok: true as const, user: pub };
  });
  mutex = run.catch(() => undefined);
  return run;
}

export async function listUsers(): Promise<Array<Pick<IamUser, 'id' | 'username' | 'tenantId' | 'role' | 'createdAt'>>> {
  return (await readUsers()).map(({ passwordHash: _ph, passwordSalt: _ps, ...pub }) => pub);
}

export async function deleteUser(username: string, actor: string): Promise<{ ok: boolean; reason?: string }> {
  const run = mutex.then(async () => {
    const users = await readUsers();
    const idx = users.findIndex((u) => u.username === username);
    if (idx < 0) {
      return { ok: false, reason: 'usuario_no_encontrado' };
    }
    users.splice(idx, 1);
    await writeUsers(users);
    audit({ actor: { kind: 'console' }, action: 'iam.user.delete', correlation: { targetId: username }, detail: { via: actor } });
    return { ok: true };
  });
  mutex = run.catch(() => undefined);
  return run;
}

/** Verifica credenciales y devuelve el perfil público del usuario. */
export function verifyUser(username: string, password: string): { ok: true; user: Pick<IamUser, 'id' | 'username' | 'tenantId' | 'role'> } | { ok: false } {
  // Bounded scrypt and a validated account record; fail closed on corrupt IAM storage.
  if (username.length > 128 || password.length > 1024) return { ok: false };
  const user = currentUser(username.trim().toLowerCase());
  if (!user) return { ok: false };
  const given = Buffer.from(hashPassword(password, user.passwordSalt));
  const expected = Buffer.from(user.passwordHash);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false };
  }
  return { ok: true, user: { id: user.id, username: user.username, tenantId: user.tenantId, role: user.role } };
}

/* ── Sesión de USUARIO (cookie firmada separada de la de consola) ────────── */

const USER_COOKIE = 'uiep_user';
/** Dedicated secret is mandatory for IAM; no predictable fallback to empty or console password. */
function userSessionSecret(): string | null {
  const secret = process.env.UIEP_SESSION_SECRET;
  return secret && Buffer.byteLength(secret, 'utf8') >= 32 ? secret : null;
}
export function iamSessionConfigured(): boolean { return userSessionSecret() !== null; }
function isIamRole(role: unknown): role is IamRole { return role === 'admin' || role === 'operator' || role === 'viewer'; }
function currentUser(username: string): IamUser | null {
  try {
    const users = (JSON.parse(readFileSync(IAM_FILE, 'utf8')) as { users?: IamUser[] }).users;
    if (!Array.isArray(users)) return null;
    const u = users.find((user) => user.username === username);
    if (!u || !isIamRole(u.role) || u.tenantId === PLATFORM_TENANT || !USER_ID_RE.test(u.username) || !TENANT_ID_RE.test(u.tenantId) || u.id !== `usr-${u.username}` || !/^[a-f0-9]{32}$/.test(u.passwordSalt) || !/^[a-f0-9]{128}$/.test(u.passwordHash)) return null;
    return u;
  } catch { return null; }
}
function sessionRevision(user: IamUser, secret: string): string {
  return createHmac('sha256', secret).update(JSON.stringify(['uiep-user-revision-v2', user.id, user.username, user.tenantId, user.role, user.passwordSalt, user.passwordHash, user.createdAt])).digest('base64url');
}
const MAX_USER_TTL_MS = 8 * 3600_000;

export function signUserToken(user: Pick<IamUser, 'id' | 'username' | 'tenantId' | 'role'>, ttlMs = MAX_USER_TTL_MS): string {
  const secret = userSessionSecret();
  const registered = currentUser(user.username);
  if (!secret || !registered || registered.id !== user.id || registered.tenantId !== user.tenantId || registered.role !== user.role || !Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > MAX_USER_TTL_MS) throw new Error('iam_session_unavailable');
  const payload = { id: registered.id, username: registered.username, tenantId: registered.tenantId, role: registered.role, exp: Date.now() + ttlMs, revision: sessionRevision(registered, secret) };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export type UserPrincipal = { id: string; username: string; tenantId: string; role: IamRole; via: 'user-session' | 'console-admin' };

/** Validate signature, token shape, and CURRENT account state; deleted/recreated accounts revoke old tokens. */
export function verifyUserToken(token: string): UserPrincipal | null {
  const secret = userSessionSecret();
  if (!secret || typeof token !== 'string' || token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts.every((part) => /^[a-zA-Z0-9_-]+$/.test(part))) return null;
  const [body, sig] = parts;
  const expected = createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { exp?: number; id?: unknown; username?: unknown; tenantId?: unknown; role?: unknown; revision?: unknown };
    if (typeof payload.exp !== 'number' || !Number.isSafeInteger(payload.exp) || payload.exp <= Date.now() || payload.exp > Date.now() + MAX_USER_TTL_MS || typeof payload.username !== 'string' || typeof payload.revision !== 'string' || !isIamRole(payload.role)) return null;
    const user = currentUser(payload.username);
    if (!user || user.id !== payload.id || user.tenantId !== payload.tenantId || user.role !== payload.role || sessionRevision(user, secret) !== payload.revision) return null;
    return { id: user.id, username: user.username, tenantId: user.tenantId, role: user.role, via: 'user-session' };
  } catch { return null; }
}

export const USER_COOKIE_NAME = USER_COOKIE;

/* ── Autorización por recurso ────────────────────────────────────────────── */

export function permissionsOf(principal: UserPrincipal): IamPermission[] {
  if (principal.via === 'console-admin') {
    return ROLE_PERMISSIONS.admin;
  }
  return isIamRole(principal.role) ? ROLE_PERMISSIONS[principal.role].filter((permission) => permission !== 'iam:manage') : [];
}

/** ¿Puede el principal VER un recurso del tenant dado? */
export function canSeeTenant(principal: UserPrincipal, resourceTenant: string | undefined): boolean {
  const tenant = resourceTenant || PLATFORM_TENANT;
  if (tenant === PLATFORM_TENANT) {
    return true; // los recursos de plataforma son visibles a todos los autenticados
  }
  return principal.tenantId === tenant || principal.via === 'console-admin';
}

/** Aislamiento: un usuario NUNCA ve recursos de otro tenant (salvo platform). */
export function filterByTenant<T extends { tenantId?: string }>(principal: UserPrincipal, items: T[]): T[] {
  return items.filter((r) => canSeeTenant(principal, r.tenantId));
}
