import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { isIP } from 'node:net';
import { z } from 'zod';
import type { IntegrationSpecV1 } from '@uiep/agent-spec';

const Method = z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const AuthPolicy = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }).strict(),
  z.object({ type: z.literal('bearer'), secretEnv: z.string().regex(/^UIEP_CONNECTOR_SECRET_[A-Z0-9_]{1,60}$/) }).strict(),
  z.object({ type: z.literal('header'), secretEnv: z.string().regex(/^UIEP_CONNECTOR_SECRET_[A-Z0-9_]{1,60}$/), headerName: z.string().regex(/^x-[a-z0-9-]{1,60}$/) }).strict(),
]);
const ConnectorPolicy = z.object({
  baseUrl: z.string().max(500),
  routes: z.array(z.object({ path: z.string().max(500), methods: z.array(Method).min(1).max(7) }).strict()).min(1).max(40),
  auth: AuthPolicy,
  /** A private target is allowed only if its exact IP address is separately pinned. */
  trustedPrivateAddresses: z.array(z.string().max(64)).max(8).optional().default([]),
  maxRequestBytes: z.number().int().min(1).max(262144).optional().default(65536),
  maxResponseBytes: z.number().int().min(1).max(1048576).optional().default(100000),
}).strict();
const Policies = z.record(z.string().regex(/^[a-z0-9-]{1,80}$/), ConnectorPolicy);
type Policy = z.infer<typeof ConnectorPolicy>;
export type PreparedConnector = {
  url: URL; method: string; headers: Record<string, string>; secret?: string;
  body?: string; maxResponseBytes: number; trustedPrivateAddresses: string[];
};
type Preparation = { ok: true; plan: PreparedConnector } | { ok: false; error: string };
const deny = (reason: string): { ok: false; error: string } => ({ ok: false, error: 'connector_policy_' + reason });
const PUBLIC_STATIC_HEADERS = new Set(['accept', 'content-type', 'user-agent']);
const FORBIDDEN_AUTH_PREFIX = /^x-(forwarded|real-ip|host|original|http-method|rewrite|proxy|remote|internal)/i;

