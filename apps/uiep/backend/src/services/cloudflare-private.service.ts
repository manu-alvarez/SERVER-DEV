import type { ModelProfileV1 } from '@uiep/agent-spec';
import type { ProviderChatResult, RuntimeChatMessage, RuntimeChatTool } from './model-gateway.service';
export const CLOUDFLARE_WORKER_ENDPOINT_REF='UIEP_CLOUDFLARE_WORKER_URL';
export const CLOUDFLARE_WORKER_KEY_REF='UIEP_CLOUDFLARE_WORKER_BEARER';
export const CLOUDFLARE_GEMMA_MODEL='@cf/google/gemma-4-26b-a4b-it';
const MAX_INPUT_BYTES=1200, MAX_OUTPUT=64, MAX_RESPONSE=16384;
export type CloudflarePrivateSettings={ok:true;url:string;key:string}|{ok:false;error:string};
/** Dedicated operator-controlled relay only; never generic Workers/OpenAI URL. The
 * deployment launcher must separately permit one exact endpoint in its network
 * gate after account Free plan validation. Disabled without attestation. */
export function cloudflarePrivateSettings(profile:ModelProfileV1,now=Date.now()):CloudflarePrivateSettings {
 if(profile.spec.provider!=='cloudflare-workers-ai'||profile.spec.model!==CLOUDFLARE_GEMMA_MODEL)return {ok:false,error:'cloudflare_exact_model_required'};
 if(profile.spec.costTier!=='free'||profile.spec.capabilities.some(c=>!['chat','completion'].includes(c)))return {ok:false,error:'cloudflare_free_text_profile_required'};
 if((profile.spec.endpointEnv&&profile.spec.endpointEnv!==CLOUDFLARE_WORKER_ENDPOINT_REF)||(profile.spec.secretsRef&&profile.spec.secretsRef!=='env:'+CLOUDFLARE_WORKER_KEY_REF))return {ok:false,error:'cloudflare_reference_not_allowed'};
 const base=process.env[CLOUDFLARE_WORKER_ENDPOINT_REF]??'';
 // Exact hostname assigned once by the operator, dedicated worker prefix and
 // one workers.dev host only. No path, custom host, redirect, query or fallback.
 if(!/^https:\/\/uiep-private-ai\.[a-z0-9-]{1,63}\.workers\.dev$/.test(base))return {ok:false,error:'cloudflare_endpoint_not_allowed'};
 const key=process.env[CLOUDFLARE_WORKER_KEY_REF];if(!key||!(/^[a-f0-9]{64}$/).test(key))return {ok:false,error:'cloudflare_dedicated_bearer_missing'};
 const end=Date.parse(process.env.UIEP_CLOUDFLARE_FREE_PLAN_VERIFIED_UNTIL??'');
 if(process.env.UIEP_CLOUDFLARE_FREE_PLAN_VERIFIED!=='true'||!Number.isFinite(end)||end<=now||end-now>86400000)return {ok:false,error:'cloudflare_free_plan_unverified'};
 return {ok:true,url:base+'/v1/chat/completions',key};
}
async function boundedJSON(response:Response):Promise<unknown>{const reader=response.body?.getReader();if(!reader)throw Error('empty_response');let total=0;const chunks:Uint8Array[]=[];try{for(;;){const r=await reader.read();if(r.done)break;total+=r.value.length;if(total>MAX_RESPONSE){void reader.cancel().catch(()=>undefined);throw Error('response_limit');}chunks.push(r.value);}return JSON.parse(Buffer.concat(chunks).toString('utf8'));}finally{reader.releaseLock();}}
export async function cloudflarePrivateChat(profile:ModelProfileV1,opts:{messages:RuntimeChatMessage[];tools?:RuntimeChatTool[];numPredict?:number;timeoutMs?:number;signal?:AbortSignal}):Promise<ProviderChatResult>{
 if(opts.signal?.aborted)return {ok:false,error:'provider_cancelled'};
 const settings=cloudflarePrivateSettings(profile);if(!settings.ok)return settings;
 if(opts.tools?.length)return {ok:false,error:'provider_tools_not_verified'};
 if(opts.messages.length<1||opts.messages.length>4||opts.messages.at(-1)?.role!=='user')return {ok:false,error:'cloudflare_input_limit'};
 let size=0;
 for(const [i,m] of opts.messages.entries()){
  if(!['system','user','assistant'].includes(m.role)||m.role==='system'&&i!==0||m.toolCalls?.length||m.toolCallId||m.toolName||typeof m.content!=='string'||!m.content)return {ok:false,error:'cloudflare_text_only'};
  size+=Buffer.byteLength(m.content);
 }
 if(size>MAX_INPUT_BYTES)return {ok:false,error:'cloudflare_input_limit'};
 const n=opts.numPredict??MAX_OUTPUT;if(!Number.isInteger(n)||n<1)return {ok:false,error:'cloudflare_output_limit'};
 const max=Math.min(n,profile.spec.maxOutputTokens??MAX_OUTPUT,MAX_OUTPUT);
 const deadline=AbortSignal.timeout(Number.isFinite(opts.timeoutMs)?Math.max(1,Math.min(opts.timeoutMs!,30000)):30000);
 const signal=opts.signal?AbortSignal.any([opts.signal,deadline]):deadline;
 try{
  const response=await fetch(settings.url,{method:'POST',redirect:'error',headers:{authorization:'Bearer '+settings.key,'content-type':'application/json'},body:JSON.stringify({model:CLOUDFLARE_GEMMA_MODEL,messages:opts.messages.map(m=>({role:m.role,content:m.content})),max_tokens:max,stream:false}),signal});
  if(signal.aborted){void response.body?.cancel().catch(()=>undefined);return {ok:false,error:opts.signal?.aborted?'provider_cancelled':'provider_timeout'};}
  if(!response.ok){void response.body?.cancel().catch(()=>undefined);return {ok:false,error:'cloudflare_status_'+response.status};}
  const result=await boundedJSON(response) as {model?:string;choices?:Array<{finish_reason?:string;message?:{content?:unknown;tool_calls?:unknown[]}}> ;usage?:{prompt_tokens?:number;completion_tokens?:number}};
  if(signal.aborted)return {ok:false,error:opts.signal?.aborted?'provider_cancelled':'provider_timeout'};
  const c=result?.choices?.[0];if(result?.model!==CLOUDFLARE_GEMMA_MODEL||!c||c.finish_reason!=='stop'||typeof c.message?.content!=='string'||!c.message.content.trim()||c.message.tool_calls?.length)return {ok:false,error:'cloudflare_response_invalid'};
  const u=result.usage;const tokens=Number.isSafeInteger(u?.prompt_tokens)&&Number.isSafeInteger(u?.completion_tokens)&&u!.prompt_tokens!>=0&&u!.completion_tokens!>=0?{prompt:u!.prompt_tokens!,completion:u!.completion_tokens!}:undefined;
  return {ok:true,content:c.message.content,toolCalls:[],...(tokens?{tokens}:{})};
 }catch{return {ok:false,error:signal.aborted?opts.signal?.aborted?'provider_cancelled':'provider_timeout':'cloudflare_transport_or_response_invalid'};}
}
