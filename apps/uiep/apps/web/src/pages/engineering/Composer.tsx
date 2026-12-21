import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Alert, Box, Button, Chip, Divider, FormControl, IconButton, InputLabel, MenuItem, Paper, Select, Stack, TextField, Tooltip, Typography } from '@mui/material'
import { ReactFlow, Background, Controls, type Edge as FlowEdge, type Node as FlowNode, MarkerType } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import AddIcon from '@mui/icons-material/AddCircleOutline'
import DeleteIcon from '@mui/icons-material/DeleteOutline'
import PlayIcon from '@mui/icons-material/PlayCircleOutline'
import RefreshIcon from '@mui/icons-material/RefreshRounded'
import DownloadIcon from '@mui/icons-material/DownloadRounded'
import { Link, useSearchParams } from 'react-router-dom'
import { api, type CompositionArtifactResult, type ProjectGraph, type ProjectSummary } from '../../lib/api'
import { downloadBlob, graphToView, topoSortDraft } from '../../lib/engineering'
import { allReferences, KIND_TYPES, latestComposable, normalizeProjectGraph, readReference, referenceKey, referenceQuery, type RegisteredReference } from '../../lib/engineering-references'
import { JsonBox, Panel, SectionHeader } from './shared'

/**
 * Project Composer (Misión 15) — crea proyectos UES compuestos (specRef o
 * generate), muestra el ORDEN TOPOLÓGICO del borrador (presentación; la
 * validación real es del backend) y el grafo REAL del proyecto registrado
 * (GET /projects/:id/graph). Componer = POST /compositions del backend.
 */

const TYPES = ['agent', 'workflow', 'multi-agent-system', 'prompt-system', 'tool-collection', 'knowledge-base', 'rag-system', 'mcp-server', 'skill-pack', 'evaluation', 'harness', 'framework', 'api-platform', 'application', 'agentic-app', 'saas', 'source-project']

interface DraftArtifact {
  ref: string
  type: string
  mode: 'specRef' | 'generate'
  kind: string
  id: string
  version: string
  generateJson: string
  deps: string
}

const EMPTY_ROW: DraftArtifact = { ref: 'artefacto-1', type: 'agent', mode: 'specRef', kind: 'Agent', id: '', version: '', generateJson: '{}', deps: '' }

