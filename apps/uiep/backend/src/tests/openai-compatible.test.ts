import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import './helpers/test-env';
import { API_VERSION, ModelProfileV1Schema, type ModelProfileV1 } from '@uiep/agent-spec';
import { compatibleSettings } from '../services/openai-compatible.service';
import { providerChat, modelCapabilities, checkProfileHealth, profileTestCompletion, getProviderBase } from '../services/model-gateway.service';

const originalFetch = globalThis.fetch;
let sent: Array<{ url: string; init?: RequestInit }> = [];
let mode: 'ok' | '429' | 'timeout' = 'ok';
let abortObserved = false;
const profile = (provider: ModelProfileV1['spec']['provider'], model: string) => ModelProfileV1Schema.parse({
  apiVersion: API_VERSION, kind: 'ModelProfile', metadata: { id: 'fixture', name: 'fixture', version: '1.0.0' },
  spec: { provider, model, costTier: 'free', capabilities: ['chat'] },
});
const policy = (models: Array<{ id: string; tools: boolean }>, dailyRequests = 8) => ({
  billingDisabled: true,
  verifiedUntil: new Date(Date.now() + 86400000).toISOString(),
  dailyRequests, maxOutputTokens: 32, maxInputChars: 4000, models,
});
const textInput = { messages: [{ role: 'user' as const, content: 'hello' }] };
const tool = { type: 'function' as const, function: { name: 'clock', description: 'test', parameters: { type: 'object' } } };
const groq = profile('groq', 'fixture-model');
const openRouter = profile('openrouter', 'fixture:free');
const nvidia = profile('nvidia', 'fixture-model');
const gemini = profile('gemini', 'fixture-model');
before(() => {
  for (const prefix of ['GROQ', 'OPENROUTER', 'NVIDIA', 'GEMINI']) {
    delete process.env[`UIEP_${prefix}_BASE_URL`];
    process.env[`UIEP_${prefix}_API_KEY`] = 'fixture-not-a-secret';
    process.env[`UIEP_${prefix}_FREE_POLICY`] = JSON.stringify(policy([{ id: prefix === 'OPENROUTER' ? 'fixture:free' : 'fixture-model', tools: true }], prefix === 'NVIDIA' ? 1 : 8));
  }
  globalThis.fetch = async (input, init) => {
    sent.push({ url: String(input), init });
    if (mode === '429') return new Response('private fixture error', { status: 429 });
    if (mode === 'timeout') return new Promise<Response>((resolve, reject) => {
      const t = setTimeout(() => resolve(Response.json({})), 100);
      init?.signal?.addEventListener('abort', () => { abortObserved = true; clearTimeout(t); reject(new Error('aborted')); }, { once: true });
    });
    const body = JSON.parse(String(init?.body));
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'OK', ...(body.tools ? { tool_calls: [{ id: 'call-42', function: { name: 'clock', arguments: '{}' } }] } : {}) } }], usage: { prompt_tokens: 4, completion_tokens: 2 } });
  };
});
after(() => { globalThis.fetch = originalFetch; });

test('free is not trusted from a model suffix or profile: missing policy, wrong cost, unverified model and credentials reject before network', async () => {
  const prior = process.env.UIEP_GROQ_FREE_POLICY;
  delete process.env.UIEP_GROQ_FREE_POLICY;
  assert.deepEqual(await providerChat(groq, textInput), { ok: false, error: 'free_policy_missing_or_invalid' });
  process.env.UIEP_GROQ_FREE_POLICY = prior;
  assert.deepEqual(await providerChat({ ...groq, spec: { ...groq.spec, costTier: 'low' } }, textInput), { ok: false, error: 'free_only_profile_required' });
  assert.deepEqual(await providerChat(profile('openrouter', 'unknown:free'), textInput), { ok: false, error: 'model_not_in_verified_free_allowlist' });
  assert.deepEqual(await providerChat({ ...groq, spec: { ...groq.spec, endpointEnv: 'PRIVATE_TOKEN', secretsRef: 'env:SOME_SECRET' } }, textInput), { ok: false, error: 'provider_reference_not_allowed' });
  assert.equal(sent.length, 0);
});

test('operator endpoint override cannot target private/custom destination and legacy Ollama profiles cannot select arbitrary env vars', () => {
  for (const address of ['http://127.0.0.1', 'https://169.254.169.254/v1', 'https://api.groq.com.evil.example/v1', 'https://api.groq.com/openai/v1/extra']) {
    process.env.UIEP_GROQ_BASE_URL = address;
    assert.deepEqual(compatibleSettings(groq), { ok: false, error: 'provider_endpoint_not_allowed' });
  }
  delete process.env.UIEP_GROQ_BASE_URL;
  const local = profile('ollama', 'fixture');
  assert.throws(() => getProviderBase({ ...local, spec: { ...local.spec, endpointEnv: 'UNRELATED_VAR' } }), /endpoint_env_not_allowed/);
});

