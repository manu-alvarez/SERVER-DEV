import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, realpath, stat, mkdtemp, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

// Standalone owner-only experiment. Never a Tool adapter, workflow, runtime
// profile, agent target, shell, or public demo endpoint. Off unless explicitly provisioned.
export const WASM_LIMITS = Object.freeze({ inputBytes: 256 * 1024, outputBytes: 32 * 1024, linearMemoryBytes: 64 * 1024 * 1024, fuel: 1_000_000, guestTimeoutMs: 500, bridgeTimeoutMs: 3000, maxArgs: 8, concurrent: 1 });
export const WASM_EXPORTS = ['_start', 'run', 'add', 'calculate'] as const;
export type WasmExport = typeof WASM_EXPORTS[number];
const PIN = '6e635ed08805ec8efa7b7685d39cca446b5637ed8292d6bbe31b2b5289a01c8f';
const MAGIC = Buffer.from([0,97,115,109,1,0,0,0]);
const BRIDGE = path.resolve(__dirname, '../../../experiments/wasm/runner.py');
const PROTOCOL_CAP = 256 * 1024;
export type WasmStatus = { available: boolean; reason: string; runtime: 'Wasmtime 52.0.0 · macOS x86_64'; limits: typeof WASM_LIMITS; exports: readonly WasmExport[]; busy: boolean };
export type WasmRequest = { module: string; export: WasmExport; args: number[]; confirm: 'run-restricted-wasm' };
export type GuestResult = { status: 'completed' | 'guest_trap' | 'fuel_exhausted' | 'memory_limit' | 'timeout' | 'output_limit' | 'rejected' | 'runtime_error' | 'cancelled'; durationMs: number; exitCode?: number; stdout?: string; stderr?: string };
export type WasmOutcome = { ok: false; status: 400 | 429 | 503; error: string } | { ok: true; result: GuestResult & { inputBytes: number; inputSha256: string; export: WasmExport; argCount: number } };
let active = false;

// Strict, canonical base64 and core module version header; no filename/path,
// runtime, flags, shell, WASM text, arbitrary JS, native executable or component.
export function parseWasmRequest(value: unknown): {ok:true; request:WasmRequest; binary:Buffer} | {ok:false; error:string} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {ok:false,error:'invalid_request'};
  const o = value as Record<string, unknown>;
  if (Object.keys(o).sort().join(',') !== 'args,confirm,export,module' || o.confirm !== 'run-restricted-wasm') return {ok:false,error:'explicit_confirmation_required'};
  if (typeof o.module !== 'string' || o.module.length > 4*Math.ceil(WASM_LIMITS.inputBytes/3) || !/^[A-Za-z0-9+/]+={0,2}$/.test(o.module)) return {ok:false,error:'invalid_module'};
  const binary=Buffer.from(o.module,'base64');
  if(binary.length < MAGIC.length || binary.length>WASM_LIMITS.inputBytes || !binary.subarray(0,MAGIC.length).equals(MAGIC) || binary.toString('base64')!==o.module) return {ok:false,error:'invalid_module'};
  if (!WASM_EXPORTS.includes(o.export as WasmExport)) return {ok:false,error:'invalid_export'};
  if (!Array.isArray(o.args) || o.args.length>WASM_LIMITS.maxArgs || (o.export==='_start'&&o.args.length!==0) || o.args.some(n=>typeof n!=='number'||!Number.isInteger(n)||n<-(2**31)||n>2**31-1)) return {ok:false,error:'invalid_arguments'};
  return {ok:true,request:o as WasmRequest,binary};
}
function state(available:boolean,reason:string):WasmStatus{return {available,reason,runtime:'Wasmtime 52.0.0 · macOS x86_64',limits:WASM_LIMITS,exports:WASM_EXPORTS,busy:active};}
async function fileDigest(file:string):Promise<string>{const h=createHash('sha256');for await(const chunk of createReadStream(file)) h.update(chunk);return h.digest('hex');}
async function runtimeConfig():Promise<{status:WasmStatus; runtime?:string; python?:string}> {
  if(process.env.UIEP_WASM_LAB_ENABLED!=='1') return {status:state(false,'lab_disabled')};
  if(process.platform!=='darwin'||process.arch!=='x64') return {status:state(false,'runtime_platform_unsupported')};
  const runtimePath=process.env.UIEP_WASM_LAB_RUNTIME,pythonPath=process.env.UIEP_WASM_LAB_PYTHON;
  if(!runtimePath||!pythonPath||!path.isAbsolute(runtimePath)||!path.isAbsolute(pythonPath))return {status:state(false,'operator_provisioning_required')};
  try {
    const [runtime,python]=await Promise.all([realpath(runtimePath),realpath(pythonPath)]);
    const [rt,py,bridge]=await Promise.all([stat(runtime),stat(python),stat(BRIDGE)]);
    if(!rt.isFile()||rt.size>128*1024*1024||!py.isFile()||!bridge.isFile())return {status:state(false,'runtime_files_unavailable')};
    await Promise.all([access(runtime,constants.X_OK),access(python,constants.X_OK)]);
    if(await fileDigest(runtime)!==PIN)return {status:state(false,'runtime_digest_mismatch')};
    return {status:state(true,'pinned_runtime_provisioned'),runtime,python};
  }catch{return {status:state(false,'runtime_files_unavailable')};}
}
export async function wasmLabStatus():Promise<WasmStatus>{return(await runtimeConfig()).status;}

