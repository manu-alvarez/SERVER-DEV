import test from 'node:test';import assert from 'node:assert/strict';
import worker,{MODEL,UIEPQuota,freePolicyActive,validateInput} from './worker.mjs';
const key='a'.repeat(64),policy={UIEP_FREE_PLAN_VERIFIED:'true',UIEP_FREE_PLAN_VERIFIED_UNTIL:new Date(Date.now()+3600000).toISOString(),UIEP_WORKER_BEARER:key};
const body={model:MODEL,messages:[{role:'user',content:'synthetic only'}],max_tokens:8,stream:false};
const req=(value=body,token=key,url='https://w.example/v1/chat/completions')=>new Request(url,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(value)});
function fixture(ai){let record;let mutex=Promise.resolve();const storage={transaction(fn){const next=mutex.then(()=>fn({get:async()=>structuredClone(record),put:async(_,v)=>{record=structuredClone(v);}}));mutex=next.catch(()=>{});return next;}};const env={...policy,AI:ai};const quota=new UIEPQuota({storage},env);env.QUOTA={idFromName:()=>1,get:()=>({fetch:q=>quota.fetch(q)})};return {env,quota,storage,record:()=>record};}
const response=async()=>({choices:[{finish_reason:'stop',message:{content:'OK'}}],usage:{prompt_tokens:4,completion_tokens:2}});
test('requires explicit current Free attestation, token, exact model, API shape and bounds before binding',async()=>{
 let calls=0;const f=fixture({run:async()=>{calls++;return response();}});
 assert.equal(freePolicyActive({}),false);assert.equal((await worker.fetch(req(),{...f.env,UIEP_FREE_PLAN_VERIFIED:'false'})).status,503);
 assert.equal((await worker.fetch(req(body,'b'.repeat(64)),f.env)).status,401);
 for(const v of [{...body,model:'paid'},{...body,tools:[]},{...body,max_tokens:65},{...body,stream:true},{...body,messages:[{role:'user',content:'x'.repeat(1201)}]}])assert.equal((await worker.fetch(req(v),f.env)).status,400);
 assert.equal((await worker.fetch(req(body,key,'https://w.example/elsewhere'),f.env)).status,404);assert.equal(calls,0);assert.equal(validateInput(body).max_tokens,8);
});
test('durable cap counts all attempts, successful one global request at a time and 10/day',async()=>{
 let resolve;let calls=0;const f=fixture({run:async()=>{calls++;if(calls===1)return new Promise(r=>resolve=r);return response();}});
 const first=worker.fetch(req(),f.env);while(!resolve)await new Promise(r=>setTimeout(r,1));
 assert.equal((await worker.fetch(req(),f.env)).status,429);assert.equal(calls,1);resolve(await response());assert.equal((await first).status,200);
 for(let i=0;i<9;i++)assert.equal((await worker.fetch(req(),f.env)).status,200);
 assert.equal((await worker.fetch(req(),f.env)).status,429);assert.equal(calls,10);assert.equal(f.record().count,10);assert.equal(f.record().busy,false);
});
test('provider 429 and ambiguous failure retain durable fence, no automatic retry after recreated instance',async()=>{
 let calls=0;const f=fixture({run:async()=>{calls++;throw Object.assign(Error('sensitive'),{status:429});}});
 const result=await worker.fetch(req(),f.env);assert.equal(result.status,429);assert.deepEqual(await result.json(),{error:'provider_quota_exhausted'});
 const next=new UIEPQuota({storage:f.storage},f.env);const q=new Request('https://quota.internal/inference',{method:'POST',body:JSON.stringify(body)});
 assert.equal((await next.fetch(q)).status,429);assert.equal(calls,1);assert.equal(f.record().busy,true);
});
