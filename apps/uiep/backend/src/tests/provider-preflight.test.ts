import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import './helpers/test-env';
import { API_VERSION, ModelProfileV1Schema, type ModelProfileV1 } from '@uiep/agent-spec';
import { providerChat, modelCapabilities, checkProfileHealth } from '../services/model-gateway.service';
import { compatibleSettings } from '../services/openai-compatible.service';

const original = globalThis.fetch;
const profile = (provider: ModelProfileV1['spec']['provider'], model: string) => ModelProfileV1Schema.parse({ apiVersion: API_VERSION, kind: 'ModelProfile', metadata: { id: 'fixture', name: 'fixture', version: '1.0.0' }, spec: { provider, model, costTier: 'free', capabilities: ['chat'] } });
const groq = profile('groq', 'openai/gpt-oss-120b');
const router = profile('openrouter', 'openrouter/free');
const textInput = { messages: [{ role: 'user' as const, content: 'hello' }] };
const tool = { type: 'function' as const, function: { name: 'clock', description: 'fixture', parameters: { type: 'object' } } };
const request = { ...textInput, tools: [tool] };
const call = (id = 'a', name = 'clock', args = '{}') => ({ id, function: { name, arguments: args } });
let calls: Array<unknown> = [];
let response: unknown = [];
let finishReason = 'tool_calls';
function setup(prefix: string, models: Array<{id:string;tools:boolean}>) {
  process.env['UIEP_'+prefix+'_API_KEY'] = 'fixture-not-a-secret';
  process.env['UIEP_'+prefix+'_FREE_POLICY'] = JSON.stringify({ billingDisabled: true, verifiedUntil: new Date(Date.now()+3600000).toISOString(), dailyRequests: 60, maxOutputTokens: 256, maxInputChars: 4000, models });
  delete process.env['UIEP_'+prefix+'_BASE_URL'];
}
before(() => {
  setup('GROQ', [{ id: 'openai/gpt-oss-120b',tools: true }]);
  setup('OPENROUTER', [{ id: 'openrouter/free',tools: true }]);
  globalThis.fetch = async (_, init) => {
    calls.push(JSON.parse(String(init?.body)));
    return Response.json({ choices: [{ finish_reason: finishReason, message: { content: 'OK', tool_calls: response } }] });
  };
});
after(() => { globalThis.fetch = original; });
test('dynamic free router remains text-only even when policy claims tools', async () => {
  assert.deepEqual(await modelCapabilities(router), ['chat']);
  assert.equal((await checkProfileHealth(router)).ok, false);
  assert.deepEqual(await providerChat(router, request), {ok:false,error:'provider_tools_not_verified'});
  assert.equal(calls.length, 0);
  finishReason = 'stop'; response = [];
  assert.equal((await providerChat(router,textInput)).ok,true);
  const wire = calls.at(-1) as Record<string,unknown>;
  assert.equal('tools' in wire,false);
});
test('Groq GPT-OSS uses sequential tool calling, constrained reasoning, no unaudited names', async () => {
  finishReason = 'tool_calls'; response = [call()];
  const result = await providerChat(groq,request);
  assert.equal(result.ok,true);
  const wire = calls.at(-1) as Record<string,unknown>;
  assert.equal(wire.parallel_tool_calls,false);
  assert.equal(wire.reasoning_effort,'low');
  response = [call('a','not_announced')];
  assert.deepEqual(await providerChat(groq,request),{ok:false,error:'provider_tool_call_invalid'});
  response = [call('a'),call('b')];
  assert.deepEqual(await providerChat(groq,request),{ok:false,error:'provider_parallel_tool_calls_not_supported'});
});
test('malformed, unsolicited, or contradictory calls never escape gateway', async () => {
  for (const value of [null, {}, [null], [call('a','clock','null')], [call('a','clock','[]')], [call('a','clock','1')], [call('a','clock','{')], []]) {
    response = value;
    assert.deepEqual(await providerChat(groq,request),{ok:false,error:'provider_tool_call_invalid'});
  }
  response = [call()];
  assert.deepEqual(await providerChat(groq,textInput),{ok:false,error:'provider_tool_call_invalid'});
  const before = calls.length;
  assert.deepEqual(await providerChat(groq,{...textInput,tools:[tool,tool]}),{ok:false,error:'provider_tools_invalid'});
  assert.equal(calls.length,before);
});
test('missing account attestation and unsupported free models fail closed, no fetch', async () => {
  const before = calls.length;
  const previous = process.env.UIEP_GROQ_FREE_POLICY;
  delete process.env.UIEP_GROQ_FREE_POLICY;
  assert.deepEqual(await providerChat(groq,request),{ok:false,error:'free_policy_missing_or_invalid'});
  process.env.UIEP_GROQ_FREE_POLICY=previous;
  assert.deepEqual(compatibleSettings(profile('groq','unverified')),{ok:false,error:'model_not_in_verified_free_allowlist'});
  assert.equal(calls.length,before);
});
