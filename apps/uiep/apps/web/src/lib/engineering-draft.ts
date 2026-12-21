import type { ArtifactSummary, CatalogEntry, EngineeringOutcome } from './api'

export type DraftRef = Pick<ArtifactSummary, 'kind' | 'id' | 'name' | 'version'>
export const refKey = (r: DraftRef): string => `${r.kind}/${r.id}@${r.version}`
export function selectableRefs(refs: DraftRef[], kind: string | null, pinned: boolean): DraftRef[] {
  const unique = new Map<string, DraftRef>()
  for (const ref of refs.filter((r) => r.kind === kind)) {
    const key = pinned ? refKey(ref) : ref.id
    const old = unique.get(key)
    if (!old || ref.version.localeCompare(old.version, undefined, { numeric: true }) > 0) unique.set(key, ref)
  }
  return [...unique.values()]
}
export const presetRefKind = (type: string, browserExtension = false): string | null => ({
  workflow: 'Agent', 'multi-agent-system': 'Agent', 'tool-collection': 'Tool', 'rag-system': 'Agent',
  'mcp-server': 'Tool', harness: 'Agent', framework: 'Agent', application: 'ApiPlatform', 'agentic-app': 'Agent',
  saas: 'Application', 'source-project': browserExtension ? 'Application' : 'ApiPlatform',
}[type] ?? null)

/** Never claim a reference exists merely because a sample id looks plausible. */
export function buildPreset(type: string, ref?: DraftRef, browserExtension = false): unknown | null {
  const required = presetRefKind(type, browserExtension)
  if (required && (!ref || ref.kind !== required)) return null
  const r = ref!
  const component = () => ({ kind: r.kind, id: r.id })
  switch (type) {
    case 'agent': return { name: 'Asistente de revisión', role: 'asistente', objective: 'Revisar texto y proponer mejoras', system: 'Lee el texto, identifica errores y sugiere mejoras sin modificar el original.', memory: { enabled: false, strategy: 'none' } }
    case 'workflow': return { name: 'Flujo de revisión', steps: [{ agent: r.id }] }
    case 'multi-agent-system': return { name: 'Equipo de revisión', members: [{ agent: r.id, role: 'revisor' }, { agent: { generate: { name: 'Verificador de texto', role: 'verificador', objective: 'Comprobar que la revisión conserva el significado', system: 'Compara la revisión con la entrada y señala cambios que alteran el significado.' } }, role: 'verificador' }] }
    case 'prompt-system': return { name: 'Prompts del Control Center', prompts: [{ name: 'Saludo', template: 'Hola {{quien}}.', variables: [{ name: 'quien', type: 'string' }] }], renderPolicy: { maxOutputChars: 200 }, fixtures: [{ name: 'Saludo exacto', targetKind: 'prompt', targetId: 'saludo', vars: { quien: 'Ana' }, expected: 'Hola Ana.' }] }
    case 'tool-collection': return { name: 'Colección de herramientas', tools: [{ toolId: r.id, policy: { approvalRequired: true, maxConcurrency: 1 } }] }
    case 'knowledge-base': return { name: 'Guía de revisión', sources: [{ title: 'Revisión de texto', text: 'Identifica errores y explica las correcciones. Conserva el significado original.' }] }
    case 'rag-system': return { name: 'RAG del Control Center', agents: [r.id], topK: 4 }
    case 'mcp-server': return { serverId: 'tools-mcp', name: 'Herramienta MCP', tools: [r.id] }
    case 'skill-pack': return { name: 'Pack de revisión de texto', skills: [{ id: 'revision-texto', description: 'Revisa textos y señala errores.', instructions: 'Lee el texto, identifica errores y propone correcciones sin modificar el original.', inputs: [{ name: 'texto', type: 'string' }], outputs: [{ name: 'revision', type: 'object' }] }] }
    case 'evaluation': return { name: 'Dataset de revisión', cases: [{ query: '¿Qué es una revisión?', expected: 'Identificar errores y proponer mejoras.' }] }
    case 'harness': return { name: 'Harness de resultados capturados', targets: [r.id], offlineChecks: { version: 'uiep-output-checks-v1', cases: [{ id: 'salida-json', checks: [{ kind: 'json-valid' }, { kind: 'json-type', pointer: '/ok', value: 'boolean' }, { kind: 'json-absent', pointer: '/secret' }] }] } }
    case 'framework': return { name: 'Framework del Control Center', components: [{ type: 'agent', ref: component() }], modules: [] }
    case 'api-platform': return { name: 'API del Control Center', endpoints: [{ id: 'ping', method: 'GET', path: '/api/ping', summary: 'salud del contrato' }] }
    case 'application': return { name: 'App del Control Center', entryModule: 'api', modules: [{ ref: 'api', kind: 'api-platform', componentRef: component() }] }
    case 'agentic-app': return { name: 'App agéntica del Control Center', agents: [{ agent: r.id, role: 'núcleo' }], surfaces: [{ type: 'console' }] }
    case 'saas': return { name: 'SaaS del Control Center', entryModule: 'app', modules: [{ ref: 'app', kind: 'application', componentRef: component() }], roles: [{ name: 'admin', permissions: [] }] }
    case 'source-project': return browserExtension ? { target: 'browser-extension', applicationId: r.id, applicationVersion: r.version, version: '1.0.0' } : { apiId: r.id, apiVersion: r.version, version: '1.0.0' }
    default: return null
  }
}

