'use strict';
// Optional dedicated egress gate for the private Mac launcher; not loaded or
// enabled by default. Never set global fetch from this module automatically.
const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');
const MODEL='@cf/google/gemma-4-26b-a4b-it';
function privateRead(dir,name,max){const d=fs.lstatSync(dir);if(!d.isDirectory()||d.isSymbolicLink()||d.uid!==process.getuid()||(d.mode&0o077)!==0)throw Error('private_dir_invalid');const fd=fs.openSync(path.join(dir,name),fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o077)!==0||s.size<1||s.size>max)throw Error('private_file_invalid');return fs.readFileSync(fd,'utf8');}finally{fs.closeSync(fd);}}
function validatedConfig(config,key,now=Date.now()){
 const expiry=Date.parse(config?.verifiedUntil??'');
 if(!config||config.accountPlan!=='workers-free'||config.ownerApproved!==true||config.model!==MODEL||!/^https:\/\/uiep-private-ai\.[a-z0-9-]{1,63}\.workers\.dev$/.test(config.endpoint??'')||!Number.isFinite(expiry)||expiry<=now||expiry-now>86400000||typeof key!=='string'||!(/^[a-f0-9]{64}$/).test(key))return null;
 return {base:config.endpoint,url:config.endpoint+'/v1/chat/completions',key,expiry};
}
function loadPrivateRelayConfig(secretsDir){try{return validatedConfig(JSON.parse(privateRead(secretsDir,'cloudflare-worker.json',2048)),privateRead(secretsDir,'cloudflare-worker.key',65).trim());}catch{return null;}}
function constantEqual(a,b){const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&crypto.timingSafeEqual(x,y);}
function bodyValid(raw){try{if(typeof raw!=='string'||Buffer.byteLength(raw)>4096)return false;const v=JSON.parse(raw);if(!v||Object.keys(v).some(k=>!['model','messages','max_tokens','stream'].includes(k))||v.model!==MODEL||v.stream!==false||!Number.isInteger(v.max_tokens)||v.max_tokens<1||v.max_tokens>64||!Array.isArray(v.messages)||v.messages.length<1||v.messages.length>4||v.messages.at(-1)?.role!=='user')return false;let size=0;for(const [i,m] of v.messages.entries()){if(!m||typeof m!=='object'||Array.isArray(m)||Object.keys(m).length!==2||!['user','assistant','system'].includes(m.role)||m.role==='system'&&i!==0||typeof m.content!=='string'||!m.content)return false;size+=Buffer.byteLength(m.content);}return size<=1200;}catch{return false;}}
function createPrivateRelayGate(nativeFetch,cfg){return async(input,init)=>{
 if(!cfg||Date.now()>=cfg.expiry||typeof input!=='string'||input!==cfg.url||init?.method!=='POST'||init?.redirect!=='error'||!bodyValid(init?.body))throw Error('private_local_outbound_fetch_disabled');
 const headers=new Headers(init.headers);const auth=headers.get('authorization')??'';if(!constantEqual(auth,'Bearer '+cfg.key)||headers.get('content-type')!=='application/json'||[...headers.keys()].some(k=>!['authorization','content-type'].includes(k)))throw Error('private_local_outbound_fetch_disabled');
 // Reconstruct rather than forwarding arbitrary method or options.
 return nativeFetch(cfg.url,{method:'POST',redirect:'error',headers:{authorization:'Bearer '+cfg.key,'content-type':'application/json'},body:init.body,signal:init.signal});
};}
function relayEnvironment(cfg){if(!cfg||Date.now()>=cfg.expiry)return {};return {UIEP_CLOUDFLARE_WORKER_URL:cfg.base,UIEP_CLOUDFLARE_WORKER_BEARER:cfg.key,UIEP_CLOUDFLARE_FREE_PLAN_VERIFIED:'true',UIEP_CLOUDFLARE_FREE_PLAN_VERIFIED_UNTIL:new Date(cfg.expiry).toISOString()};}
module.exports={loadPrivateRelayConfig,validatedConfig,createPrivateRelayGate,relayEnvironment};
