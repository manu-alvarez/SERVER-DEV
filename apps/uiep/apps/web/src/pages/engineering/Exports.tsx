import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Alert, Button, Checkbox, FormControlLabel, LinearProgress, MenuItem, Stack, TextField, Typography } from '@mui/material'
import DownloadIcon from '@mui/icons-material/DownloadRounded'
import RefreshIcon from '@mui/icons-material/RefreshRounded'
import { useSearchParams } from 'react-router-dom'
import { api, type ArtifactSummary, type ExportResult, type GenerationRecord, type ProjectSummary, type SpecSummary } from '../../lib/api'
import { downloadBlob, truncate } from '../../lib/engineering'
import { allReferences, generationHasExactRefs, readGenerationId, readReference, referenceKey, referenceQuery } from '../../lib/engineering-references'
import { KV, Panel, SectionHeader } from './shared'

type Target = { mode:'project'; id:string; version:string } | {mode:'artifact';kind:string;id:string;version:string} | {mode:'generation';id:string}
const targetKey=(t:Target)=>t.mode==='generation'?t.mode+':'+t.id:t.mode+':'+referenceKey({kind:t.mode==='project'?'Project':t.kind,id:t.id,version:t.version})

export default function Exports(): ReactNode {
  const [params,setParams]=useSearchParams()
  const requested=readReference(params),generationId=readGenerationId(params)
  const [projects,setProjects]=useState<ProjectSummary[]>([])
  const [artifacts,setArtifacts]=useState<ArtifactSummary[]>([])
  const [specs,setSpecs]=useState<SpecSummary[]>([])
  const [generations,setGenerations]=useState<GenerationRecord[]>([])
  const [extraGeneration,setExtraGeneration]=useState<GenerationRecord|null>(null)
  const [loaded,setLoaded]=useState(false)
  const [refsReady,setRefsReady]=useState(false)
  const [loadError,setLoadError]=useState<string|null>(null)
  const [busy,setBusy]=useState(false)
  const [result,setResult]=useState<{target:string;value:ExportResult}|null>(null)
  const [asZip,setAsZip]=useState(true)
  const [files,setFiles]=useState<Array<{filename:string;sizeBytes:number;createdAt:string}>>([])
  const [error,setError]=useState<string|null>(null)
  const refs=useMemo(()=>allReferences(artifacts,specs),[artifacts,specs])
  const load=useCallback(async()=>{
    setLoaded(false);setRefsReady(false);setLoadError(null)
    const result=await Promise.allSettled([api.eng.projects(),api.eng.artifacts(),api.specs.list(),api.eng.generations(100),api.eng.exports()] as const)
    if(result[0].status==='fulfilled'){const p=result[0].value;setProjects(Array.isArray(p)?p:p.projects??[])}else setProjects([])
    if(result[1].status==='fulfilled')setArtifacts(result[1].value.artifacts);else setArtifacts([])
    if(result[2].status==='fulfilled')setSpecs(result[2].value);else setSpecs([])
    if(result[3].status==='fulfilled')setGenerations(result[3].value.records);else setGenerations([])
    if(result[4].status==='fulfilled')setFiles(result[4].value.files);else setFiles([])
    const failed=result.flatMap((r,i)=>r.status==='rejected'?[['proyectos','artefactos','specs','generaciones','historial'][i]]:[])
    if(failed.length)setLoadError('No se pudieron cargar: '+failed.join(', ')+'.')
    setRefsReady(result[1].status==='fulfilled'&&result[2].status==='fulfilled');setLoaded(true)
  },[])
  useEffect(()=>{void load()},[load])
  useEffect(()=>{
    let active=true;setExtraGeneration(null)
    if(generationId)api.eng.generation(generationId).then(g=>{if(active)setExtraGeneration(g)}).catch(()=>{if(active)setError('No se pudo consultar la generación exacta.')})
    return()=>{active=false}
  },[generationId])
  const generationOptions=useMemo(()=>extraGeneration&&!generations.some(g=>g.id===extraGeneration.id)?[extraGeneration,...generations]:generations,[generations,extraGeneration])
  const options:Array<{target:Target;label:string}>=useMemo(()=>[
    ...projects.filter(p=>p.version).map(p=>({target:{mode:'project' as const,id:p.id,version:p.version!},label:`Proyecto: ${p.id}@${p.version}`})),
    ...artifacts.map(a=>({target:{mode:'artifact' as const,kind:a.kind,id:a.id,version:a.version},label:`Artefacto: ${referenceKey(a)}`})),
    ...generationOptions.map(g=>({target:{mode:'generation' as const,id:g.id},label:`Generación: ${g.id} · ${g.type} · ${g.status}`})),
  ],[projects,artifacts,generationOptions])
  const runtimeKind=requested&&['Agent','Workflow','ModelProfile','Tool','Integration'].includes(requested.kind)
  const intended:Target|null=requested?.kind==='Project'?{mode:'project',id:requested.id,version:requested.version}:generationId&&(!requested||runtimeKind)?{mode:'generation',id:generationId}:requested?{mode:'artifact',...requested}:null
  const intendedKey=intended?targetKey(intended):''
  const selected=options.find(o=>targetKey(o.target)===intendedKey)?.target
  const selectedGeneration=selected?.mode==='generation'?generationOptions.find(g=>g.id===selected.id):undefined
  const generationSafe=!selectedGeneration||((!selectedGeneration.outcome&&!selectedGeneration.extraOutcomes?.length)||refsReady&&generationHasExactRefs(selectedGeneration,refs))
  const pick=(key:string)=>{
    const target=options.find(o=>targetKey(o.target)===key)?.target
    if(!target)return
    setResult(null);setError(null)
    if(target.mode==='generation')setParams({generationId:target.id})
    else setParams(new URLSearchParams(referenceQuery({kind:target.mode==='project'?'Project':target.kind,id:target.id,version:target.version})))
  }
  const doExport=async()=>{
    if(!selected||!loaded||!generationSafe)return
    setBusy(true);setError(null);setResult(null)
    const label=targetKey(selected)
    try{
      const r=selected.mode==='project'?await api.eng.exportProject(selected.id,asZip,selected.version):
        selected.mode==='artifact'?await api.eng.exportArtifact(selected.kind,selected.id,asZip,selected.version):await api.eng.exportGeneration(selected.id,asZip)
      if(selected.mode==='artifact'&&!r.documents.includes(`artifacts/${selected.kind}/${selected.id}@${selected.version}.json`))throw Error('El bundle no contiene la versión solicitada.')
      if(selected.mode==='project'&&!r.documents.includes(`projects/${selected.id}@${selected.version}.json`))throw Error('El bundle no contiene el proyecto exacto solicitado.')
      if(selected.mode==='generation'&&selectedGeneration){
        const expected=[selectedGeneration.outcome,...(selectedGeneration.extraOutcomes??[])].filter(o=>!!o).map(o=>o!.store==='specs'?`specs/${o!.id}@${o!.version}.json`:`artifacts/${o!.artifactKind}/${o!.id}@${o!.version}.json`)
        if(!r.documents.includes('generation.json')||expected.some(path=>!r.documents.includes(path)))throw Error('El bundle de generación no contiene todas las referencias exactas; no se ofrece su descarga como resultado verificado.')
      }
      setResult({target:label,value:r})
      void load()
    }catch(e){setError(JSON.stringify((e as {payload?:unknown}).payload??(e as Error).message).slice(0,250))}
    finally{setBusy(false)}
  }
  const download=async(filename:string)=>{try{downloadBlob(await api.eng.exportBlob(filename),filename)}catch{setError('No se pudo descargar '+filename+'.')}}

  return <Panel>
    <SectionHeader title="Export Center" subtitle="Elige el proyecto, artefacto o registro real y la versión exacta; el servidor crea el bundle descargable." action={<Button size="small" startIcon={<RefreshIcon/>} onClick={load} disabled={busy}>Actualizar</Button>}/>
    {busy&&<LinearProgress sx={{mb:2}}/>}{loadError&&<Alert severity="error" sx={{mb:2}}>{loadError}</Alert>}{error&&<Alert severity="error" sx={{mb:2}}>{error}</Alert>}
    <Stack direction={{xs:'column',md:'row'}} spacing={1.5} alignItems={{md:'center'}} sx={{mb:2}}>
      <TextField fullWidth size="small" select label="Qué exportar (versión exacta)" value={intendedKey} onChange={e=>pick(e.target.value)} disabled={busy} SelectProps={{MenuProps:{PaperProps:{sx:{maxHeight:320}}}}}>
        <MenuItem value="" disabled>Selecciona un registro real</MenuItem>
        {intendedKey&&!selected&&<MenuItem value={intendedKey} disabled>{intendedKey} (no disponible)</MenuItem>}
        {options.map(o=><MenuItem key={targetKey(o.target)} value={targetKey(o.target)}>{o.label}</MenuItem>)}
      </TextField>
      <FormControlLabel control={<Checkbox checked={asZip} onChange={e=>setAsZip(e.target.checked)} disabled={busy}/>} label="ZIP"/>
      <Button variant="contained" startIcon={<DownloadIcon/>} disabled={busy||!loaded||!selected||!generationSafe} onClick={doExport}>{busy?'Exportando…':'Exportar'}</Button>
    </Stack>
    {loaded&&intended&&!selected&&<Alert severity="warning" sx={{mb:2}}>La referencia solicitada no aparece en el registro. No se sustituye por otra versión. Los specs runtime se exportan mediante un proyecto o registro de generación.</Alert>}
    {!generationSafe&&<Alert severity="warning" sx={{mb:2}}>Falta alguna versión exacta citada por la generación; no se exporta otra versión en su lugar.</Alert>}
    {result&&<Stack spacing={1.5} sx={{mb:3}}>
      <Alert severity="success">Exportado: <b>{result.value.zip??result.value.filename}</b></Alert>
      <KV k="Selección exacta" v={result.target}/><KV k="Formato" v={result.value.format}/>
      <KV k="Documentos" v={`${result.value.documents.length} (${result.value.documents.map(d=>truncate(d,44)).join(', ')})`}/>
      <KV k="Tamaño JSON" v={result.value.sizeBytes+' bytes'}/><KV k="SHA-256 JSON" v={result.value.sha256}/>
      <Button variant="outlined" size="small" startIcon={<DownloadIcon/>} onClick={()=>download(result.value.zip??result.value.filename)}>Descargar bundle completo {result.value.zip?'(zip)':'(json)'}</Button>
    </Stack>}
    <Typography variant="subtitle2" sx={{mb:1}}>Bundles generados en el servidor:</Typography>
    <Stack spacing={.8}>
      {!files.length&&<Typography variant="body2" color="text.secondary">Sin exportaciones todavía.</Typography>}
      {files.map(f=><Stack key={f.filename} direction={{xs:'column',sm:'row'}} spacing={2} alignItems={{sm:'center'}}>
        <Typography variant="body2" sx={{fontFamily:'ui-monospace, Menlo, monospace',overflowWrap:'anywhere'}}>{f.filename}</Typography>
        <Typography variant="caption" color="text.secondary">{f.sizeBytes} bytes · {f.createdAt.slice(0,19).replace('T',' ')}</Typography>
        <Button size="small" startIcon={<DownloadIcon/>} onClick={()=>download(f.filename)}>descargar</Button>
      </Stack>)}
    </Stack>
  </Panel>
}