function cleanPath(path: string): boolean {
  if (!path.startsWith('/') || path.startsWith('//') || /[\\?#\u0000-\u0020\u007f]/.test(path)) return false;
  try {
    const decoded = decodeURIComponent(path);
    if (/[\\?#\u0000-\u0020\u007f]/.test(decoded) || /%[0-9a-f]{2}/i.test(decoded)) return false;
    if (decoded.split('/').length !== path.split('/').length) return false;
    return !decoded.split('/').some((seg) => seg === '.' || seg === '..');
  } catch { return false; }
}
function parseBase(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
        !cleanPath(url.pathname) || /[\\\u0000-\u0020\u007f]/.test(raw)) return null;
    return url;
  } catch { return null; }
}

/** Spec is user-editable: no operation is authorised solely by its contents.
 * Exact destination/route/auth can only be granted by a server operator policy. */
export function prepareConnector(spec: IntegrationSpecV1, opts: { method: string; path?: string; body?: unknown }): Preparation {
  let policy: Policy | undefined;
  try {
    const policies = Policies.safeParse(JSON.parse(process.env.UIEP_CONNECTOR_POLICY_JSON || '{}'));
    if (!policies.success) return deny('invalid_configuration');
    if (!Object.prototype.hasOwnProperty.call(policies.data, spec.metadata.id)) return deny('not_registered');
    policy = policies.data[spec.metadata.id];
  } catch { return deny('invalid_configuration'); }
  if (!policy) return deny('not_registered');
  const specBase = parseBase(spec.spec.baseUrl);
  const policyBase = parseBase(policy.baseUrl);
  if (!specBase || !policyBase || specBase.href !== policyBase.href) return deny('endpoint_not_allowed');
  const endpoint = specBase.pathname.replace(/\/+$/, '');
  const suffix = opts.path ?? '';
  if (suffix !== '' && !cleanPath(suffix)) return deny('path_invalid');
  const url = new URL(specBase.href);
  url.pathname = (endpoint + suffix) || '/';
  if (!cleanPath(url.pathname)) return deny('path_invalid');
  const method = opts.method.toUpperCase();
  if (!policy.routes.some((r) => cleanPath(r.path) && r.path === url.pathname && r.methods.includes(method as z.infer<typeof Method>))) return deny('route_not_allowed');
  const auth = spec.spec.auth ?? { type: 'none' as const };
  if (auth.type !== policy.auth.type) return deny('auth_not_allowed');
  const headers: Record<string, string> = { 'content-type': 'application/json', 'accept-encoding': 'identity' };
  const names = new Set<string>();
  for (const [k, v] of Object.entries(spec.spec.headers ?? {})) {
    const name = k.toLowerCase();
    if (!PUBLIC_STATIC_HEADERS.has(name) || names.has(name) || typeof v !== 'string' || v.length > 1024 || /[\r\n\u0000]/.test(v)) return deny('header_not_allowed');
    names.add(name);
    headers[name] = v;
  }
  let secret: string | undefined;
  if (policy.auth.type !== 'none') {
    if (auth.secretEnv !== policy.auth.secretEnv) return deny('secret_reference_not_allowed');
    const headerName = policy.auth.type === 'bearer' ? 'authorization' : policy.auth.headerName;
    if ((auth.type === 'header' && (auth.headerName ?? 'x-api-key').toLowerCase() !== headerName) || FORBIDDEN_AUTH_PREFIX.test(headerName)) return deny('auth_header_not_allowed');
    secret = process.env[policy.auth.secretEnv];
    if (!secret || secret.length < 8 || secret.length > 4096 || /[\r\n\u0000]/.test(secret)) return deny('secret_missing_or_invalid');
    headers[headerName] = policy.auth.type === 'bearer' ? 'Bearer ' + secret : secret;
  }
  let body: string | undefined;
  try { body = opts.body === undefined ? undefined : JSON.stringify(opts.body); } catch { return deny('request_body_invalid'); }
  if (body !== undefined && (method === 'GET' || method === 'HEAD')) return deny('request_body_not_allowed');
  if (body !== undefined && Buffer.byteLength(body) > policy.maxRequestBytes) return deny('request_body_too_large');
  return { ok: true, plan: { url, method, headers, secret, body, maxResponseBytes: policy.maxResponseBytes, trustedPrivateAddresses: policy.trustedPrivateAddresses } };
}

function v4Range(address: string, a: string, bits: number): boolean {
  const num = (x: string) => x.split('.').reduce((n, octet) => ((n << 8) | Number(octet)) >>> 0, 0);
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return (num(address) & mask) === (num(a) & mask);
}
const V4_NEVER: Array<[string, number]> = [['0.0.0.0',8],['169.254.0.0',16],['224.0.0.0',4],['240.0.0.0',4]];
const V4_PRIVATE: Array<[string, number]> = [['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['172.16.0.0',12],['192.168.0.0',16]];
const V4_RESERVED: Array<[string, number]> = [['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24]];

/** Public-only by default; only explicit private literal pins may opt in.
 * Public IPv6 is restricted to globally routable unicast, excluding transition and documentation ranges. */
export function addressAllowed(address: string, trusted: string[], protocol: string): boolean {
  const version = isIP(address);
  if (['168.63.129.16', '100.100.100.200', 'fd00:ec2::254'].includes(address.toLowerCase())) return false;
  if (version === 4) {
    if ([...V4_NEVER, ...V4_RESERVED].some(([base,bits]) => v4Range(address,base,bits))) return false;
    if (V4_PRIVATE.some(([base,bits]) => v4Range(address,base,bits))) return trusted.includes(address);
    return protocol === 'https:';
  }
  if (version === 6) {
    const ip = new URL('http://[' + address + ']/').hostname.slice(1, -1).toLowerCase();
    if (ip.startsWith('fd00:ec2:')) return false;
    if (ip === '::1' || /^f[cd]/.test(ip)) return trusted.includes(address);
    // Reject IPv4-mapped addresses, link-local, multicast, unspecified,
    // Teredo, 6to4 and documentation. No trust override for these ranges.
    if (!/^[23][0-9a-f]{3}:/.test(ip) || /^(2001:0*:|2001:db8:|2002:|3fff:)/.test(ip)) return false;
    return protocol === 'https:';
  }
  return false;
}
type Resolver = (host: string) => Promise<LookupAddress[]>;
const resolveAll: Resolver = (hostname) => lookup(hostname, { all: true, verbatim: true });
export async function resolveConnectorAddress(plan: PreparedConnector, signal: AbortSignal, resolver: Resolver = resolveAll): Promise<LookupAddress | null> {
  const host = plan.url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (signal.aborted) return null;
  let addresses: LookupAddress[];
  const version = isIP(host);
  if (version) addresses = [{ address: host, family: version }];
  else {
    let abort: (() => void) | undefined;
    try {
      addresses = await Promise.race([
        resolver(host),
        new Promise<LookupAddress[]>((resolve) => {
          abort = () => resolve([]);
          signal.addEventListener('abort', abort, { once: true });
        }),
      ]);
    } catch { return null; }
    finally { if (abort) signal.removeEventListener('abort', abort); }
  }
  if (signal.aborted || addresses.length === 0 || addresses.some((entry) => isIP(entry.address) !== entry.family || !addressAllowed(entry.address, plan.trustedPrivateAddresses, plan.url.protocol))) return null;
  return addresses[0];
}
