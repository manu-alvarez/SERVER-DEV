import type { ArtifactSummary, ExecutionRecord, SandboxStatus, SpecSummary } from '../../lib/api'

export const artifactRef = (a: Pick<ArtifactSummary, 'kind' | 'id' | 'version'>) => `${a.kind}/${a.id}@${a.version}`
export const artifactFromQuery = (p: URLSearchParams) => p.get('kind') && p.get('id') && p.get('version')
  ? `${p.get('kind')}/${p.get('id')}@${p.get('version')}` : ''
export const sandboxReady = (s: SandboxStatus | null) => s?.configured === true && s.healthy === true
export const allowed = (permissions: string[] | null, permission: string) => permissions?.includes(permission) === true
export const validTimeout = (v: string) => /^\d+$/.test(v) && Number.isInteger(Number(v)) && Number(v) >= 2000 && Number(v) <= 300000
export const behaviorKind = (kind?: string) => kind === 'EvaluationDataset' || kind === 'Harness'
export const deployable = (artifact?: ArtifactSummary) => !!artifact && ['AgenticApp', 'ApiPlatform'].includes(artifact.kind) && ['generated', 'tested', 'ready', 'deployed'].includes(artifact.lifecycle)

const record = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
export function contractEndpoints(doc: Record<string, unknown> | undefined): Array<{ id: string; method: string; path: string }> {
  const endpoints = record(doc?.spec)?.endpoints
  if (!Array.isArray(endpoints)) return []
  return endpoints.flatMap(e => {
    const o = record(e)
    return o && typeof o.id === 'string' && typeof o.method === 'string' && typeof o.path === 'string'
      ? [{ id: o.id, method: o.method, path: o.path }] : []
  })
}
export function behaviorEvidence(run: ExecutionRecord | null, expected: Pick<ArtifactSummary, 'kind' | 'id' | 'version'>, expectedRunId?: string): 'pass' | 'fail' | 'unverified' {
  if (!run || run.runId !== expectedRunId || artifactRef(run.artifact) !== artifactRef(expected)) return 'unverified'
  if (run.status !== 'succeeded') return ['failed', 'timeout', 'cancelled'].includes(run.status) ? 'fail' : 'unverified'
  const result = record(run.result?.body) ?? record(run.result)
  if (!result) return 'unverified'
  if (expected.kind === 'EvaluationDataset') {
    const metrics = record(result.metrics)
    if (!metrics || typeof metrics.cases !== 'number' || metrics.cases < 1 || !Number.isInteger(metrics.cases) || typeof metrics.passed !== 'number' || !Number.isInteger(metrics.passed) || metrics.passed < 0 || metrics.passed > metrics.cases) return 'unverified'
    return result.verdict === 'pass' ? 'pass' : result.verdict === 'fail' ? 'fail' : 'unverified'
  }
  if (expected.kind === 'Harness') {
    const fixtures = result.fixtures
    if (!Array.isArray(fixtures) || !fixtures.length || fixtures.some(f => typeof record(f)?.passed !== 'boolean') || result.total !== fixtures.length) return 'unverified'
    const passed = fixtures.filter(f => record(f)?.passed === true).length
    if (result.passed !== passed) return 'unverified'
    return passed === fixtures.length ? 'pass' : 'fail'
  }
  return 'unverified'
}

export function latestAgents(specs: SpecSummary[]): SpecSummary[] {
  const latest = new Map<string, SpecSummary>()
  const compare = (a: string, b: string) => {
    const [ax, ay, az] = a.split('.').map(Number), [bx, by, bz] = b.split('.').map(Number)
    return ax - bx || ay - by || az - bz
  }
  for (const spec of specs) {
    if (spec.kind !== 'Agent') continue
    const old = latest.get(spec.id)
    if (!old || compare(spec.version, old.version) > 0) latest.set(spec.id, spec)
  }
  return [...latest.values()].sort((a, b) => a.id.localeCompare(b.id))
}
export function jsonObject(text: string): Record<string, unknown> | null {
  try { return record(JSON.parse(text)) } catch { return null }
}
