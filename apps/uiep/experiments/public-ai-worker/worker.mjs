// Candidate, deliberately not deployed. Dedicated Workers Free account only.
export const MODEL='@cf/ibm-granite/granite-4.0-h-micro';
const ORIGINS=new Set(['https://manuelalvarez.dev','https://manu-alvarez.github.io']);
const KINDS=new Set(['agent','workflow','multi-agent-system','knowledge-base','tool-collection','evaluation','rag-system','mcp-server','prompt-system','skill-pack','framework','harness','application','agentic-app','api-platform','saas','source-project']);
export const CAPS=Object.freeze({bodyBytes:6144,textBytes:2500,outputTokens:512,outputBytes:20000,dailyCalls:200,timeoutMs:15000});
const enc=new TextEncoder();
function json(status,value,origin){const headers={'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','vary':'Origin'};if(ORIGINS.has(origin))headers['access-control-allow-origin']=origin;return new Response(JSON.stringify(value),{status,headers});}
async function boundedBody(req){if(!req.body)throw Error('missing');const declared=req.headers.get('content-length');if(declared&&(!/^\d+$/.test(declared)||Number(declared)>CAPS.bodyBytes))throw Error('size');const reader=req.body.getReader(),chunks=[];let size=0;try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>CAPS.bodyBytes){void reader.cancel();throw Error('size');}chunks.push(value);}const all=new Uint8Array(size);let offset=0;for(const c of chunks){all.set(c,offset);offset+=c.length;}return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(all));}finally{reader.releaseLock();}}
function parse(body){if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).sort().join(',')!=='consent,kind,text,turnstileToken'||body.consent!==true||!KINDS.has(body.kind)||typeof body.text!=='string'||!body.text.trim()||enc.encode(body.text).length>CAPS.textBytes||typeof body.turnstileToken!=='string'||body.turnstileToken.length<1||body.turnstileToken.length>2048)return null;return {kind:body.kind,text:body.text.trim(),turnstileToken:body.turnstileToken};}
const bad=(status,error,origin)=>json(status,{ok:false,error,localFallback:true},origin);
function configured(env){const expiry=Date.parse(env.FREE_PLAN_VERIFIED_UNTIL??'');const now=Date.now();return env.PUBLIC_AI_ENABLED==='1'&&env.FREE_PLAN_ATTESTED==='1'&&Number.isFinite(expiry)&&expiry>now&&expiry-now<=7*86400000&&typeof env.TURNSTILE_SECRET==='string'&&env.TURNSTILE_SECRET.length>0&&typeof env.AI?.run==='function'&&typeof env.BUDGET?.idFromName==='function'&&typeof env.LIMITER?.limit==='function';}
const timeout=(promise,ms)=>{let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('timeout')),ms);})]).finally(()=>clearTimeout(timer));};
// Injection argument is for CPU-only offline tests. Default production handler
// always uses fixed Siteverify URL + account binding (never client-provided URL/model).
export function createHandler(verifyFetch=(...args)=>fetch(...args)){return {async fetch(req,env){const origin=req.headers.get('origin')??'',url=new URL(req.url);if(!ORIGINS.has(origin))return bad(403,'origin_denied',origin);if(url.pathname!=='/v1/draft'&&url.pathname!=='/v1/status')return bad(404,'route_not_found',origin);
 if(req.method==='OPTIONS'){if(url.pathname!=='/v1/draft'||req.headers.get('access-control-request-method')!=='POST')return bad(405,'method_denied',origin);return new Response(null,{status:204,headers:{'access-control-allow-origin':origin,'access-control-allow-methods':'POST','access-control-allow-headers':'content-type','access-control-max-age':'600','vary':'Origin'}});}
 if(url.pathname==='/v1/status'){if(req.method!=='GET')return bad(405,'method_denied',origin);return json(200,{enabled:configured(env),model:configured(env)?MODEL:null,limits:{inputBytes:CAPS.textBytes,outputTokens:CAPS.outputTokens}},origin);}
 if(req.method!=='POST'||req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return bad(405,'method_or_media_denied',origin);
 if(!configured(env))return bad(503,'public_ai_unavailable',origin);
 // No account session, provider API keys, origin credentials, or user-supplied model.
 const ip=req.headers.get('cf-connecting-ip');if(!ip||ip.length>64)return bad(403,'client_unverified',origin);
 let body;try{body=parse(await boundedBody(req));}catch(e){return bad(e.message==='size'?413:400,'invalid_request',origin);}if(!body)return bad(400,'invalid_request',origin);
 try{
  const rate=await env.LIMITER.limit({key:'uiep-draft:'+ip});if(!rate?.success)return bad(429,'rate_limited',origin);
  const verification=await timeout(verifyFetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({secret:env.TURNSTILE_SECRET,response:body.turnstileToken,remoteip:ip})}),5000);
  if(!verification.ok)return bad(403,'visitor_unverified',origin);const proof=await verification.json();if(proof?.success!==true||proof.action!=='uiep-draft'||proof.hostname!==new URL(origin).hostname)return bad(403,'visitor_unverified',origin);
  // Atomic per-account Worker quota; reservation is never refunded, including failure.
  const quota=env.BUDGET.get(env.BUDGET.idFromName('uiep-public-draft-global'));
  const reserved=await timeout(quota.fetch('https://quota.internal/reserve',{method:'POST'}),3000);
  if(reserved.status===429)return bad(429,'daily_budget_exhausted',origin);if(!reserved.ok||(await reserved.json())?.reserved!==true)return bad(503,'budget_unavailable',origin);
  const start=Date.now();let response;
  try{response=await timeout(env.AI.run(MODEL,{messages:[{role:'system',content:`Eres un asistente de diseño de artefactos declarativos UIEP (${body.kind}). Propón un borrador de texto o JSON legible, no ejecutes código ni herramientas, no supongas capacidades, credenciales o despliegues. El usuario revisará y validará mediante contratos locales. Nunca solicites secretos. Responde en español claro.`},{role:'user',content:body.text}],max_tokens:CAPS.outputTokens,stream:false,temperature:0.2}),CAPS.timeoutMs);}catch(e){return bad(Number(e?.status)===429||Number(e?.code)===3036?429:503,'model_unavailable',origin);}
  if(!response||typeof response.response!=='string'||!response.response.trim()||enc.encode(response.response).length>CAPS.outputBytes||response.tool_calls!==undefined&&(!Array.isArray(response.tool_calls)||response.tool_calls.length!==0))return bad(502,'model_output_rejected',origin);
  return json(200,{ok:true,kind:body.kind,model:MODEL,draft:response.response,elapsedMs:Date.now()-start,validated:false,executed:false},origin);
 }catch{return bad(503,'public_ai_unavailable',origin);}
}};}
export default createHandler();
// Strict global daily counter, single SQLite-backed durable object. No prompt,
// output, IP, token, or credentials in storage. No public DO route.
export class DailyBudget {
 constructor(state){this.state=state;this.sql=state.storage.sql;this.sql.exec('CREATE TABLE IF NOT EXISTS budget (singleton INTEGER PRIMARY KEY CHECK(singleton=1), day TEXT NOT NULL, used INTEGER NOT NULL CHECK(used>=0))');}
 async fetch(req){if(req.method!=='POST'||new URL(req.url).pathname!=='/reserve')return new Response(null,{status:404});try{const reserved=this.state.storage.transactionSync(()=>{const today=new Date().toISOString().slice(0,10),existing=this.sql.exec('SELECT day,used FROM budget WHERE singleton=1').toArray()[0];const used=existing?.day===today?Number(existing.used):0;if(!Number.isSafeInteger(used)||used<0)throw Error('invalid budget');if(used>=CAPS.dailyCalls)return false;this.sql.exec('INSERT INTO budget(singleton,day,used) VALUES(1,?,?) ON CONFLICT(singleton) DO UPDATE SET day=excluded.day,used=excluded.used',today,used+1);return true;});return new Response(JSON.stringify({reserved}),{status:reserved?200:429,headers:{'content-type':'application/json'}});}catch{return new Response(null,{status:503});}}
}
