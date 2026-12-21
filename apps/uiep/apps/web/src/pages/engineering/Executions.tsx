import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Alert, Button, Chip, FormControl, IconButton, InputLabel, LinearProgress, MenuItem, Select, Stack, TextField, Tooltip, Typography } from '@mui/material'
import RefreshIcon from '@mui/icons-material/RefreshRounded'
import CancelIcon from '@mui/icons-material/CancelOutlined'
import HealingIcon from '@mui/icons-material/HealingRounded'
import PlayIcon from '@mui/icons-material/PlayCircleOutline'
import { api, type ExecutionRecord, type SandboxStatus, type ArtifactSummary, type ArtifactDetail, type SpecSummary, type ExecutionListItem } from '../../lib/api'
import { truncate } from '../../lib/engineering'
import { JsonBox, KV, Panel, SectionHeader, StateChip } from './shared'
import { allowed, artifactFromQuery, artifactRef, contractEndpoints, sandboxReady, validTimeout, latestAgents, jsonObject } from './execution-preflight'

/**
 * Execution Center (Misión 15) — ejecuciones REALES en el sandbox aislado:
 * lanzar (por artefacto), consultar (estado/métricas/logs), cancelar y
 * reconciliar runs zombis. Sin simulaciones: si el sandbox no está, se dice.
 */

const RUN_KINDS = [
  { kind: 'agentic-app', docKind: 'AgenticApp', label: 'Agentic App' },
  { kind: 'api-platform', docKind: 'ApiPlatform', label: 'API Runtime (endpoint del contrato)' },
  { kind: 'evaluation', docKind: 'EvaluationDataset', label: 'Dataset (requiere agente)' },
  { kind: 'harness', docKind: 'Harness', label: 'Harness (requiere agente)' },
]

