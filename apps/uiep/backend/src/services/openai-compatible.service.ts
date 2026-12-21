import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import type { ModelProfileV1 } from '@uiep/agent-spec';
import type { ProviderChatResult, RuntimeChatMessage, RuntimeChatTool } from './model-gateway.service';

/** Endpoints are controlled only by an operator on the server. Profiles never
 * select destinations or arbitrary environment variables. No custom private
 * destinations or redirects are supported by this adapter. */
const PRESETS = {
  openai: { base: 'https://api.openai.com/v1', prefix: 'OPENAI', tokenField: 'max_completion_tokens' },
  openrouter: { base: 'https://openrouter.ai/api/v1', prefix: 'OPENROUTER', tokenField: 'max_tokens' },
  groq: { base: 'https://api.groq.com/openai/v1', prefix: 'GROQ', tokenField: 'max_completion_tokens' },
  nvidia: { base: 'https://integrate.api.nvidia.com/v1', prefix: 'NVIDIA', tokenField: 'max_tokens' },
  mistral: { base: 'https://api.mistral.ai/v1', prefix: 'MISTRAL', tokenField: 'max_tokens' },
  gemini: { base: 'https://generativelanguage.googleapis.com/v1beta/openai', prefix: 'GEMINI', tokenField: 'max_tokens' },
} as const;
export type CompatibleProvider = keyof typeof PRESETS;
export const COMPATIBLE_PROVIDERS = Object.keys(PRESETS) as CompatibleProvider[];
export const isCompatibleProvider = (provider: string): provider is CompatibleProvider => Object.prototype.hasOwnProperty.call(PRESETS, provider);

type FreePolicy = {
  /** Operator attestation: the credential/account cannot incur charges, not the model name or profile declaration. */
  billingDisabled: true;
  verifiedUntil: string;
  dailyRequests: number;
  maxOutputTokens: number;
  maxInputChars: number;
  models: Array<{ id: string; tools: boolean }>;
};
type Settings = { base: string; key: string; policy: FreePolicy; tools: boolean; provider: CompatibleProvider; tokenField: string };
type SettingsResult = { ok: true; settings: Settings } | { ok: false; error: string };
export function compatibleEndpointRef(provider: CompatibleProvider): string { return 'UIEP_' + PRESETS[provider].prefix + '_BASE_URL'; }
export function compatibleSettings(profile: ModelProfileV1, now = Date.now()): SettingsResult {
  const provider = profile.spec.provider;
  if (!isCompatibleProvider(provider)) return { ok: false, error: 'unsupported_provider' };
  const preset = PRESETS[provider];
  const baseRef = compatibleEndpointRef(provider);
  const keyRef = 'UIEP_' + preset.prefix + '_API_KEY';
  if ((profile.spec.endpointEnv && profile.spec.endpointEnv !== baseRef) ||
      (profile.spec.secretsRef && profile.spec.secretsRef !== 'env:' + keyRef)) {
    return { ok: false, error: 'provider_reference_not_allowed' };
  }
  const base = (process.env[baseRef] || preset.base).replace(/\/+$/, '');
  // Exact preset, not merely host or a prefix; prevents userinfo, path override,
  // private/custom DNS destinations, alternative ports and downgrade to HTTP.
  if (base !== preset.base) return { ok: false, error: 'provider_endpoint_not_allowed' };
  const key = process.env[keyRef];
  if (!key || key.length < 8 || /[\r\n]/.test(key)) return { ok: false, error: 'provider_credential_missing' };
  if (profile.spec.costTier !== 'free') return { ok: false, error: 'free_only_profile_required' };
  let policy: FreePolicy;
  try {
    policy = JSON.parse(process.env['UIEP_' + preset.prefix + '_FREE_POLICY'] || '');
  } catch {
    return { ok: false, error: 'free_policy_missing_or_invalid' };
  }
  const end = Date.parse(policy?.verifiedUntil);
  if (!policy || policy.billingDisabled !== true || !Number.isFinite(end) || end <= now || end - now > 31 * 86400000 ||
      !Number.isInteger(policy.dailyRequests) || policy.dailyRequests < 1 || policy.dailyRequests > 1000 ||
      !Number.isInteger(policy.maxOutputTokens) || policy.maxOutputTokens < 1 || policy.maxOutputTokens > 8192 ||
      !Number.isInteger(policy.maxInputChars) || policy.maxInputChars < 1 || policy.maxInputChars > 200000 ||
      !Array.isArray(policy.models) || policy.models.length < 1 || policy.models.length > 100 ||
      policy.models.some((m) => !m || typeof m.id !== 'string' || typeof m.tools !== 'boolean') ||
      new Set(policy.models.map((m) => m.id)).size !== policy.models.length) {
    return { ok: false, error: 'free_policy_missing_or_invalid' };
  }
  const selected = policy.models.find((m) => m.id === profile.spec.model);
  if (!selected) return { ok: false, error: 'model_not_in_verified_free_allowlist' };
  // Gateway validates audited model list and sends a zero-price constraint;
  // never trusts a :free suffix alone and never permits arbitrary fallbacks.
  if (provider === 'openrouter' && !(selected.id === 'openrouter/free' || selected.id.endsWith(':free'))) {
    return { ok: false, error: 'openrouter_free_route_required' };
  }
  return { ok: true, settings: { base, key, policy, tools: selected.tools && provider !== 'gemini' && !(provider === 'openrouter' && selected.id === 'openrouter/free'), provider, tokenField: preset.tokenField } };
}

