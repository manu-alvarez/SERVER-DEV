import { useEffect, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Alert, Button, Checkbox, Chip, FormControlLabel, LinearProgress, MenuItem, Stack, TextField, Typography } from '@mui/material'
import CheckIcon from '@mui/icons-material/VerifiedOutlined'
import { api, type ArtifactSummary, type ExecutionRecord, type ProjectSummary, type QualityReport, type SandboxStatus, type SpecSummary } from '../../lib/api'
import { compareVersion } from '../../lib/engineering-references'
import { JsonBox, Panel, SectionHeader } from './shared'
import { allowed, artifactFromQuery, artifactRef, behaviorEvidence, behaviorKind, sandboxReady, latestAgents } from './execution-preflight'

export default function Quality(): ReactNode {
  const [query] = useSearchParams()
  const [artifacts, setArtifacts] = useState<ArtifactSummary[]>([])
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [agents, setAgents] = useState<SpecSummary[]>([])
  const [permissions, setPermissions] = useState<string[] | null>(null)
  const [sandbox, setSandbox] = useState<SandboxStatus | null>(null)
  const [ref, setRef] = useState(() => artifactFromQuery(query))
  const [behavior, setBehavior] = useState(false)
  const [agentSpecId, setAgentSpecId] = useState('')
  const [report, setReport] = useState<QualityReport | null>(null)
  const [run, setRun] = useState<ExecutionRecord | null>(null)
  const [projectReport, setProjectReport] = useState<Array<QualityReport | { artifact: string; error: string }> | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string[]>([])
  const failed = (label: string) => setLoadError(prev => [...prev, label])

  useEffect(() => {
    api.eng.artifacts().then(r => setArtifacts(r.artifacts)).catch(() => failed('artefactos'))
    api.eng.projects().then(r => setProjects(Array.isArray(r) ? r : r.projects ?? [])).catch(() => failed('proyectos'))
    api.specs.list().then(r => setAgents(latestAgents(r))).catch(() => failed('agentes'))
    api.eng.iam.me().then(r => setPermissions(r.permissions)).catch(() => failed('permisos'))
    api.eng.sandbox().then(setSandbox).catch(() => failed('sandbox'))
  }, [])
  const chosen = artifacts.find(a => artifactRef(a) === ref)
  const canWrite = allowed(permissions, 'engineering:write')
  const canBehavior = behaviorKind(chosen?.kind) && sandboxReady(sandbox) && allowed(permissions, 'executions:run')
  const validAgent = agents.some(a => a.id === agentSpecId)
  const ready = canWrite && !!chosen && (!behavior || (canBehavior && validAgent))
  const clear = () => { setReport(null); setRun(null); setProjectReport(null); setError(null) }
  const runQuality = async () => {
    if (!ready || !chosen || busy) return
    clear(); setBusy(true)
    try {
      const r = await api.eng.quality(chosen.kind, chosen.id, behavior ? { agentSpecId, timeoutMs: 300000 } : undefined, chosen.version)
      if (artifactRef(r.artifact) !== artifactRef(chosen)) throw new Error('El informe no corresponde a la referencia seleccionada.')
      setReport(r)
      if (behavior && r.behaviorRunId) {
        try { setRun(await api.eng.execution(r.behaviorRunId)) }
        catch { setError('No se pudo verificar el registro conductual. No se acredita comportamiento.') }
      }
    } catch (e) { setError(JSON.stringify((e as { payload?: unknown }).payload ?? (e as Error).message).slice(0, 300)) }
    finally { setBusy(false) }
  }
  const latestProjects = [...projects.reduce((map,p) => {
    const old = map.get(p.id)
    if(p.version&&(!old?.version||compareVersion(p.version,old.version)>0))map.set(p.id,p)
    return map
  },new Map<string,ProjectSummary>()).values()]
  const runProjectQuality = async (projectId: string, version: string) => {
    if (!canWrite || busy) return
    clear(); setBusy(true)
    try {
      if((await api.eng.project(projectId)).metadata.version!==version)throw Error('La versión actual del proyecto cambió; vuelve a seleccionar.')
      const result=await api.eng.projectQuality(projectId, false)
      if((await api.eng.project(projectId)).metadata.version!==version)throw Error('La versión del proyecto cambió durante la comprobación; no se muestra otro informe.')
      setProjectReport(result.reports)
    }
    catch (e) { setError(JSON.stringify((e as { payload?: unknown }).payload ?? (e as Error).message).slice(0, 300)) }
    finally { setBusy(false) }
  }
  const evidenceFromRun = report ? behaviorEvidence(run, report.artifact, report.behaviorRunId) : 'unverified'
  const behaviorCheck = report?.checks.find(c => c.dimension === 'behavior')
  // The backend verifies completeness against the actual artifact; a partial
  // report must never be shown as passed just because a handler returned pass.
  const evidence = behaviorCheck?.passed===false && evidenceFromRun==='pass' ? 'fail' : behaviorCheck?.passed===true ? evidenceFromRun : 'unverified'
  const staticChecks = report?.checks.filter(c => c.dimension !== 'behavior') ?? []
  const staticPassed = ['schema', 'references', 'security'].every(d => staticChecks.some(c => c.dimension === d && c.passed))
  return (
    <Panel>
      <SectionHeader title="Quality Center" subtitle="Revisión estática del documento: esquema, referencias y detección básica de secretos. No acredita funcionamiento ni seguridad integral." />
      {busy && <LinearProgress sx={{ mb: 2 }} />}
      {loadError.length > 0 && <Alert severity="warning" sx={{ mb: 2 }}>No se pudo consultar: {loadError.join(', ')}. Las acciones afectadas quedan bloqueadas.</Alert>}
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {!canWrite && <Alert severity="info" sx={{ mb: 2 }}>Permiso de evaluación no confirmado.</Alert>}
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} sx={{ alignItems: { md: 'center' }, mb: 2, flexWrap: 'wrap' }}>
        <TextField select size="small" label="Artefacto y versión" value={chosen ? ref : ''} disabled={busy} onChange={e => { setRef(e.target.value); setBehavior(false); setAgentSpecId(''); clear() }} sx={{ minWidth: 280 }}>
          <MenuItem value="">Seleccionar referencia exacta</MenuItem>
          {artifacts.map(a => <MenuItem key={artifactRef(a)} value={artifactRef(a)}>{artifactRef(a)} ({a.lifecycle})</MenuItem>)}
        </TextField>
        <FormControlLabel control={<Checkbox checked={behavior} disabled={busy || !canBehavior} onChange={e => { setBehavior(e.target.checked); clear() }} />} label="Solicitar prueba conductual" />
        {behavior && <TextField select size="small" label="Agente objetivo (actual)" value={agentSpecId} disabled={busy} onChange={e => { setAgentSpecId(e.target.value); clear() }} sx={{ minWidth: 220 }}><MenuItem value="">Seleccionar agente</MenuItem>{agents.map(a => <MenuItem key={a.id} value={a.id}>{a.name} · {a.id}@{a.version}</MenuItem>)}</TextField>}
        <Button variant="contained" startIcon={<CheckIcon />} disabled={busy || !ready} onClick={runQuality}>{behavior ? 'Evaluar y ejecutar prueba' : 'Evaluar documento'}</Button>
      </Stack>
      {ref && !chosen && <Alert severity="warning">Referencia solicitada no encontrada o aún no cargada: {ref}</Alert>}
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 2 }}>Pruebas conductuales disponibles solo para datasets y harnesses, con agente actual y sandbox configurado, accesible y autorizado. La disponibilidad del sandbox no verifica modelos ni herramientas del agente; el backend decide si la ejecución puede empezar.</Typography>
      {report && <Stack spacing={1.5} sx={{ mb: 3 }}>
        <Alert severity={staticPassed ? 'success' : 'error'}>Revisión estática: <b>{staticPassed ? 'aprobada' : 'no aprobada'}</b> · {artifactRef(report.artifact)}</Alert>
        {staticChecks.map(c => <Stack key={c.dimension} direction={{ xs: 'column', sm: 'row' }} spacing={1}><Chip size="small" label={c.passed ? 'Comprobación correcta' : 'Hallazgo'} color={c.passed ? 'success' : 'error'} /><Typography variant="body2" sx={{ minWidth: 110 }}>{c.dimension}</Typography><JsonBox data={c.detail} max={130} /></Stack>)}
        <Alert severity={evidence === 'pass' ? 'success' : evidence === 'fail' ? 'error' : 'info'}>Comportamiento: <b>{!behavior ? 'no ejecutado' : evidence === 'pass' ? 'prueba superada según registro' : evidence === 'fail' ? 'prueba no superada' : 'no acreditado'}</b>. {report.behaviorRunId && `Registro: ${report.behaviorRunId}`}</Alert>
        {report.checks.filter(c => c.dimension === 'behavior').map(c => <JsonBox key={c.dimension} data={c.detail} max={130} />)}
        {run && <JsonBox data={run.result ?? run.error ?? run.status} max={180} />}
      </Stack>}
      <Typography variant="subtitle2" sx={{ mt: 2, mb: 1 }}>Por proyecto completo · revisión estática de versión actual</Typography>
      <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">{latestProjects.map(p => <Button key={p.id+'@'+p.version} size="small" variant="outlined" disabled={busy || !canWrite || !p.version} onClick={() => p.version&&runProjectQuality(p.id,p.version)}>{p.id}@{p.version}</Button>)}</Stack>
      {projectReport && <Stack spacing={1} sx={{ mt: 2 }}>{projectReport.length === 0 && <Alert severity="info">No hay referencias evaluadas en este proyecto.</Alert>}{projectReport.map(r => 'verdict' in r ? <Alert key={artifactRef(r.artifact)} severity={r.verdict === 'pass' ? 'success' : 'error'}>{artifactRef(r.artifact)} · revisión estática {r.verdict === 'pass' ? 'aprobada' : 'no aprobada'} · comportamiento no ejecutado</Alert> : <Alert key={r.artifact} severity="warning">{r.artifact}: {r.error}</Alert>)}</Stack>}
    </Panel>
  )
}