export default function Executions(): ReactNode {
  const [query] = useSearchParams()
  const [artifacts, setArtifacts] = useState<ArtifactSummary[]>([])
  const [agents, setAgents] = useState<SpecSummary[]>([])
  const [permissions, setPermissions] = useState<string[] | null>(null)
  const [artifactDetail, setArtifactDetail] = useState<ArtifactDetail | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [listError, setListError] = useState(false)
  const [sandbox, setSandbox] = useState<SandboxStatus | null>(null)
  const [executions, setExecutions] = useState<ExecutionListItem[]>([])
  const [detail, setDetail] = useState<ExecutionRecord | null>(null)
  const [kind, setKind] = useState(() => RUN_KINDS.find(k => k.docKind === query.get('kind'))?.kind ?? 'agentic-app')
  const [ref, setRef] = useState(() => artifactFromQuery(query))
  const [input, setInput] = useState('')
  const [apiBody, setApiBody] = useState('{}')
  const [agentSpecId, setAgentSpecId] = useState('')
  const [endpointId, setEndpointId] = useState('')
  const [timeoutMs, setTimeoutMs] = useState('300000')
  const [busy, setBusy] = useState(false)
  const [reconciling, setReconciling] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const load = useCallback(() => {
    api.eng.sandbox().then(setSandbox).catch(() => setSandbox(null))
    api.eng
      .executions(30)
      .then((r) => { setExecutions(r.executions); setListError(false) })
      .catch(() => { setExecutions([]); setListError(true) })
  }, [])

  useEffect(() => {
    load()
    api.eng.artifacts().then(r => setArtifacts(r.artifacts)).catch(() => setLoadError('No se pudo consultar el catálogo de artefactos.'))
    api.specs.list().then(r => setAgents(latestAgents(r))).catch(() => setLoadError('No se pudo consultar los agentes.'))
    api.eng.iam.me().then(r => setPermissions(r.permissions)).catch(() => setLoadError('No se pudieron comprobar los permisos.'))
    // Auto-refresco mientras haya runs en curso (polling ligero).
    pollRef.current = setInterval(load, 15_000)
    return () => {
      if (pollRef.current) {
        clearInterval(pollRef.current)
      }
    }
  }, [load])

  const candidates = artifacts.filter(a => a.kind === RUN_KINDS.find(k => k.kind === kind)?.docKind)
  const chosen = candidates.find(a => artifactRef(a) === ref)
  useEffect(() => {
    setArtifactDetail(null)
    if (!chosen || kind !== 'api-platform') return
    let active = true
    api.eng.artifact(chosen.kind, chosen.id, chosen.version).then(r => { if (active) setArtifactDetail(r) }).catch(() => { if (active) setLoadError('No se pudo consultar la versión exacta del contrato API.') })
    return () => { active = false }
  }, [chosen, kind])
  const endpoints = artifactDetail && chosen && artifactRef(artifactDetail) === artifactRef(chosen) ? contractEndpoints(artifactDetail.document) : []
  const endpoint = endpoints.find(e => e.id === endpointId)
  const body = jsonObject(apiBody)
  const targetRequired = kind === 'evaluation' || kind === 'harness'
  const canLaunch = sandboxReady(sandbox) && allowed(permissions, 'executions:run') && !!chosen && validTimeout(timeoutMs) && (!targetRequired || agents.some(a => a.id === agentSpecId)) && (kind !== 'api-platform' || (!!endpoint && !!body)) && input.length <= 4000

  const launch = async () => {
    if (!canLaunch || !chosen || busy) return
    setBusy(true)
    setError(null)
    setMessage(null)
    setDetail(null)
    try {
      const invocation: Record<string, unknown> = { timeoutMs: Number(timeoutMs) }
      if (input) {
        invocation.input = input
      }
      if (targetRequired) {
        invocation.agentSpecId = agentSpecId
      }
      if (kind === 'api-platform' && endpoint && body) {
        invocation.endpointId = endpoint.id
        invocation.method = endpoint.method
        invocation.path = endpoint.path
        invocation.body = body
      }
      const rec = await api.eng.run(kind, chosen.id, invocation, chosen.version)
      setMessage(`Registro ${rec.runId}: ${rec.status}. Consulta el resultado; un job terminado no certifica que las pruebas hayan pasado.`)
      setDetail(rec)
      load()
    } catch (e) {
      const payload = (e as { payload?: { error?: unknown; detail?: unknown } }).payload
      setError(JSON.stringify(payload ?? (e as Error).message).slice(0, 300))
      load()
    } finally {
      setBusy(false)
    }
  }

  const cancel = async (runId: string) => {
    if (!allowed(permissions, 'executions:cancel')) return
    try {
      await api.eng.cancelExecution(runId)
      setMessage(`Solicitud de cancelación aceptada para ${runId}; confirma el estado en el registro.`)
      load()
    } catch {
      setError(`No se pudo cancelar ${runId} (¿ya terminó?).`)
    }
  }

  const reconcile = async () => {
    if (!sandboxReady(sandbox) || !allowed(permissions, 'engineering:write')) return
    setReconciling(true)
    try {
      const r = await api.eng.reconcile()
      setMessage(!r.sandboxReachable ? 'Sandbox no accesible; reconciliación no verificada.' : r.reconciled.length > 0 ? `Reconciliados ${r.reconciled.length} run(s) zombi(s).` : 'No se encontraron ejecuciones huérfanas en esta comprobación.')
      load()
    } catch {
      setError('No se pudo reconciliar.')
    } finally {
      setReconciling(false)
    }
  }

  const openDetail = async (runId: string) => {
    try {
      setDetail(await api.eng.execution(runId))
    } catch {
      setError(`No se pudo cargar ${runId}.`)
    }
  }

  return (
    <Stack spacing={2}>
      <Panel>
        <SectionHeader
          title="Execution Center"
          subtitle="Ejecución de artefactos registrados mediante el sandbox. Preflight de disponibilidad y permisos, no garantía de funcionamiento."
          action={<RefreshIcon onClick={load} color="primary" sx={{ cursor: 'pointer' }} />}
        />
        {loadError && <Alert severity="warning" sx={{ mb: 2 }}>{loadError}</Alert>}
        {!sandboxReady(sandbox) && <Alert severity="warning" sx={{ mb: 2 }}>Ejecución bloqueada: sandbox no configurado, no accesible o estado desconocido.</Alert>}
        {!allowed(permissions, 'executions:run') && <Alert severity="info" sx={{ mb: 2 }}>Permiso de ejecución no confirmado.</Alert>}
        {sandbox && (
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 2 }}>
            <Chip size="small" label={sandbox.configured ? 'sandbox configurado' : 'SANDBOX NO CONFIGURADO (503)'} color={sandbox.configured ? 'success' : 'error'} variant="outlined" />
            <Chip size="small" label={sandbox.healthy ? 'healthy' : 'sin respuesta'} color={sandbox.healthy ? 'success' : 'warning'} variant="outlined" />
            <Typography variant="caption" color="text.secondary">{sandbox.note}</Typography>
          </Stack>
        )}

        <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} sx={{ alignItems: { md: 'center' }, flexWrap: 'wrap' }}>
          <FormControl size="small" sx={{ minWidth: 260 }}>
            <InputLabel>Tipo de ejecución</InputLabel>
            <Select label="Tipo de ejecución" value={kind} disabled={busy} onChange={(e) => { setKind(e.target.value); setRef(''); setAgentSpecId(''); setEndpointId(''); setInput('') }}>
              {RUN_KINDS.map((k) => (
                <MenuItem key={k.kind} value={k.kind}>{k.label}</MenuItem>
              ))}
            </Select>
          </FormControl>
          <TextField select size="small" label="Artefacto y versión" value={chosen ? ref : ''} disabled={busy} onChange={e => { setRef(e.target.value); setEndpointId('') }} sx={{ minWidth: 280 }}>
            <MenuItem value="">Seleccionar referencia exacta</MenuItem>
            {candidates.map(a => <MenuItem key={artifactRef(a)} value={artifactRef(a)}>{artifactRef(a)} ({a.lifecycle})</MenuItem>)}
          </TextField>
          {kind === 'api-platform' && <TextField select size="small" label="Endpoint de la versión" value={endpointId} disabled={busy || !endpoints.length} onChange={e => setEndpointId(e.target.value)} sx={{ minWidth: 200 }}><MenuItem value="">Seleccionar endpoint</MenuItem>{endpoints.map(e => <MenuItem key={e.id} value={e.id}>{e.id} · {e.method} {e.path}</MenuItem>)}</TextField>}
          {targetRequired && <TextField select size="small" label="Agente objetivo (actual)" value={agentSpecId} disabled={busy} onChange={e => setAgentSpecId(e.target.value)} sx={{ minWidth: 220 }}><MenuItem value="">Seleccionar agente</MenuItem>{agents.map(a => <MenuItem key={a.id} value={a.id}>{a.name} · {a.id}@{a.version}</MenuItem>)}</TextField>}
          <TextField size="small" label="timeout (ms)" value={timeoutMs} error={!validTimeout(timeoutMs)} helperText="2000–300000" disabled={busy} onChange={e => setTimeoutMs(e.target.value)} sx={{ maxWidth: 150 }} />
        </Stack>
        {ref && !chosen && <Alert severity="warning" sx={{ mt: 2 }}>Referencia solicitada no encontrada o aún no cargada: {ref}</Alert>}
        {kind === 'api-platform' && <TextField size="small" label="Cuerpo JSON de la petición" fullWidth multiline minRows={2} value={apiBody} disabled={busy} error={!body} helperText="Introduce los campos definidos en el contrato; el método se toma del endpoint seleccionado." onChange={e => setApiBody(e.target.value)} sx={{ mt: 2 }} />}
        {kind !== 'api-platform' && (
          <TextField
            size="small"
            label="entrada (input) para la ejecución"
            value={input}
            disabled={busy}
            error={input.length > 4000}
            onChange={(e) => setInput(e.target.value)}
            fullWidth
            sx={{ mt: 1.5 }}
          />
        )}
        <Stack direction="row" spacing={1.5} sx={{ mt: 2 }}>
          <Button variant="contained" startIcon={<PlayIcon />} disabled={busy || !canLaunch} onClick={launch}>
            {busy ? 'Ejecutando…' : 'Ejecutar en el sandbox'}
          </Button>
          <Tooltip title="Cierra como failed los runs 'running' cuyo job ya no existe en el sandbox (también corre automático cada 5 min).">
            <Button variant="outlined" startIcon={<HealingIcon />} disabled={reconciling || !sandboxReady(sandbox) || !allowed(permissions, 'engineering:write')} onClick={reconcile}>
              {reconciling ? 'Reconciliando…' : 'Reconciliar runs zombis'}
            </Button>
          </Tooltip>
        </Stack>
        {busy && <LinearProgress sx={{ mt: 2 }} />}
        {message && <Alert severity="info" sx={{ mt: 2 }}>{message}</Alert>}
        {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
      </Panel>

      {detail && (
        <Panel>
          <SectionHeader
            title={`Ejecución ${detail.runId}`}
            action={allowed(permissions, 'executions:cancel') && (detail.status === 'running' || detail.status === 'queued') ? (
              <Button size="small" color="error" startIcon={<CancelIcon />} onClick={() => cancel(detail.runId)}>
                Cancelar
              </Button>
            ) : undefined}
          />
          <Stack spacing={1}>
            <KV k="Artefacto" v={`${detail.artifact.kind}/${detail.artifact.id}@${detail.artifact.version}`} />
            <KV k="Estado" v={<StateChip kind="execution" state={detail.status} />} />
            <KV k="Duración" v={`${detail.durationMs ?? '—'} ms`} />
            <KV k="Sandbox" v={detail.sandbox.image} />
            {detail.error && <Alert severity={detail.error.startsWith('orphan') ? 'warning' : 'error'}>{detail.error}</Alert>}
            {detail.result && <JsonBox data={detail.result} max={300} />}
            {detail.logs && detail.logs.length > 0 && <JsonBox data={detail.logs} max={120} />}
          </Stack>
        </Panel>
      )}

      <Panel>
        <SectionHeader title="Ejecuciones recientes" subtitle="Registro del backend (tolerante a fallos del sandbox)." />
        <Stack spacing={0.8}>
          {listError && <Alert severity="warning">No se pudo leer el registro de ejecuciones.</Alert>}
          {!listError && executions.length === 0 && <Typography variant="body2" color="text.secondary">Sin ejecuciones todavía.</Typography>}
          {executions.map((e) => (
            <Stack key={e.runId} direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0.5, sm: 1.5 }} sx={{ alignItems: { sm: 'center' } }}>
              <Button size="small" variant="text" onClick={() => openDetail(e.runId)} sx={{ fontFamily: 'ui-monospace, Menlo, monospace', justifyContent: 'flex-start', minWidth: 200 }}>
                {e.runId}
              </Button>
              <Chip size="small" label={e.kind} variant="outlined" sx={{ fontSize: 11 }} />
              <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
                {artifactRef(e.artifact)}
              </Typography>
              <StateChip kind="execution" state={e.status} />
              {e.durationMs !== null && <Typography variant="caption" color="text.disabled">{e.durationMs} ms</Typography>}
              {allowed(permissions, 'executions:cancel') && (e.status === 'running' || e.status === 'queued') && (
                <IconButton size="small" onClick={() => cancel(e.runId)} aria-label="cancelar">
                  <CancelIcon fontSize="small" />
                </IconButton>
              )}
              {e.error && <Typography variant="caption" color="text.secondary">{truncate(e.error, 60)}</Typography>}
            </Stack>
          ))}
        </Stack>
      </Panel>
    </Stack>
  )
}