/** Persistent conservative quota: reserve before network I/O; no refund on
 * timeout/error because the provider may already have counted it. Exclusive
 * creation serializes competing workers and survives process restarts. */
async function reserveRequest(settings: Settings): Promise<boolean> {
  const date = new Date().toISOString().slice(0, 10);
  const dir = path.join(process.env.DATA_DIR || path.join(process.cwd(), 'data'), 'gateway-quota', settings.provider, date);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (let i = 0; i < settings.policy.dailyRequests; i++) {
    try {
      const file = await open(path.join(dir, String(i)), 'wx', 0o600);
      await file.close();
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  return false;
}

async function parseBounded(response: Response, maxBytes: number): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('provider_empty_response');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > maxBytes) { void reader.cancel().catch(() => undefined); throw new Error('provider_response_too_large'); }
      chunks.push(part.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally { reader.releaseLock(); }
}
type CompatibleResponse = { choices?: Array<{ finish_reason?: string; message?: { content?: unknown; refusal?: string; tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: unknown } }> } }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };

export async function compatibleChat(profile: ModelProfileV1, opts: { messages: RuntimeChatMessage[]; tools?: RuntimeChatTool[]; numPredict?: number; temperature?: number; timeoutMs?: number; signal?: AbortSignal }): Promise<ProviderChatResult> {
  if (opts.signal?.aborted) return { ok: false, error: 'provider_cancelled' };
  const cfg = compatibleSettings(profile);
  if (!cfg.ok) return cfg;
  const { settings } = cfg;
  if ((opts.tools?.length ?? 0) > 0 && !settings.tools) return { ok: false, error: 'provider_tools_not_verified' };
  const allowedTools = new Set((opts.tools ?? []).map(t => t.function.name));
  if (allowedTools.size !== (opts.tools?.length ?? 0) || [...allowedTools].some(n => typeof n !== 'string' || n.length === 0)) {
    return { ok: false, error: 'provider_tools_invalid' };
  }
  let messages: unknown[];
  try {
    messages = opts.messages.map((m) => m.role === 'tool'
      ? (() => { if (!m.toolCallId) throw new Error(); return { role: 'tool', content: m.content, tool_call_id: m.toolCallId }; })()
      : m.role === 'assistant' && m.toolCalls?.length
        ? { role: 'assistant', content: m.content || null, tool_calls: m.toolCalls.map((c) => { if (!c.id) throw new Error(); return { id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } }; }) }
        : { role: m.role, content: m.content });
  } catch { return { ok: false, error: 'tool_history_invalid' }; }
  const input = JSON.stringify({ messages, tools: opts.tools ?? [] });
  if (input.length > settings.policy.maxInputChars) return { ok: false, error: 'provider_input_limit' };
  const requestedTokens = opts.numPredict ?? 256;
  if (!Number.isInteger(requestedTokens) || requestedTokens < 1) return { ok: false, error: 'provider_output_limit' };
  const maxTokens = Math.min(requestedTokens, settings.policy.maxOutputTokens, profile.spec.maxOutputTokens ?? 8192);
  const body: Record<string, unknown> = {
    model: profile.spec.model, messages, stream: false, [settings.tokenField]: maxTokens,
  };
  if (opts.tools?.length) body.tools = opts.tools;
  // GPT-OSS on Groq supports local function calls, not parallel tool use.
  // Reducing reasoning effort avoids burning small acceptance-test output caps.
  if (settings.provider === 'groq' && ['openai/gpt-oss-20b', 'openai/gpt-oss-120b'].includes(profile.spec.model)) {
    body.reasoning_effort = 'low';
    if (opts.tools?.length) body.parallel_tool_calls = false;
  }
  if (settings.provider === 'openrouter') {
    body.provider = { max_price: { prompt: 0, completion: 0, request: 0, image: 0 }, require_parameters: true, allow_fallbacks: false };
  }
  if (opts.signal?.aborted) return { ok: false, error: 'provider_cancelled' };
  try {
    if (!(await reserveRequest(settings))) return { ok: false, error: 'provider_daily_quota_exhausted' };
  } catch { return { ok: false, error: 'provider_quota_store_unavailable' }; }
  // Real abort rather than racing a Promise. The abort also applies to reading the body.
  const timeout = Number.isFinite(opts.timeoutMs) ? Math.min(Math.max(1, opts.timeoutMs!), 120000) : 120000;
  const deadline = AbortSignal.timeout(timeout);
  const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
  if (signal.aborted) return { ok: false, error: 'provider_cancelled' };
  try {
    const res = await fetch(settings.base + '/chat/completions', {
      method: 'POST', redirect: 'error', signal,
      headers: { authorization: 'Bearer ' + settings.key, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (signal.aborted) { void res.body?.cancel().catch(() => undefined); return { ok: false, error: opts.signal?.aborted ? 'provider_cancelled' : 'provider_timeout' }; }
    if (!res.ok) { void res.body?.cancel().catch(() => undefined); return { ok: false, error: 'provider_status_' + res.status }; }
    const value = await parseBounded(res, 2 * 1024 * 1024) as CompatibleResponse;
    if (signal.aborted) return { ok: false, error: opts.signal?.aborted ? 'provider_cancelled' : 'provider_timeout' };
    const choice = value?.choices?.[0];
    const message = choice?.message;
    if (!message || message.refusal || choice?.finish_reason === 'length' || choice?.finish_reason === 'content_filter') {
      return { ok: false, error: 'provider_response_incomplete_or_refused' };
    }
    const ids = new Set<string>();
    const toolCalls = [];
    if (message.tool_calls !== undefined && !Array.isArray(message.tool_calls)) return { ok: false, error: 'provider_tool_call_invalid' };
    for (const call of message.tool_calls ?? []) {
      if (!settings.tools || !allowedTools.size || !call || typeof call.id !== 'string' || !call.id || ids.has(call.id) || typeof call.function?.name !== 'string' ||
          !allowedTools.has(call.function.name) || typeof call.function.arguments !== 'string') return { ok: false, error: 'provider_tool_call_invalid' };
      let args: unknown;
      try { args = JSON.parse(call.function.arguments); } catch { return { ok: false, error: 'provider_tool_call_invalid' }; }
      if (!args || typeof args !== 'object' || Array.isArray(args)) return { ok: false, error: 'provider_tool_call_invalid' };
      ids.add(call.id);
      toolCalls.push({ id: call.id, name: call.function.name, arguments: args });
    }
    if (toolCalls.length > 1 && settings.provider === 'groq' && ['openai/gpt-oss-20b', 'openai/gpt-oss-120b'].includes(profile.spec.model)) return { ok: false, error: 'provider_parallel_tool_calls_not_supported' };
    // Reject contradictory termination, preventing a tool action after an incomplete turn.
    if (choice?.finish_reason === 'tool_calls' && toolCalls.length === 0) return { ok: false, error: 'provider_tool_call_invalid' };
    const count = value?.usage;
    const tokens = Number.isSafeInteger(count?.prompt_tokens) && Number.isSafeInteger(count?.completion_tokens) &&
      count!.prompt_tokens! >= 0 && count!.completion_tokens! >= 0
      ? { prompt: count!.prompt_tokens!, completion: count!.completion_tokens! } : undefined;
    if (typeof message.content !== 'string' && !toolCalls.length) return { ok: false, error: 'provider_response_invalid' };
    return { ok: true, content: typeof message.content === 'string' ? message.content : '', toolCalls, tokens };
  } catch { return { ok: false, error: signal.aborted ? opts.signal?.aborted ? 'provider_cancelled' : 'provider_timeout' : 'provider_transport_or_response_invalid' }; }
}
