import { test } from 'node:test';
import assert from 'node:assert/strict';
import './helpers/test-env';
import { assessBehaviorEvidence, runQualityChecks } from '../services/quality-engine.service';
import { seedDefaultModelProfile } from '../services/model-gateway.service';
import { runGeneration } from '../services/engineering-generator.service';

test('behavior evidence fails closed on empty, partial, unsupported and malformed terminal results', () => {
  const record = (result?: Record<string, unknown>, status='succeeded') => ({ runId:'run-fixture',status,result });
  for (const result of [undefined, {}, {status:200,body:{}}, {status:200,body:{verdict:'pass',metrics:{cases:0,passed:0,ratio:0,f1Mean:0}}}, {body:{metrics:{cases:1,passed:1,ratio:1,f1Mean:1}}}, {body:{verdict:'pass',metrics:{cases:1,passed:1,ratio:1,f1Mean:1}}}]) {
    assert.equal(assessBehaviorEvidence('EvaluationDataset',2,record(result)).passed,false);
  }
  assert.equal(assessBehaviorEvidence('Harness',1,record({body:{fixtures:[],passed:0,total:0}})).passed,false);
  assert.equal(assessBehaviorEvidence('Harness',1,record({body:{fixtures:[{passed:'true'}],passed:1,total:1}})).passed,false);
  assert.equal(assessBehaviorEvidence('ApiPlatform',1,record({body:{verdict:'pass'}})).passed,false);
  const dataset={status:200,body:{verdict:'pass',metrics:{cases:2,passed:2,ratio:1,f1Mean:1}}};
  assert.equal(assessBehaviorEvidence('EvaluationDataset',2,record(dataset)).passed,true);
  assert.equal(assessBehaviorEvidence('EvaluationDataset',2,record(dataset,'failed')).passed,false);
  const harness={status:200,body:{fixtures:[{passed:true}],passed:1,total:1}};
  assert.equal(assessBehaviorEvidence('Harness',1,record(harness)).passed,true);
  assert.equal(assessBehaviorEvidence('Harness',1,record({...harness,body:{...harness.body,passed:0}})).passed,false);
});

test('native empty Harness and unsupported behavior request cannot pass without dispatch', async()=>{
  await seedDefaultModelProfile();
  const agent=await runGeneration('agent',{id:'fixture-agent',name:'Fixture agent',role:'r',objective:'o',system:'s',memory:{enabled:false,strategy:'none'}});
  assert.equal(agent.ok,true,JSON.stringify(agent));
  const h=await runGeneration('harness',{id:'quality-empty-harness',name:'Empty native harness',targets:['fixture-agent'],fixtures:[]});
  assert.equal(h.ok,true,JSON.stringify(h));
  const result=await runQualityChecks('Harness','quality-empty-harness','1.0.0',{agentSpecId:'fixture-agent'});
  assert.ok('verdict' in result);
  if('verdict' in result){
    assert.equal(result.verdict,'fail'); assert.equal(result.behaviorRunId,undefined);
    assert.equal(result.checks.find(c=>c.dimension==='behavior')?.passed,false);
  }
  const api=await runGeneration('api-platform',{id:'quality-non-evaluation',name:'API contract',endpoints:[{id:'one',method:'GET',path:'/one',summary:'fixture'}]});
  assert.equal(api.ok,true,JSON.stringify(api));
  const unsupported=await runQualityChecks('ApiPlatform','quality-non-evaluation','1.0.0',{agentSpecId:'fixture-agent'});
  assert.ok('verdict' in unsupported);
  if('verdict' in unsupported){
    assert.equal(unsupported.verdict,'fail'); assert.equal(unsupported.behaviorRunId,undefined);
  }
});
