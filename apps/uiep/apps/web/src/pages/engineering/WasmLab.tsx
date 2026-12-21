import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Alert, Box, Button, Checkbox, Chip, FormControlLabel, LinearProgress, MenuItem, Stack, TextField, Typography } from '@mui/material'
import { api, type WasmLabStatus, type WasmLabResult, type WasmLabExport } from '../../lib/api'
import { Panel, SectionHeader } from './shared'

const MAX_WASM = 256 * 1024
const MAGIC = [0,97,115,109,1,0,0,0]
const messages: Record<string,string> = {lab_disabled:'Laboratorio desactivado por configuración del propietario.',runtime_platform_unsupported:'Runtime fijado solo para macOS Intel x86_64.',operator_provisioning_required:'Falta aprovisionar Python y Wasmtime por el propietario.',runtime_files_unavailable:'Archivos de runtime no disponibles.',runtime_digest_mismatch:'El binario no coincide con la huella SHA-256 aprobada.',pinned_runtime_provisioned:'Binario Wasmtime fijado y verificado. Aún no se ha ejecutado ningún módulo.'}
const outcomes: Record<string,string> = {completed:'Finalizado',guest_trap:'Trampa/error del huésped',fuel_exhausted:'Combustible agotado',memory_limit:'Límite de memoria lineal',timeout:'Tiempo agotado',output_limit:'Límite de salida',rejected:'Rechazado',runtime_error:'Error del runtime',cancelled:'Cancelado'}
export function parseWasmArgs(raw:string,entry:WasmLabExport):number[]|null {
  if(!raw.trim())return []
  if(entry==='_start')return null
  const tokens=raw.split(',').map(s=>s.trim())
  if(tokens.length>8||tokens.some(t=>!/^[-]?\d{1,10}$/.test(t)))return null
  const nums=tokens.map(Number)
  return nums.every(n=>Number.isInteger(n)&&n>=-(2**31)&&n<=2**31-1)?nums:null
}
function encode(bytes:Uint8Array):string {let text='';for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(text)}
export default function WasmLab():ReactNode {
  const [owner,setOwner]=useState(false),[status,setStatus]=useState<WasmLabStatus|null>(null),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState(''),[file,setFile]=useState<{name:string;data:string;size:number}|null>(null),[entry,setEntry]=useState<WasmLabExport>('_start'),[args,setArgs]=useState(''),[confirm,setConfirm]=useState(false),[result,setResult]=useState<WasmLabResult|null>(null)
  const revision=useRef(0)
  const refresh=async()=>{setLoading(true);setError('');try{const me=await api.eng.iam.me();if(me.principal.via!=='console-admin'){setOwner(false);setStatus(null);setError('Esta operación está reservada a la sesión de propietario de consola.');return;}setOwner(true);setStatus(await api.eng.wasmLab.status());}catch{setStatus(null);setError('No se pudo verificar el acceso y runtime. La ejecución permanece bloqueada.');}finally{setLoading(false)}}
  useEffect(()=>{void refresh()},[])
  const changed=()=>{revision.current++;setConfirm(false);setResult(null);setError('')}
  const pick=async(next:File|undefined)=>{changed();setFile(null);if(!next)return;const snap=revision.current;if(next.size<8||next.size>MAX_WASM){setError('Archivo demasiado grande o inválido. Máximo 256 KiB.');return;}try{const bytes=new Uint8Array(await next.arrayBuffer());if(snap!==revision.current)return;if(!MAGIC.every((n,i)=>bytes[i]===n)){setError('Solo binario WebAssembly core v1 (.wasm). No WAT, ZIP, componentes ni ejecutables nativos.');return;}setFile({name:next.name,data:encode(bytes),size:bytes.length});}catch{if(snap===revision.current)setError('No se pudo leer el archivo seleccionado.')}}
  const parsed=parseWasmArgs(args,entry),ready=Boolean(owner&&status?.available&&!status.busy&&!loading&&!busy&&file&&parsed&&confirm)
  const run=async()=>{if(!ready||!file||!parsed)return;setBusy(true);setConfirm(false);setResult(null);setError('');try{setResult(await api.eng.wasmLab.run({module:file.data,export:entry,args:parsed,confirm:'run-restricted-wasm'}))}catch(e){const code=(e as {payload?:{error?:string}}).payload?.error;setError(code?`Ejecución bloqueada: ${code}`:'No se recibió una ejecución confirmada.')}finally{setBusy(false)}}
  return <Panel><SectionHeader title="Laboratorio WASM restringido" subtitle="Experimento de propietario. WebAssembly core/WASIp1, no Docker, terminal ni ejecución automática por agentes." action={<Button onClick={()=>void refresh()} disabled={busy||loading}>Verificar runtime</Button>}/>
    {(loading||busy)&&<LinearProgress sx={{mb:2}}/>}{error&&<Alert severity="error" sx={{mb:2}}>{error}</Alert>}
    <Alert severity={status?.available?'info':'warning'} sx={{mb:2}}>{status?messages[status.reason]??'Runtime no verificado.':loading?'Verificando acceso…':'Runtime no disponible.'} {status?.busy&&' Otra ejecución ocupa el único slot.'}</Alert>
    {owner&&<Stack spacing={2}>
      <Alert severity="warning">Solo ejecuta módulos propios y revisados. No se admiten red, archivos, entorno heredado, stdin interactivo ni shell. Los límites reducen riesgo, no son una garantía absoluta de aislamiento del host. No disponible para tenants ni agentes.</Alert>
      <Box sx={{display:'flex',gap:1,flexWrap:'wrap'}}>{['Entrada ≤256 KiB','Salida combinada ≤32 KiB','Memoria lineal ≤64 MiB','Fuel 1.000.000','Guest 500 ms · guard 3 s','1 ejecución simultánea'].map(t=><Chip key={t} size="small" label={t}/>)}</Box>
      <Button component="label" variant="outlined" disabled={busy||!status?.available||loading}>Seleccionar módulo .wasm (≤256 KiB)<input hidden type="file" accept=".wasm,application/wasm" onChange={e=>{void pick(e.target.files?.[0]);e.target.value=''}}/></Button>
      <Typography variant="body2" sx={{overflowWrap:'anywhere'}}>{file?`${file.name} · ${file.size} bytes`:'Ningún módulo seleccionado.'}</Typography>
      <Stack direction={{xs:'column',md:'row'}} spacing={2}><TextField select fullWidth label="Export permitido" value={entry} disabled={busy||!status?.available} onChange={e=>{changed();setEntry(e.target.value as WasmLabExport);setArgs('')}}>{(status?.exports??['_start','run','add','calculate']).map(e=><MenuItem key={e} value={e}>{e}</MenuItem>)}</TextField><TextField fullWidth label="Argumentos i32 (hasta 8, separados por comas)" value={args} error={parsed===null} helperText={entry==='_start'?'_start no admite argumentos.':parsed===null?'Solo enteros con signo de 32 bits.':'Ejemplo: 20,22'} disabled={busy||entry==='_start'||!status?.available} onChange={e=>{changed();setArgs(e.target.value)}}/></Stack>
      <FormControlLabel control={<Checkbox checked={confirm} disabled={busy||!status?.available||!file||parsed===null} onChange={e=>setConfirm(e.target.checked)}/>} label="Autorizo esta ejecución concreta del módulo seleccionado y sus argumentos."/>
      <Button variant="contained" disabled={!ready} onClick={()=>void run()}>{busy?'Ejecutando…':'Ejecutar WASM una vez'}</Button>
      {result&&<Stack spacing={1}><Alert severity={result.status==='completed'?'success':'warning'}>{outcomes[result.status]??result.status} · {result.durationMs} ms {result.exitCode!==undefined?`· código ${result.exitCode}`:''}</Alert><Typography variant="caption" sx={{overflowWrap:'anywhere'}}>SHA-256 del módulo: {result.inputSha256} · {result.inputBytes} bytes · {result.export} ({result.argCount} argumentos)</Typography><Typography variant="subtitle2">Salida estándar</Typography><Box component="pre" sx={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:280,overflow:'auto',bgcolor:'background.default',p:1,borderRadius:1}}>{result.stdout||'(vacía)'}</Box><Typography variant="subtitle2">Diagnóstico del runtime</Typography><Box component="pre" sx={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:280,overflow:'auto',bgcolor:'background.default',p:1,borderRadius:1}}>{result.stderr||'(vacío)'}</Box></Stack>}
    </Stack>}
  </Panel>
}
