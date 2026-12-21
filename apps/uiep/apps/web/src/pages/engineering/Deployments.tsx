import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Alert, Box, Button, Chip, LinearProgress, MenuItem, Stack, TextField, Typography } from '@mui/material'
import RocketIcon from '@mui/icons-material/RocketLaunchRounded'
import StopIcon from '@mui/icons-material/StopCircleOutlined'
import UndoIcon from '@mui/icons-material/UndoRounded'
import HealthIcon from '@mui/icons-material/MonitorHeartOutlined'
import PlayIcon from '@mui/icons-material/PlayCircleOutlineRounded'
import RefreshIcon from '@mui/icons-material/RefreshRounded'
import { api, type DeploymentRecord, type ArtifactSummary, type SandboxStatus } from '../../lib/api'
import { truncate } from '../../lib/engineering'
import { JsonBox, Panel, SectionHeader } from './shared'
import { allowed, artifactFromQuery, artifactRef, deployable, sandboxReady } from './execution-preflight'

/**
 * Deployment Engine (Misión FINAL): despliegues CONTROLADOS de artefactos
 * ejecutables (AgenticApp/ApiPlatform) al runtime del sandbox — con health
 * check real, historial de versiones, rollback y aislamiento por tenant.
 * SIN routing público (decisión de seguridad): solo operadores autorizados.
 */

