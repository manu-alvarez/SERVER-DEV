import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Alert, Box, Button, Chip, Divider, LinearProgress, MenuItem, Stack, Tab, Tabs, TextField, Typography } from '@mui/material'
import RefreshIcon from '@mui/icons-material/RefreshRounded'
import { Link, useSearchParams } from 'react-router-dom'
import { api, type ArtifactDetail, type ArtifactSummary, type GenerationRecord, type ProjectSummary, type SpecSummary, type SpecDoc } from '../../lib/api'
import { truncate } from '../../lib/engineering'
import { allReferences, KIND_TYPES, readGenerationId, readReference, referenceKey, referenceQuery, toOutcomeRef } from '../../lib/engineering-references'
import { JsonBox, KV, Panel, SectionHeader, StateChip } from './shared'

function LifecycleHistory({ detail }: { detail: ArtifactDetail }): ReactNode {
  return detail.history?.length ? <Stack spacing={0.5}>{detail.history.map((h,i)=><Typography key={i} variant="caption" color="text.secondary">
    {h.at.slice(0,19).replace('T',' ')} — {h.from} → <b>{h.to}</b> ({h.actor}){h.note ? ` — ${truncate(h.note,70)}` : ''}
  </Typography>)}</Stack> : <Typography variant="caption" color="text.secondary">sin transiciones registradas</Typography>
}