export default function Composer(): ReactNode {
  const [params]=useSearchParams()
  const requested=readReference(params)
  const requestedKey=requested?referenceKey(requested):''
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [refs,setRefs]=useState<RegisteredReference[]>([])
  const [refsError,setRefsError]=useState<string|null>(null)
  const [refsReady,setRefsReady]=useState(false)
  const [selectedProject, setSelectedProject] = useState<{id:string;version:string} | null>(null)
  const [graph, setGraph] = useState<ProjectGraph | null>(null)
  const graphRequest=useRef(0)
  const [graphError, setGraphError] = useState<string | null>(null)

  const [metaId, setMetaId] = useState('')
  const [metaName, setMetaName] = useState('')
  const [metaVersion, setMetaVersion] = useState('1.0.0')
  const [rows, setRows] = useState<DraftArtifact[]>([{ ...EMPTY_ROW }])
  const [composing, setComposing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [composedProject, setComposedProject] = useState<{ id: string; version: string } | null>(null)
  const [composed, setComposed] = useState<CompositionArtifactResult[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const loadProjects = useCallback(() => {
    api.eng.projects().then(r=>setProjects(Array.isArray(r)?r:r.projects??[])).catch(()=>setGraphError('No se pudieron cargar los proyectos.'))
    setRefsReady(false);setRefsError(null)
    Promise.all([api.eng.artifacts(),api.specs.list()]).then(([a,b])=>{setRefs(latestComposable(allReferences(a.artifacts,b)));setRefsReady(true)}).catch(()=>{setRefs([]);setRefsError('No se pudieron cargar las referencias registradas; reutilización deshabilitada.')})
  }, [])
  useEffect(loadProjects,[loadProjects])

  const loadGraph = useCallback(async (id:string,version:string) => {
    const requestId=++graphRequest.current
    setSelectedProject({id,version});setGraph(null);setGraphError(null)
    try{
      const doc=await api.eng.project(id)
      if(doc.metadata.version!==version)throw Error('El grafo del backend solo está disponible para la versión actual. Puedes exportar la versión histórica sin sustituirla.')
      const report=await api.eng.projectGraph(id)
      const recheck=await api.eng.project(id)
      if(recheck.metadata.version!==version)throw Error('El proyecto cambió durante la consulta; vuelve a seleccionar.')
      if(graphRequest.current===requestId)setGraph(normalizeProjectGraph(doc,report,{id,version}))
    }catch(e){if(graphRequest.current===requestId)setGraphError((e as Error).message||'No se pudo cargar el grafo del proyecto.')}
  },[])
  useEffect(()=>{
    if(!requested)return
    if(requested.kind==='Project'){void loadGraph(requested.id,requested.version);return}
    const type=KIND_TYPES[requested.kind]
    if(type)setRows([{...EMPTY_ROW,ref:requested.id.slice(0,64),type,kind:requested.kind,id:requested.id,version:requested.version}])
    else setError('El tipo solicitado no admite una referencia de composición.')
  },[requestedKey,loadGraph])

  const topo = useMemo(() => topoSortDraft(rows.map((r) => ({ ref: r.ref, dependencies: (r.deps || '').split(',').map((d) => d.trim()).filter(Boolean).map((ref) => ({ ref })) }))), [rows])

  const latestKeys=useMemo(()=>new Set(refs.map(referenceKey)),[refs])
  const rowValid=rows.every(r=>!!r.ref.trim()&&(r.mode==='generate'||(refsReady&&latestKeys.has(referenceKey(r))&&KIND_TYPES[r.kind]===r.type)))
  const refsUnique=new Set(rows.map(r=>r.ref)).size===rows.length
  const dependenciesValid=rows.every(r=>r.deps.split(',').filter(Boolean).every(dep=>dep!==r.ref&&rows.some(other=>other.ref===dep)))
  const canCompose=topo.ok&&rowValid&&refsUnique&&dependenciesValid&&!!metaId
  const nextRow=()=>{let index=rows.length+1;while(rows.some(r=>r.ref===`artefacto-${index}`))index++;setRows(rs=>[...rs,{...EMPTY_ROW,ref:`artefacto-${index}`}])}

  const patchRow = (idx: number, patch: Partial<DraftArtifact>) => {
    setRows((rs) => rs.map((r, i) => (i === idx ? { ...r, ...patch } : r)))
  }

  const compose = async () => {
    if(!canCompose)return
    setComposing(true)
    setError(null)
    setComposed(null)
    setComposedProject(null)
    try {
      const artifacts = rows.map((r) => ({
        ref: r.ref,
        type: r.type,
        dependencies: (r.deps || '').split(',').map((d) => d.trim()).filter(Boolean).map((ref) => ({ ref })),
        ...(r.mode === 'specRef'
          ? { specRef: { id: r.id, kind: r.kind, version: r.version } }
          : { generate: JSON.parse(r.generateJson || '{}') as Record<string, unknown> }),
      }))
      const project = {
        apiVersion: 'uiep.io/ues/v1',
        kind: 'Project',
        metadata: { id: metaId, name: metaName || metaId, version: metaVersion },
        artifacts,
      }
      const r = await api.eng.compose(project)
      setComposed(r.artifacts)
      setComposedProject({ id: r.projectId, version: r.version })
      loadProjects()
      void loadGraph(r.projectId,r.version)
    } catch (e) {
      const payload = (e as { payload?: { error?: unknown; details?: unknown } }).payload
      setError(JSON.stringify(payload ?? (e as Error).message).slice(0, 400))
    } finally {
      setComposing(false)
    }
  }

  const flowNodes: FlowNode[] = useMemo(() => {
    if (!graph) {
      return []
    }
    const { nodes } = graphToView(graph)
    return nodes.map((n) => ({
      id: n.id,
      position: { x: n.x, y: n.y },
      data: { label: `${n.label}\n${n.type}${n.version ? ` @${n.version}` : ''}` },
      style: {
        background: n.found ? 'rgba(79,125,255,0.14)' : 'rgba(242,78,93,0.16)',
        border: `1px solid ${n.found ? '#4f7dff' : '#f24e5d'}`,
        borderRadius: 10,
        color: '#e8ebf6',
        fontSize: 11,
        whiteSpace: 'pre-line',
        padding: 8,
      },
    }))
  }, [graph])

  const flowEdges: FlowEdge[] = useMemo(() => {
    if (!graph) {
      return []
    }
    const { edges } = graphToView(graph)
    return edges.map((e, i) => ({
      id: `e${i}`,
      source: e.from,
      target: e.to,
      markerEnd: { type: MarkerType.ArrowClosed, color: '#3b4a6b' },
      style: { stroke: '#3b4a6b' },
    }))
  }, [graph])

  return (
    <Stack spacing={2}>
      <Panel>
        <SectionHeader
          title="Project Composer"
          subtitle="Componer proyectos UES reutilizando artefactos (specRef) o generándolos (generate) — orden topológico garantizado por el backend."
          action={<RefreshIcon onClick={loadProjects} color="primary" sx={{ cursor: 'pointer' }} />}
        />
        {projects.length > 0 && (
          <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" sx={{ mb: 2 }}>
            {projects.map((p) => (
              <Chip
                key={p.id+'@'+p.version}
                label={`${p.id}${p.version ? ` @${p.version}` : ''}`}
                onClick={() => {if(p.version)void loadGraph(p.id,p.version)}}
                variant={selectedProject?.id === p.id && selectedProject?.version === p.version ? 'filled' : 'outlined'}
                color={selectedProject?.id === p.id && selectedProject?.version === p.version ? 'primary' : 'default'}
                size="small"
              />
            ))}
          </Stack>
        )}

        {graph && (
          <Box sx={{ height: 300, border: '1px solid', borderColor: 'divider', borderRadius: 2, mb: 2, overflow: 'hidden' }}>
            <ReactFlow nodes={flowNodes} edges={flowEdges} fitView proOptions={{ hideAttribution: true }} nodesDraggable={false} nodesConnectable={false}>
              <Background color="#1e293b" gap={18} />
              <Controls showInteractive={false} />
            </ReactFlow>
          </Box>
        )}
        {selectedProject&&<Stack direction="row" spacing={1} alignItems="center" sx={{mb:1}}><Chip label={selectedProject.id+'@'+selectedProject.version}/><Button component={Link} to={'/engineering/export'+referenceQuery({kind:'Project',...selectedProject})}>Exportar versión</Button></Stack>}
        {graphError && <Alert severity="warning" sx={{ mb: 2 }}>{graphError}</Alert>}
        {refsError&&<Alert severity="error">{refsError}</Alert>}

        <Divider sx={{ my: 2 }}>
          <Typography variant="caption" color="text.secondary">NUEVA COMPOSICIÓN</Typography>
        </Divider>

        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ mb: 1.5 }}>
          <TextField size="small" label="id del proyecto" value={metaId} onChange={(e) => setMetaId(e.target.value)} slotProps={{ input: { sx: { fontFamily: 'ui-monospace, Menlo, monospace' } } }} />
          <TextField size="small" label="nombre" value={metaName} onChange={(e) => setMetaName(e.target.value)} />
          <TextField size="small" label="versión" value={metaVersion} onChange={(e) => setMetaVersion(e.target.value)} sx={{ maxWidth: 120 }} />
        </Stack>

        {rows.map((r, i) => (
          <Paper key={i} variant="outlined" sx={{ p: 1.5, mb: 1.5, bgcolor: 'rgba(5,7,15,0.4)' }}>
            <Stack direction={{ xs: 'column', md: 'row' }} spacing={1} sx={{ alignItems: { md: 'center' } }}>
              <TextField size="small" label="ref" value={r.ref} onChange={(e) => patchRow(i, { ref: e.target.value })} sx={{ maxWidth: 140 }} slotProps={{ input: { sx: { fontFamily: 'ui-monospace, Menlo, monospace' } } }} />
              <FormControl size="small" sx={{ maxWidth: 190 }}>
                <InputLabel>tipo</InputLabel>
                <Select label="tipo" value={r.type} onChange={(e) => patchRow(i, { type: e.target.value, id:'',kind:'',version:'' })}>
                  {TYPES.map((t) => (
                    <MenuItem key={t} value={t}>{t}</MenuItem>
                  ))}
                </Select>
              </FormControl>
              <FormControl size="small" sx={{ maxWidth: 140 }}>
                <InputLabel>modo</InputLabel>
                <Select label="modo" value={r.mode} onChange={(e) => patchRow(i, { mode: e.target.value as DraftArtifact['mode'] })}>
                  <MenuItem value="specRef">specRef (reutilizar)</MenuItem>
                  <MenuItem value="generate">generate (crear)</MenuItem>
                </Select>
              </FormControl>
              <FormControl size="small" sx={{minWidth:180}}><InputLabel>Dependencias</InputLabel><Select multiple label="Dependencias" value={r.deps.split(',').filter(Boolean)} onChange={e=>patchRow(i,{deps:(typeof e.target.value==='string'?e.target.value.split(','):e.target.value).join(',')})}>
                {rows.filter((other,j)=>j!==i&&other.ref).map(other=><MenuItem key={other.ref} value={other.ref}>{other.ref}</MenuItem>)}
              </Select></FormControl>
              {rows.length > 1 && (
                <Tooltip title="Quitar">
                  <IconButton onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))} size="small">
                    <DeleteIcon />
                  </IconButton>
                </Tooltip>
              )}
            </Stack>
            {r.mode === 'specRef' ? (
              <Stack spacing={1} sx={{mt:1}}>
                <TextField size="small" select fullWidth label="Referencia registrada (versión actual del backend)" value={r.id&&r.version?referenceKey(r):''} onChange={e=>{
                  const chosen=refs.find(x=>referenceKey(x)===e.target.value)
                  if(chosen)patchRow(i,{kind:chosen.kind,id:chosen.id,version:chosen.version,ref:r.ref||chosen.id})
                }}>
                  <MenuItem value="" disabled>{refsReady?'Selecciona una referencia':'Cargando referencias…'}</MenuItem>
                  {!!r.id&&!!r.version&&!latestKeys.has(referenceKey(r))&&<MenuItem value={referenceKey(r)} disabled>{referenceKey(r)} (no disponible para reutilizar)</MenuItem>}
                  {refs.filter(x=>KIND_TYPES[x.kind]===r.type).map(x=><MenuItem key={referenceKey(x)} value={referenceKey(x)}>{x.name??x.id} · {referenceKey(x)}</MenuItem>)}
                </TextField>
                {refsReady&&r.id&&r.version&&!latestKeys.has(referenceKey(r))&&<Alert severity="warning">Se mantiene la referencia histórica solicitada. El backend de composición solo reutiliza la versión actual; selecciona otra explícitamente si quieres continuar.</Alert>}
              </Stack>
            ) : (
              <TextField
                size="small"
                label='entrada generate (JSON — usa "$ref:otro-ref" para referenciar)'
                value={r.generateJson}
                onChange={(e) => patchRow(i, { generateJson: e.target.value })}
                multiline
                minRows={2}
                maxRows={6}
                fullWidth
                sx={{ mt: 1 }}
                slotProps={{ input: { sx: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 } } }}
              />
            )}
          </Paper>
        ))}

        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { sm: 'center' } }}>
          <Button variant="outlined" size="small" startIcon={<AddIcon />} onClick={nextRow}>
            Añadir artefacto
          </Button>
          <Button variant="contained" startIcon={<PlayIcon />} disabled={composing || !canCompose} onClick={compose}>
            {composing ? 'Componiendo…' : 'Componer proyecto'}
          </Button>
          {(!rowValid||!refsUnique||!dependenciesValid)&&<Typography variant="caption" color="warning.main">Completa referencias actuales, refs únicas y dependencias válidas.</Typography>}
          <Chip
            size="small"
            variant="outlined"
            label={topo.ok ? `orden topológico: ${topo.order.join(' → ')}` : `CICLO: ${topo.cycle.join(' → ')}`}
            color={topo.ok ? 'default' : 'error'}
            sx={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 11 }}
          />
        </Stack>

        {error && (
          <Alert severity="error" sx={{ mt: 2 }}>
            <JsonBox data={error} max={140} />
          </Alert>
        )}
        {composed && (
          <Alert severity="success" sx={{ mt: 2 }}>
            Proyecto registrado — {composed.map((a) => `${a.ref}:${a.action}`).join(' · ')}
            {composedProject && <Button variant="outlined" size="small" startIcon={<DownloadIcon />} disabled={exporting}
              sx={{ display: 'flex', mt: 1 }} onClick={async () => {
                setExporting(true); setError(null)
                try {
                  const exp = await api.eng.exportProject(composedProject.id, true, composedProject.version)
                  if (!exp.zip) throw new Error('ZIP no disponible')
                  downloadBlob(await api.eng.exportBlob(exp.zip), exp.zip)
                } catch { setError('No se pudo descargar el proyecto; sigue registrado en Export Center.') }
                finally { setExporting(false) }
              }}>
              {exporting ? 'Preparando ZIP…' : 'Descargar proyecto ZIP'}
            </Button>}
          </Alert>
        )}
      </Panel>
    </Stack>
  )
}