function parseBridgeOutput(data:Buffer):GuestResult {
  try {
    const o=JSON.parse(data.toString('utf8')) as Record<string, unknown>;
    if(!o||!['completed','guest_trap','fuel_exhausted','memory_limit','timeout','output_limit','rejected','runtime_error'].includes(String(o.status))||typeof o.durationMs!=='number'||!Number.isFinite(o.durationMs)||o.durationMs<0||o.durationMs>10000)throw Error();
    if(o.exitCode!==undefined&&(!Number.isInteger(o.exitCode)||typeof o.exitCode!=='number'))throw Error();
    if((o.stdout!==undefined&&typeof o.stdout!=='string')||(o.stderr!==undefined&&typeof o.stderr!=='string'))throw Error();
    // Replacement characters in decoded malformed UTF-8 can inflate byte count;
    // output remains bounded by the protocol and source byte limit in the runner.
    if(String(o.stdout??'').length+String(o.stderr??'').length>WASM_LIMITS.outputBytes)throw Error();
    if(o.status==='completed'&&o.exitCode!==0)throw Error();
    return {status:o.status as GuestResult['status'],durationMs:o.durationMs,...(o.exitCode===undefined?{}:{exitCode:Number(o.exitCode)}),...(typeof o.stdout==='string'?{stdout:o.stdout}:{}),...(typeof o.stderr==='string'?{stderr:o.stderr}:{})};
  }catch{return {status:'runtime_error',durationMs:0};}
}
async function invokeBridge(python:string,runtime:string,request:WasmRequest,signal?:AbortSignal):Promise<GuestResult>{
  const start=Date.now(); let work:string|undefined;
  try {
    work=await mkdtemp(path.join(os.tmpdir(),'uiep-wasm-lab-'));
    if(signal?.aborted)return {status:'cancelled',durationMs:Date.now()-start};
    const cwd=work;
    return await new Promise<GuestResult>(resolve=>{
      // Fixed Python bridge, fixed args, no shell. Group-kill covers Python and
      // Wasmtime; guest is given no inherited env/stdin/filesystem/network.
      const p=spawn(python,['-I','-B','-S',BRIDGE,'--bridge','--runtime',runtime],{cwd,env:{TMPDIR:cwd},stdio:['pipe','pipe','pipe'],shell:false,detached:true});
      const chunks:Buffer[]=[];let bytes=0,reason:GuestResult['status']|undefined,done=false;
      const terminate=(why:GuestResult['status'])=>{ if(reason)return;reason=why; if(p.pid) {try{process.kill(-p.pid,'SIGKILL');}catch{p.kill('SIGKILL');}} };
      const abort=()=>terminate('cancelled');
      const timer=setTimeout(()=>terminate('timeout'),WASM_LIMITS.bridgeTimeoutMs);
      const finish=(result:GuestResult)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);resolve(result);};
      signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
      p.stdout.on('data',(data:Buffer)=>{bytes+=data.length;if(bytes>PROTOCOL_CAP){terminate('output_limit');return;}chunks.push(data);});
      p.stderr.on('data',(data:Buffer)=>{bytes+=data.length;if(bytes>PROTOCOL_CAP)terminate('output_limit');});
      p.stdin.on('error',()=>terminate('runtime_error'));
      p.on('error',()=>finish({status:reason??'runtime_error',durationMs:Date.now()-start}));
      p.on('close',code=>finish(reason?{status:reason,durationMs:Date.now()-start}:code===0?parseBridgeOutput(Buffer.concat(chunks)):{status:'runtime_error',durationMs:Date.now()-start}));
      p.stdin.end(JSON.stringify({module:request.module,export:request.export,args:request.args}));
    });
  }catch{return {status:'runtime_error',durationMs:Date.now()-start};}
  finally{if(work)await rm(work,{recursive:true,force:true}).catch(()=>undefined);}
}
export async function runWasmLab(value:unknown,signal?:AbortSignal):Promise<WasmOutcome>{
  const parsed=parseWasmRequest(value);if(!parsed.ok)return {ok:false,status:400,error:parsed.error};
  if(active)return {ok:false,status:429,error:'wasm_lab_busy'};
  active=true;
  try{
    const config=await runtimeConfig();if(!config.status.available||!config.runtime||!config.python)return {ok:false,status:503,error:config.status.reason};
    const r=await invokeBridge(config.python,config.runtime,parsed.request,signal);
    return {ok:true,result:{...r,inputBytes:parsed.binary.length,inputSha256:createHash('sha256').update(parsed.binary).digest('hex'),export:parsed.request.export,argCount:parsed.request.args.length}};
  }finally{active=false;}
}