export default function Registry(): ReactNode {
  const [params,setParams]=useSearchParams()
  const ref=readReference(params), genId=readGenerationId(params)
  const refKey=ref?referenceKey(ref):''
  const [tab,setTab]=useState(ref?.kind==='Project'?1:genId&&!ref?2:0)
  const [artifacts,setArtifacts]=useState<ArtifactSummary[]>([])
  const [specs,setSpecs]=useState<SpecSummary[]>([])
  const [projects,setProjects]=useState<ProjectSummary[]>([])
  const [generations,setGenerations]=useState<GenerationRecord[]>([])
  const [detail,setDetail]=useState<ArtifactDetail|null>(null)
  const [specDoc,setSpecDoc]=useState<SpecDoc|null>(null)
  const [generation,setGeneration]=useState<GenerationRecord|null>(null)
  const [loading,setLoading]=useState(false)
  const [loadError,setLoadError]=useState<string|null>(null)
  const [detailError,setDetailError]=useState<string|null>(null)
  const [genError,setGenError]=useState<string|null>(null)
  const refs=useMemo(()=>allReferences(artifacts,specs),[artifacts,specs])
  const selected=refs.find(r=>referenceKey(r)===refKey)
  const selectedProject=ref?.kind==='Project'?projects.find(p=>p.id===ref.id&&p.version===ref.version):undefined
  const load=useCallback(async()=>{
    setLoading(true);setLoadError(null)
    const result=await Promise.allSettled([api.eng.artifacts(),api.specs.list(),api.eng.projects(),api.eng.generations(100)] as const)
    if(result[0].status==='fulfilled')setArtifacts(result[0].value.artifacts)
    if(result[1].status==='fulfilled')setSpecs(result[1].value)
    if(result[2].status==='fulfilled'){const p=result[2].value;setProjects(Array.isArray(p)?p:p.projects??[])}
    if(result[3].status==='fulfilled')setGenerations(result[3].value.records)
    const failed=result.flatMap((r,i)=>r.status==='rejected'?[['artefactos','specs','proyectos','generaciones'][i]]:[])
    if(failed.length)setLoadError('No se pudieron cargar: '+failed.join(', ')+'.')
    setLoading(false)
  },[])
  useEffect(()=>{void load()},[load])
  useEffect(()=>{
    if(ref?.kind==='Project')setTab(1)
    else if(refKey)setTab(0)
    else if(genId)setTab(2)
  },[refKey,genId,ref?.kind])
  useEffect(()=>{
    let active=true;setDetail(null);setSpecDoc(null);setDetailError(null)
    if(!ref||ref.kind==='Project'||!selected)return
    if(selected.store==='engineering'){
      api.eng.artifact(ref.kind,ref.id,ref.version).then(d=>{
        if(!active)return
        if(referenceKey(d)!==refKey)throw Error('versión distinta')
        setDetail(d)
      }).catch(()=>{if(active)setDetailError('No se pudo cargar exactamente '+refKey+'. No se sustituye por otra versión.')})
    }else{
      api.specs.get(ref.id).then(d=>{
        if(!active)return
        if(d.kind!==ref.kind||d.metadata.id!==ref.id||d.metadata.version!==ref.version){
          setDetailError('El endpoint de spec solo devuelve la versión actual. Se conserva la referencia histórica; no se muestra otro documento.')
        }else setSpecDoc(d)
      }).catch(()=>{if(active)setDetailError('No se pudo consultar el documento de este spec.')})
    }
    return ()=>{active=false}
  },[refKey,selected?.store])
  useEffect(()=>{
    let active=true;setGeneration(null);setGenError(null)
    if(genId)api.eng.generation(genId).then(g=>{if(active)setGeneration(g)}).catch(()=>{if(active)setGenError('No se pudo recuperar el registro exacto de generación.')})
    return ()=>{active=false}
  },[genId])
  const select=(r:{kind:string;id:string;version:string},g?:string)=>setParams(new URLSearchParams(referenceQuery(r,g)))
  const selectedVersions=refs.filter(r=>r.kind===ref?.kind&&r.id===ref?.id)

  return <Panel>
    <SectionHeader title="Registry de ingeniería" subtitle="Selecciona una versión registrada, consulta su evidencia y abre acciones sin copiar identificadores." action={<Button size="small" startIcon={<RefreshIcon/>} disabled={loading} onClick={load}>Actualizar</Button>}/>
    {loading&&<LinearProgress sx={{mb:2}}/>}
    {loadError&&<Alert severity="error" sx={{mb:2}}>{loadError}</Alert>}
    <Tabs value={tab} onChange={(_,v)=>setTab(v)} sx={{mb:2,minHeight:36}}>
      <Tab label={`Artefactos y specs (${refs.length})`}/><Tab label={`Proyectos (${projects.length})`}/><Tab label={`Generaciones (${generations.length})`}/>
    </Tabs>
    {tab===0&&<Stack spacing={1}>
      {!loading&&!refs.length&&<Typography variant="body2" color="text.secondary">Todavía no hay referencias registradas.</Typography>}
      {refs.map(r=><Box key={referenceKey(r)} sx={{display:'flex',gap:1,alignItems:'center',flexWrap:'wrap'}}>
        <Button size="small" variant={refKey===referenceKey(r)?'contained':'text'} onClick={()=>select(r)} sx={{justifyContent:'flex-start'}}>{referenceKey(r)}</Button>
        <Chip size="small" variant="outlined" label={r.store==='specs'?'spec runtime':'artefacto'}/>
      </Box>)}
      {ref&&ref.kind!=='Project'&&<><Divider/><KV k="Referencia exacta" v={refKey}/>
        {!loading&&!selected&&<Alert severity="warning">La referencia solicitada no aparece en el registro. No se usa otra versión.</Alert>}
        {selectedVersions.length>0&&<TextField size="small" select label="Versión registrada" value={ref.version} onChange={e=>select({...ref,version:e.target.value})}>
          {!selectedVersions.some(r=>r.version===ref.version)&&<MenuItem value={ref.version} disabled>{ref.version} (no encontrada)</MenuItem>}
          {selectedVersions.map(r=><MenuItem key={r.version} value={r.version}>{r.version}</MenuItem>)}
        </TextField>}
        {detailError&&<Alert severity="warning">{detailError}</Alert>}
        {selected&&<Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
          {selected.store==='engineering'&&<><Button component={Link} to={'/engineering/export'+referenceQuery(selected,genId??undefined)}>Exportar versión</Button>
          <Button component={Link} to={'/engineering/calidad'+referenceQuery(selected,genId??undefined)}>Calidad</Button></>}
          {KIND_TYPES[selected.kind]&&<Button component={Link} to={'/engineering/compositor'+referenceQuery(selected,genId??undefined)}>Añadir a composición</Button>}
        </Stack>}
        {detail&&<><KV k="Ciclo de vida (identidad, no versión)" v={<StateChip kind="lifecycle" state={detail.lifecycle}/>}/><LifecycleHistory detail={detail}/><JsonBox data={detail.document} max={340}/></>}
        {specDoc&&<JsonBox data={specDoc} max={340}/>}
      </>}
    </Stack>}
    {tab===1&&<Stack spacing={1}>
      {!loading&&!projects.length&&<Typography variant="body2" color="text.secondary">Sin proyectos UES registrados.</Typography>}
      {projects.filter(p=>p.version).map(p=><Stack key={p.id+'@'+p.version} direction="row" spacing={1} alignItems="center" flexWrap="wrap">
        <Button size="small" variant={selectedProject===p?'contained':'text'} onClick={()=>select({kind:'Project',id:p.id,version:p.version!})}>{p.id}@{p.version}</Button>
        <StateChip kind="lifecycle" state={p.lifecycle}/>{p.artifacts!==undefined&&<Chip size="small" label={p.artifacts+' artefactos'}/>}
      </Stack>)}
      {ref?.kind==='Project'&&<><Divider/><KV k="Proyecto exacto" v={refKey}/>
        {selectedProject?<Stack direction="row" flexWrap="wrap" useFlexGap spacing={1}><Button component={Link} to={'/engineering/export'+referenceQuery(ref)}>Exportar versión</Button><Button component={Link} to={'/engineering/compositor'+referenceQuery(ref)}>Ver grafo si es la versión actual</Button></Stack>:<Alert severity="warning">Proyecto/version no encontrado.</Alert>}
      </>}
    </Stack>}
    {tab===2&&<Stack spacing={1}>
      {!loading&&!generations.length&&<Typography variant="body2" color="text.secondary">Sin generaciones registradas.</Typography>}
      {generations.map(g=><Box key={g.id} sx={{p:1,border:'1px solid',borderColor:'divider',borderRadius:1}}>
        <Stack direction="row" useFlexGap flexWrap="wrap" spacing={1} alignItems="center">
          <Button size="small" onClick={()=>setParams({generationId:g.id})}>{g.id}</Button><Chip size="small" label={g.type}/><Chip size="small" label={g.status} color={g.status==='succeeded'?'success':'error'}/>
          {g.outcome&&(()=>{const o=toOutcomeRef(g.outcome);return o?<Button size="small" onClick={()=>select(o,g.id)}>{referenceKey(o)}</Button>:null})()}
        </Stack>
        {g.warnings?.[0]&&<Typography variant="caption" color="warning.main">{g.warnings[0]}</Typography>}
      </Box>)}
    </Stack>}
    {genError&&<Alert severity="warning">{genError}</Alert>}
    {generation&&<Stack spacing={1} sx={{mt:2}}><Divider/><KV k="Generación exacta" v={generation.id}/><KV k="Entrada SHA-256" v={generation.inputHash}/><KV k="Salida SHA-256" v={generation.outputHash??'no disponible'}/>
      <Button component={Link} to={'/engineering/export?'+new URLSearchParams({generationId:generation.id})}>Exportar registro de generación</Button>
      <JsonBox data={generation} max={260}/></Stack>}
  </Panel>
}