test('Groq chat translates calls and tool results, reports usage, uses fixed bearer key and clamps output', async () => {
  const response = await providerChat(groq, { ...textInput, tools: [tool], numPredict: 999 });
  assert.equal(response.ok, true);
  if (!response.ok) throw new Error('call failed');
  assert.equal(response.toolCalls[0].id, 'call-42');
  assert.deepEqual(response.tokens, { prompt: 4, completion: 2 });
  const result = await providerChat(groq, { messages: [...textInput.messages, { role: 'assistant', content: '', toolCalls: response.toolCalls }, { role: 'tool', content: '{}', toolName: 'clock', toolCallId: 'call-42' }] });
  assert.equal(result.ok, true);
  const request = sent.at(-1)!;
  assert.equal(request.url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(request.init?.redirect, 'error');
  assert.equal(new Headers(request.init?.headers).get('authorization'), 'Bearer fixture-not-a-secret');
  const wire = JSON.parse(String(request.init?.body));
  assert.equal(wire.max_completion_tokens, 32);
  assert.equal(wire.messages.at(-1).tool_call_id, 'call-42');
  assert.equal(wire.messages.at(-2).tool_calls[0].id, 'call-42');
  assert.equal(wire.messages.at(-2).tool_calls[0].function.arguments, '{}');
});

test('OpenRouter restricts routing to verified free model and zero max price with no paid fallback', async () => {
  const result = await profileTestCompletion(openRouter, 'test');
  assert.equal(result.ok, true);
  const request = JSON.parse(String(sent.at(-1)?.init?.body));
  assert.equal(request.model, 'fixture:free');
  assert.equal(request.provider.allow_fallbacks, false);
  assert.equal(request.provider.require_parameters, true);
  assert.equal(request.provider.max_price.prompt, 0);
  assert.equal(request.provider.max_price.completion, 0);
  assert.equal('models' in request, false);
  assert.equal('plugins' in request, false);
  assert.equal(request.max_tokens, 8);
});

test('persistent quota reserves before dispatch even when two attempts run concurrently', async () => {
  const results = await Promise.all([providerChat(nvidia, textInput), providerChat(nvidia, textInput)]);
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.equal(results.filter((r) => !r.ok && r.error === 'provider_daily_quota_exhausted').length, 1);
  assert.equal(sent.filter((r) => r.url.startsWith('https://integrate.api.nvidia.com')).length, 1);
  assert.deepEqual(await providerChat(nvidia, textInput), { ok: false, error: 'provider_daily_quota_exhausted' });
});

test('timeout aborts fetch, 429 redacts provider payload, and Gemini tools remain unverified', async () => {
  mode = 'timeout';
  assert.deepEqual(await providerChat(groq, { ...textInput, timeoutMs: 5 }), { ok: false, error: 'provider_timeout' });
  assert.equal(abortObserved, true);
  mode = '429';
  assert.deepEqual(await providerChat(groq, textInput), { ok: false, error: 'provider_status_429' });
  mode = 'ok';
  const networkCount = sent.length;
  assert.deepEqual(await providerChat(gemini, { ...textInput, tools: [tool] }), { ok: false, error: 'provider_tools_not_verified' });
  assert.deepEqual(await modelCapabilities(gemini), ['chat']);
  assert.equal((await checkProfileHealth(gemini)).ok, false);
  assert.equal(sent.length, networkCount);
});

test('externally cancelled provider does not dispatch before cancellation; in-flight abort observed and no retry', async () => {
  const cancelled = new AbortController();
  cancelled.abort();
  const baseline = sent.length;
  assert.deepEqual(await providerChat(groq, { ...textInput, signal: cancelled.signal }), { ok: false, error: 'provider_cancelled' });
  assert.equal(sent.length, baseline);
  mode = 'timeout';
  abortObserved = false;
  const controller = new AbortController();
  const result = providerChat(groq, { ...textInput, signal: controller.signal, timeoutMs: 1000 });
  for (let i = 0; i < 100 && sent.length === baseline; i++) await new Promise(resolve => setTimeout(resolve, 2));
  controller.abort();
  assert.deepEqual(await result, { ok: false, error: 'provider_cancelled' });
  assert.equal(abortObserved, true);
  assert.equal(sent.length, baseline + 1);
  mode = 'ok';
});
