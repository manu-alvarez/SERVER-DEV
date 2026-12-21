import { prepareConnector, resolveConnectorAddress } from './integration-policy.service';
import { pinnedConnectorRequest } from './integration-transport.service';
import { getLatestSpec, listSpecs } from './spec-registry.service';
import { audit, recordMetric } from './observability.service';
import type { IntegrationSpecV1 } from '@uiep/agent-spec';

/**
 * integration-service (Fase 7) — registro y ejecución de integraciones.
 *
 * · Las IntegrationSpecs viven en el spec-registry existente (kind
 *   'Integration') — mismo versionado/idempotencia que el resto de contratos.
 * · Auth POR REFERENCIA: el spec guarda el NOMBRE de la env var; el valor se
 *   resuelve SOLO en el proceso del servidor y jamás se registra ni devuelve.
 * · Circuit breaker por integración: N fallos consecutivos (5) abren el
 *   circuito durante un cooldown (60 s) → fallo explícito rápido (sin
 *   martillear al proveedor); los éxitos lo cierran.
 * · Invariante anti-SSRF del conector: la URL la define el OPERADOR en la
 *   ToolSpec/integración (host+path); el dato del AGENTE viaja como body/
 *   query VALUE — nunca construye el destino.
 */

export async function getIntegration(integrationId: string): Promise<IntegrationSpecV1 | null> {
  const envelope = await getLatestSpec(integrationId);
  if (!envelope || (envelope as { kind?: string }).kind !== 'Integration') {
    return null;
  }
  return envelope as unknown as IntegrationSpecV1;
}

export async function listIntegrations(): Promise<IntegrationSpecV1[]> {
  const summaries = await listSpecs({ kind: 'Integration' });
  const out: IntegrationSpecV1[] = [];
  for (const s of summaries) {
    const doc = await getIntegration(s.id);
    if (doc) {
      out.push(doc);
    }
  }
  return out;
}

/* ── Circuit breaker (por integrationId, en proceso) ──────────────────────── */

const breaker = new Map<string, { failures: number; openedAt: number | null }>();

const FAILURE_THRESHOLD = 5;
const COOLDOWN_MS = 60_000;

function breakerState(id: string): { open: boolean; retryInMs: number } {
  const st = breaker.get(id);
  if (!st || st.openedAt === null) {
    return { open: false, retryInMs: 0 };
  }
  const elapsed = Date.now() - st.openedAt;
  if (elapsed >= COOLDOWN_MS) {
    st.openedAt = null; // semiabierto: se permite el intento
    st.failures = 0;
    return { open: false, retryInMs: 0 };
  }
  return { open: true, retryInMs: COOLDOWN_MS - elapsed };
}

function breakerSuccess(id: string): void {
  breaker.set(id, { failures: 0, openedAt: null });
}

function breakerFailure(id: string): boolean {
  const st = breaker.get(id) ?? { failures: 0, openedAt: null };
  st.failures += 1;
  const opened = st.failures >= FAILURE_THRESHOLD;
  if (opened) {
    st.openedAt = Date.now();
  }
  breaker.set(id, st);
  return opened;
}

export interface ConnectorCallResult {
  ok: boolean
  status?: number
  body?: string
  error?: string
  durationMs: number
}

/** Llamada HTTP del conector con timeout, circuit breaker y auth inyectada
 *  desde la referencia. `path` viene de la CONFIG de la ToolSpec (operador);
 *  los argumentos del agente van en el body (nunca en el destino). */
export async function callIntegration(spec: IntegrationSpecV1, opts: { method: string; path?: string; body?: unknown; signal?: AbortSignal }): Promise<ConnectorCallResult> {
  const started = Date.now();
  if (opts.signal?.aborted) return { ok: false, error: 'connector_policy_cancelled_before_dispatch', durationMs: 0 };
  const st = breakerState(spec.metadata.id);
  if (st.open) {
    recordMetric('integration', spec.metadata.id, { ok: false, latencyMs: 0, error: 'circuit_open' });
    audit({ actor: { kind: 'system' }, action: 'integration.call.circuit_open', correlation: { integrationId: spec.metadata.id }, detail: { retryInSec: Math.ceil(st.retryInMs / 1000) } });
    return { ok: false, error: `circuit_open_retry_in_${Math.ceil(st.retryInMs / 1000)}s`, durationMs: 0 };
  }
  const prepared = prepareConnector(spec, opts);
  if (!prepared.ok) return { ok: false, error: prepared.error, durationMs: Date.now() - started };
  const timeoutMs = spec.spec.timeoutMs ?? 15000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) {
    return { ok: false, error: 'connector_policy_timeout_invalid', durationMs: Date.now() - started };
  }
  const ownTimeout = AbortSignal.timeout(timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, ownTimeout]) : ownTimeout;
  const address = await resolveConnectorAddress(prepared.plan, signal);
  if (opts.signal?.aborted) return { ok: false, error: 'connector_policy_cancelled_before_dispatch', durationMs: Date.now() - started };
  if (!address) return { ok: false, error: signal.aborted ? 'connector_policy_dns_timeout' : 'connector_policy_address_not_allowed', durationMs: Date.now() - started };
  let result;
  try { result = await pinnedConnectorRequest(prepared.plan, address, signal); }
  catch { result = { ok: false as const, error: 'connector_error_transport' }; }
  if (!result.ok) {
    if (opts.signal?.aborted && result.error.startsWith('connector_error')) result = { ok: false as const, error: 'connector_error_cancelled' };
    const opened = breakerFailure(spec.metadata.id);
    const status = 'status' in result ? result.status : undefined;
    recordMetric('integration', spec.metadata.id, { ok: false, latencyMs: Date.now() - started, error: result.error });
    audit({ actor: { kind: 'system' }, action: 'integration.call.error', correlation: { integrationId: spec.metadata.id }, detail: { status, circuitOpened: opened } });
    return { ok: false, status, error: result.error + (opened ? '_circuit_opened' : ''), durationMs: Date.now() - started };
  }
  breakerSuccess(spec.metadata.id);
  recordMetric('integration', spec.metadata.id, { ok: true, latencyMs: Date.now() - started });
  return { ok: true, status: result.status, body: result.body, durationMs: Date.now() - started };
}

/** Health check de una integración (GET baseUrl + healthPath). */
export async function integrationHealth(spec: IntegrationSpecV1): Promise<{ ok: boolean; status?: number; detail: string; durationMs: number }> {
  const r = await callIntegration(spec, { method: 'GET', path: spec.spec.healthPath });
  return {
    ok: r.ok,
    status: r.status,
    durationMs: r.durationMs,
    detail: r.ok ? `accesible (${r.status})` : (r.error ?? 'fallo'),
  };
}
