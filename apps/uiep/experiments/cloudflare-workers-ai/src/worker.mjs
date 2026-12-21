export const MODEL = '@cf/google/gemma-4-26b-a4b-it';
const MAX_JSON = 4096;
const MAX_INPUT_BYTES = 1200;
const MAX_OUTPUT = 64;
const DAILY_REQUESTS = 10;
const MAX_BODY_RESPONSE = 8192;
const enc = new TextEncoder();
function json(value, status=200) { return new Response(JSON.stringify(value), {status, headers:{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'}}); }
function blocked(error, status=503) { return json({error},status); }
export function freePolicyActive(env, now=Date.now()) {
  const end = Date.parse(env.UIEP_FREE_PLAN_VERIFIED_UNTIL ?? '');
  return env.UIEP_FREE_PLAN_VERIFIED === 'true' && Number.isFinite(end) && end > now && end-now <= 24*3600000;
}
function bearerValid(request, env) {
  const key=env.UIEP_WORKER_BEARER;
  if(typeof key!=='string'|| !/^[0-9a-f]{64}$/.test(key))return false;
  const got=request.headers.get('authorization')??'';
  if(!/^Bearer [0-9a-f]{64}$/.test(got))return false;
  let diff=0; for(let i=0;i<64;i++) diff|=key.charCodeAt(i)^got.charCodeAt(7+i);
  return diff===0;
}
async function boundedJSON(request) {
  const declared=request.headers.get('content-length');
  if(declared!==null && (!/^\d+$/.test(declared)||Number(declared)>MAX_JSON))throw Error('body_limit');
  const reader=request.body?.getReader(); if(!reader)throw Error('body_invalid');
  const chunks=[];let total=0;
  try {while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>MAX_JSON){void reader.cancel();throw Error('body_limit');}chunks.push(value);}}
  finally {reader.releaseLock();}
  const bytes=new Uint8Array(total);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.byteLength;}
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}
export function validateInput(value) {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['model','messages','max_tokens','stream'].includes(k)))return null;
  if(value.model!==MODEL||value.stream!==false||!Array.isArray(value.messages)||value.messages.length<1||value.messages.length>4)return null;
  if(!Number.isInteger(value.max_tokens)||value.max_tokens<1||value.max_tokens>MAX_OUTPUT)return null;
  let size=0;
  for(const [i,m] of value.messages.entries()){
    if(!m||typeof m!=='object'||Array.isArray(m)||Object.keys(m).length!==2||!['system','user','assistant'].includes(m.role)||typeof m.content!=='string'||m.content.length<1|| (m.role==='system'&&i!==0))return null;
    size+=enc.encode(m.content).length;
  }
  if(size>MAX_INPUT_BYTES||value.messages.at(-1).role!=='user')return null;
  return {messages:value.messages.map(m=>({role:m.role,content:m.content})),max_tokens:value.max_tokens};
}
export default {
  async fetch(request,env) {
    const url=new URL(request.url);
    if(url.pathname!=='/v1/chat/completions'||url.search||request.method!=='POST')return blocked('not_found',404);
    if(!bearerValid(request,env))return blocked('unauthorized',401);
    if(!freePolicyActive(env))return blocked('free_plan_unverified');
    if(!env.QUOTA||!env.AI)return blocked('bindings_unavailable');
    if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')??''))return blocked('invalid_content_type',415);
    let body;try{body=await boundedJSON(request);}catch{return blocked('invalid_or_oversize_body',400);}
    const input=validateInput(body);if(!input)return blocked('invalid_invocation',400);
    try {
      const stub=env.QUOTA.get(env.QUOTA.idFromName('uiep-one-global-quota-v1'));
      return await stub.fetch(new Request('https://quota.internal/inference',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({model:MODEL,stream:false,...input})}));
    } catch {return blocked('quota_or_binding_unavailable');}
  }
};

/** Single SQLite-backed Durable Object: serialised persistent reservation. No
 * refund on failure, no stale-lock retry; manual incident recovery required if
 * remote completion is uncertain. Only this worker's cap, NOT account-wide usage. */
export class UIEPQuota {
  constructor(state,env){this.storage=state.storage;this.env=env;}
  async fetch(request){
    if(request.method!=='POST'||new URL(request.url).pathname!=='/inference')return blocked('not_found',404);
    if(!freePolicyActive(this.env))return blocked('free_plan_unverified');
    const input=validateInput(await boundedJSON(request).catch(()=>null));if(!input)return blocked('invalid_invocation',400);
    const day=new Date().toISOString().slice(0,10);
    let reservation;
    try {
      reservation=await this.storage.transaction(async txn=>{
        const previous=await txn.get('usage');
        if(previous && (typeof previous.day!=='string'||!Number.isInteger(previous.count)||previous.count<0||typeof previous.busy!=='boolean'))throw Error('ledger_invalid');
        // Never unlock uncertain in-flight effect merely because midnight passed.
        if(previous?.busy)return 'busy';
        const count=previous?.day===day?previous.count:0;
        if(count>=DAILY_REQUESTS)return 'quota';
        await txn.put('usage',{day,count:count+1,busy:true});
        return 'reserved';
      });
    }catch{return blocked('quota_store_unavailable');}
    if(reservation!=='reserved')return blocked(reservation==='quota'?'uiep_daily_quota_exhausted':'uiep_inference_busy_or_uncertain',429);
    try {
      // Direct native AI binding, no AI Gateway, third-party model, fallback or tools.
      const result=await this.env.AI.run(MODEL,{messages:input.messages,max_completion_tokens:input.max_tokens,stream:false,store:false});
      const choice=result?.choices?.[0];
      if(!choice||typeof choice.finish_reason!=='string'||choice.message?.tool_calls?.length||typeof choice.message?.content!=='string'||enc.encode(choice.message.content).length>MAX_BODY_RESPONSE)return blocked('provider_response_invalid');
      // On confirmed response only, release the busy fence; never refund quota.
      await this.storage.transaction(async txn=>{const x=await txn.get('usage');if(!x||!x.busy)throw Error('ledger_invalid');await txn.put('usage',{...x,busy:false});});
      // Cloudflare native response usage may be absent. Do not invent billed cost.
      const usage=result.usage;
      if(choice.finish_reason!=='stop')return blocked('provider_completion_incomplete');
      return json({model:MODEL,choices:[{message:{role:'assistant',content:choice.message.content},finish_reason:choice.finish_reason}], ...(usage&&Number.isSafeInteger(usage.prompt_tokens)&&Number.isSafeInteger(usage.completion_tokens)?{usage:{prompt_tokens:usage.prompt_tokens,completion_tokens:usage.completion_tokens}}:{})});
    }catch(e){
      // A definite provider 429/403 or ambiguous timeout still consumes a slot.
      // Retain fence: operator must review account usage and outstanding request.
      const code=Number(e?.status??e?.statusCode);
      return blocked(code===429?'provider_quota_exhausted':code===403?'provider_not_entitled':'provider_failed_or_uncertain',code===429?429:503);
    }
  }
}