export default function Deployments(): ReactNode {
  const [query] = useSearchParams()
  const [artifacts, setArtifacts] = useState<ArtifactSummary[]>([])
  const [sandbox, setSandbox] = useState<SandboxStatus | null>(null)
  const [permissions, setPermissions] = useState<string[] | null>(null)
  const [loadError, setLoadError] = useState<string[]>([])
  const failed = (label: string) => setLoadError(prev => [...prev, label])
  const [deployments, setDeployments] = useState<DeploymentRecord[] | null>(null)
  const [kind, setKind] = useState(() => query.get('kind') === 'ApiPlatform' ? 'ApiPlatform' : 'AgenticApp')
  const [ref, setRef] = useState(() => artifactFromQuery(query))
  const [invocationText, setInvocationText] = useState('{"input":"turno del deployment"}')
  const [runResult, setRunResult] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const load = useCallback(() => {
    setLoadError([])
    api.eng.artifacts().then(r => setArtifacts(r.artifacts)).catch(() => { setArtifacts([]); failed('artefactos') })
    api.eng.iam.me().then(r => setPermissions(r.permissions)).catch(() => { setPermissions(null); failed('permisos') })
    api.eng.sandbox().then(setSandbox).catch(() => { setSandbox(null); failed('sandbox') })
    api.eng
      .deployments.list()
      .then((r) => setDeployments(r.deployments))
      .catch((e) => {
        setError((e as { status?: number }).status === 403 ? 'Sin permiso de deployments.' : 'No se pudo cargar la lista.')
        setDeployments(null)
        failed('despliegues')
      })
  }, [])

  useEffect(load, [load])

  const selected = artifacts.find(a => a.kind === kind && artifactRef(a) === ref)
  const canManage = allowed(permissions, 'deployments:manage')
  const canDeploy = canManage && sandboxReady(sandbox) && deployable(selected)
  const canInvoke = allowed(permissions, 'executions:run') && sandboxReady(sandbox)
  let invocation: Record<string, unknown> | null = null
  try { const parsed = JSON.parse(invocationText) as unknown; if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) invocation = parsed as Record<string, unknown> } catch { /* error visible */ }

  const act = async (fn: () => Promise<unknown>, okMsg: string | ((result: unknown) => string)) => {
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const result = await fn()
      setMessage(typeof okMsg === 'function' ? okMsg(result) : okMsg)
      load()
    } catch (e) {
      const payload = (e as { payload?: { error?: string } }).payload
      setError(truncate(JSON.stringify(payload ?? (e as Error).message), 160))
    } finally {
      setBusy(false)
    }
  }

  const invoke = async (deploymentId: string) => {
    const target = deployments?.find(d => d.deploymentId === deploymentId && d.status === 'deployed')
    if (!canInvoke || !invocation || busy || !target || (target.artifact.kind === 'ApiPlatform' && (typeof invocation.endpointId !== 'string' || typeof invocation.method !== 'string' || !invocation.endpointId.trim()))) return
    const inv = invocation
    setBusy(true)
    setError(null)
    setRunResult(null)
    try {
      const run = await api.eng.deployments.invoke(deploymentId, inv)
      setRunResult(`${run.runId}: ${run.status}\n${JSON.stringify(run.result ?? {}, null, 2).slice(0, 800)}`)
      load()
    } catch (e) {
      setError(truncate(JSON.stringify((e as { payload?: unknown }).payload ?? (e as Error).message), 200))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel>
      <SectionHeader
        title="Deployment Engine"
        subtitle="Registro privado de versiones para invocar en el sandbox. No publica servicios, ni certifica que el artefacto funcione."
        action={<RefreshIcon onClick={load} color="primary" sx={{ cursor: 'pointer' }} />}
      />
      {busy && <LinearProgress sx={{ mb: 2 }} />}
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {message && <Alert severity="info" sx={{ mb: 2 }}>{message}</Alert>}

      {loadError.length > 0 && <Alert severity="warning" sx={{ mb: 2 }}>No se pudo consultar: {loadError.join(', ')}.</Alert>}
      {!sandboxReady(sandbox) && <Alert severity="warning" sx={{ mb: 2 }}>Despliegue e invocación bloqueados: sandbox no configurado, no accesible o desconocido.</Alert>}
      {!canManage && <Alert severity="info" sx={{ mb: 2 }}>Permiso de gestión de despliegues no confirmado.</Alert>}
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} sx={{ mb: 2, alignItems: { md: 'center' }, flexWrap: 'wrap' }}>
        <TextField
          size="small"
          select
          label="tipo"
          value={kind}
          disabled={busy} onChange={(e) => { setKind(e.target.value); setRef('') }}
          sx={{ maxWidth: 170 }}
          SelectProps={{ MenuProps: { PaperProps: { sx: { maxHeight: 160 } } } }}
        >
          {['AgenticApp', 'ApiPlatform'].map((k) => (
            <MenuItem key={k} value={k}>{k}</MenuItem>
          ))}
        </TextField>
        <TextField select size="small" label="Artefacto y versión" value={selected ? ref : ''} disabled={busy} onChange={e => setRef(e.target.value)} sx={{ minWidth: 280 }}><MenuItem value="">Seleccionar referencia exacta</MenuItem>{artifacts.filter(a => a.kind === kind).map(a => <MenuItem key={artifactRef(a)} value={artifactRef(a)} disabled={!deployable(a)}>{artifactRef(a)} ({a.lifecycle})</MenuItem>)}</TextField>
        <TextField
          size="small"
          label="invocación (JSON)"
          value={invocationText}
          disabled={busy}
          error={invocation === null}
          helperText="Objeto JSON; para API incluye endpointId, method y body del contrato."
          onChange={(e) => setInvocationText(e.target.value)}
          sx={{ minWidth: 280 }}
          slotProps={{ input: { sx: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 } } }}
        />
        <Button variant="contained" startIcon={<RocketIcon />} disabled={busy || !canDeploy} onClick={() => { if (!selected || !canDeploy) return; void act(() => api.eng.deployments.deploy({ kind: selected.kind, id: selected.id, version: selected.version }), `Versión ${artifactRef(selected)} registrada en el sandbox; pendiente de health y pruebas.`) }}>Registrar despliegue</Button>
      </Stack>

      {ref && !selected && <Alert severity="warning">Referencia solicitada no encontrada o aún no cargada: {ref}</Alert>}
      <Typography variant="caption" color="text.secondary" sx={{ mb: 2, display: 'block' }}>Health comprueba el sandbox y la existencia del artefacto. Para comprobar comportamiento, ejecuta una invocación y revisa el resultado.</Typography>
      <Stack spacing={1.5}>
        {(deployments ?? []).map((d) => (
          <Stack key={d.deploymentId} spacing={1} sx={{ p: 1.2, border: '1px solid', borderColor: 'divider', borderRadius: 2 }}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0.5, sm: 1.5 }} sx={{ alignItems: { sm: 'center' }, flexWrap: 'wrap' }}>
              <Typography variant="body2" sx={{ fontFamily: 'ui-monospace, Menlo, monospace', fontWeight: 600 }}>{d.deploymentId}</Typography>
              <Chip size="small" label={d.status === 'deployed' ? 'Registrado' : 'Detenido'} variant="outlined" />
              <Typography variant="caption" color="text.secondary">
                {d.artifact.kind}/{d.artifact.id}@{d.artifact.version} · tenant {d.tenantId} · {d.versions.length} versión(es)
              </Typography>
              <Chip size="small" variant="outlined" label={d.health.lastOk === null ? 'sin health aún' : d.health.lastOk ? 'disponibilidad OK' : 'disponibilidad FALLO'} color={d.health.lastOk === null ? 'default' : d.health.lastOk ? 'success' : 'error'} sx={{ fontSize: 11 }} />
            </Stack>
            <Typography variant="caption" color="text.secondary">{d.health.detail}</Typography>
            <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
              <Button size="small" variant="text" startIcon={<HealthIcon />} disabled={busy || !allowed(permissions, 'engineering:read')} onClick={() => act(() => api.eng.deployments.health(d.deploymentId), r => { const h = r as { ok: boolean; detail: string }; return `Comprobación de disponibilidad: ${h.ok ? 'correcta' : 'fallida'} · ${h.detail}` })}>
                health
              </Button>
              <Button size="small" variant="text" startIcon={<PlayIcon />} disabled={busy || !canInvoke || d.status !== 'deployed' || !invocation || (d.artifact.kind === 'ApiPlatform' && (typeof invocation.endpointId !== 'string' || typeof invocation.method !== 'string' || !invocation.endpointId.trim()))} onClick={() => invoke(d.deploymentId)}>
                invocar
              </Button>
              <Button size="small" variant="text" startIcon={<UndoIcon />} disabled={busy || !canManage || !sandboxReady(sandbox) || d.versions.length < 2} onClick={() => act(() => api.eng.deployments.rollback(d.deploymentId), 'Versión previa registrada; no se ha repetido ninguna prueba funcional.')}>
                rollback
              </Button>
              {d.status === 'deployed' && (
                <Button size="small" variant="text" color="error" startIcon={<StopIcon />} disabled={busy || !canManage} onClick={() => act(() => api.eng.deployments.stop(d.deploymentId), 'Despliegue detenido.')}>
                  stop
                </Button>
              )}
            </Stack>
          </Stack>
        ))}
        {deployments !== null && deployments.length === 0 && (
          <Typography variant="body2" color="text.secondary">
            Sin despliegues todavía — despliega una AgenticApp o ApiPlatform generada.
          </Typography>
        )}
      </Stack>

      {runResult && (
        <Box sx={{ mt: 2 }}>
          <JsonBox data={runResult} max={260} />
        </Box>
      )}
    </Panel>
  )
}