export function nextStep(portable: CatalogEntry['portableExport'], native: boolean): string {
  switch (portable) {
    case 'agent-skill': return 'Extrae el ZIP y añade la carpeta que contiene SKILL.md a un cliente compatible con Agent Skills. La instalación y los permisos dependen del cliente.'
    case 'mcp-stdio': return 'Extrae el ZIP y sigue su README para conectar el servidor stdio (Node, endpoint autorizado y token por entorno). No publiques el token ni hay instalación automática.'
    case 'lexical-cli': return 'Extrae el ZIP y sigue el README para indexar archivos locales explícitos y consultar citas con Node. Recuperación léxica, sin embeddings ni LLM.'
    case 'contract-lab': return 'Extrae el ZIP: el README distingue API Contract Lab (Node, npm run build, npm test, npm start) de tablero MV3 (carga desempaquetada en Chromium). No crea un backend de negocio ni publica la extensión.'
    case 'prompt-renderer': return 'Extrae el ZIP y usa el CLI de Node documentado en README para render, compose o test literal offline. No llama a un modelo ni evalúa significado.'
    case 'output-harness': return 'Extrae el ZIP y sigue el README para evaluar resultados capturados explícitamente con Node. No invoca agentes ni prueba seguridad semántica. El harness nativo es otra ruta y requiere agente y sandbox.'
    default: return native ? 'El registro conserva la versión. La ejecución nativa requiere su runtime, recursos y permisos disponibles; no implica despliegue público.' : 'El registro y el ZIP contienen un artefacto declarativo. No es una aplicación ejecutable por sí sola ni un despliegue.'
  }
}

export function outcomeQuery(outcome: EngineeringOutcome, generationId: string): string {
  return new URLSearchParams({ kind: outcome.specKind ?? outcome.artifactKind ?? '', id: outcome.id, version: outcome.version, generationId }).toString()
}

/** Drop stale responses even if text is changed and later restored. */
export class DraftRevision {
  private n = 0
  change(): void { this.n += 1 }
  snapshot(): number { return this.n }
  matches(revision: number): boolean { return this.n === revision }
}

export function generationErrors(payload: unknown): Record<string, string[]> | null {
  if (payload === null || typeof payload !== 'object') return null
  const p = payload as { details?: unknown; error?: unknown }
  const fields = p.details ?? p.error
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) return null
  const entries = Object.entries(fields).filter((entry): entry is [string, string[]] => Array.isArray(entry[1]) && entry[1].every((v) => typeof v === 'string'))
  return entries.length ? Object.fromEntries(entries) : null
}
