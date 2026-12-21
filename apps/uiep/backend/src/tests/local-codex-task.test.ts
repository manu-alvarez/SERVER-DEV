import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp,rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { codexTaskPolicyValid,codexTaskArguments,CodexTaskOutput,runCodexTaskProcess,runLocalCodexSyntheticCheck } from '../services/local-codex-task.service';
const event = (type:string, extra:object={})=>JSON.stringify({type,...extra})+'\n';
const success = event('thread.started')+event('turn.started')+event('item.completed',{item:{type:'agent_message',text:'{"ok":true}'}})+event('turn.completed',{usage:{input_tokens:3,output_tokens:2}});
const now=Date.now();
test('requires explicit current bounded account attestation, fixed local argv and restrictive flags',async()=>{
  const policy={allowSyntheticCheck:true,includedAllowanceVerified:true,additionalCreditsDisabled:true,verifiedUntil:new Date(now+3600000).toISOString()};
  assert.equal(codexTaskPolicyValid(JSON.stringify(policy),now),true);
  for(const p of [{...policy,additionalCreditsDisabled:false},{...policy,verifiedUntil:new Date(now-1).toISOString()},{...policy,verifiedUntil:new Date(now+48*3600000).toISOString()}])assert.equal(codexTaskPolicyValid(JSON.stringify(p),now),false);
  const args=codexTaskArguments('/tmp/isolated','/tmp/schema');
  for(const token of ['--no-daemon','never','--ignore-user-config','--ephemeral','--no-subagents','read-only','--output-schema','--json','shell_tool','apps','plugins','browser_use','computer_use','forced_login_method="chatgpt"','web_search="disabled"'])assert.ok(args.includes(token));
  assert.equal(args.includes('--dangerously-bypass-approvals-and-sandbox'),false);
  const previous=process.env.UIEP_CODEX_TASK_POLICY_JSON;delete process.env.UIEP_CODEX_TASK_POLICY_JSON;
  assert.deepEqual(await runLocalCodexSyntheticCheck(),{ok:false,error:'codex_policy_not_attested'});
  if(previous!==undefined)process.env.UIEP_CODEX_TASK_POLICY_JSON=previous;
});
test('JSONL requires completed structured turn; denies tool activity, bad schema, multiple turns',()=>{
  const parse=(s:string)=>{const o=new CodexTaskOutput();o.push(s.slice(0,9));o.push(s.slice(9));return o.finish(0);};
  assert.deepEqual(parse(success),{ok:true,usage:{input:3,output:2}});
  assert.deepEqual(parse(event('item.completed',{item:{type:'command_execution',command:'ignored'}})),{ok:false,error:'codex_forbidden_activity'});
  assert.deepEqual(parse(success+event('turn.completed')),{ok:false,error:'codex_multiple_turns'});
  assert.deepEqual(parse(success.replace('true','false')),{ok:false,error:'codex_schema_mismatch'});
  assert.deepEqual(parse(event('turn.started')),{ok:false,error:'codex_task_incomplete'});
  assert.deepEqual(parse('x'.repeat(140000)),{ok:false,error:'codex_output_limit'});
});
test('real subprocess fixtures: structured output, no raw stderr leak, bounded timeout, external cancel',async()=>{
  const cwd=await mkdtemp(path.join(os.tmpdir(),'uiep-codex-fixture-'));
  const run=(source:string,ms=2000,signal?:AbortSignal)=>runCodexTaskProcess(process.execPath,['-e',source],cwd,{PATH:'/usr/bin:/bin'},'synthetic',ms,signal);
  try {
    assert.deepEqual(await run(`process.stdin.resume();process.stdin.on('end',()=>process.stdout.write(${JSON.stringify(success)}));`),{ok:true,usage:{input:3,output:2}});
    assert.deepEqual(await run('process.stderr.write("private-message");process.exit(1)'),{ok:false,error:'codex_task_incomplete'});
    assert.deepEqual(await run('setTimeout(()=>{},5000)',30),{ok:false,error:'codex_timeout'});
    const controller=new AbortController();const pending=run('setTimeout(()=>{},5000)',1000,controller.signal);setTimeout(()=>controller.abort(),30);
    assert.deepEqual(await pending,{ok:false,error:'codex_cancelled'});
    assert.deepEqual(await run('process.stdout.write("x".repeat(150000));setTimeout(()=>{},2000)'),{ok:false,error:'codex_output_limit'});
  }finally{await rm(cwd,{recursive:true,force:true});}
});
