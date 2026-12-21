# Model Gateway P1 — OpenAI-compatible, disabled by default

The legacy Ollama adapter remains selectable through a distinct profile. There is
**no automatic fallback** to a different provider or paid model in this phase.
The original default profile continues to resolve to Ollama. On failure the
gateway reports the reason, rather than silently switching providers.

## Cloud provider presets

| Provider | Fixed endpoint (HTTPS) | Environment prefix | Tool calling |
| --- | --- | --- | --- |
| OpenRouter | https://openrouter.ai/api/v1 | OPENROUTER | Only explicitly verified models, with zero-price routing |
| Groq | https://api.groq.com/openai/v1 | GROQ | Only explicitly verified models |
| NVIDIA | https://integrate.api.nvidia.com/v1 | NVIDIA | Only explicitly verified models |
| OpenAI | https://api.openai.com/v1 | OPENAI | Chat Completions-compatible verified models only |
| Mistral | https://api.mistral.ai/v1 | MISTRAL | Only explicitly verified models |
| Gemini | https://generativelanguage.googleapis.com/v1beta/openai | GEMINI | Text-only until provider-native continuation metadata is supported |
| Ollama | Deployment's OLLAMA_BASE_URL | OLLAMA | Existing local adapter |

Configure only the desired provider with server environment variables
`UIEP_<PREFIX>_API_KEY` and `UIEP_<PREFIX>_FREE_POLICY`.
The optional `UIEP_<PREFIX>_BASE_URL` must exactly equal the fixed endpoint.
No key or endpoint value can be supplied within a ModelProfile. If the optional
profile fields are used, they must reference the exact `UIEP_<PREFIX>_BASE_URL`
and `env:UIEP_<PREFIX>_API_KEY`. No arbitrary environment names, custom endpoints,
HTTP redirects, private addresses or generic endpoint URLs are permitted. For
legacy Ollama the sole allowed server variable is `OLLAMA_BASE_URL`; its private
Docker/localhost endpoint remains an explicit infrastructure trust exception.

## Free policy

Only an operator can attest that a provider account or dedicated credential has
billing disabled or a provider-enforced zero-spend limit. **The adapter cannot
independently establish this account fact and the attestation is not a guarantee
against charges from a provider whose billing is enabled.** Never populate the
policy until that condition, model pricing and current quota are independently
verified. Plus plans do not establish free API entitlement.

Example **fixture only**, not a verified live model or entitlement (replace
the expiry dynamically only after verification):

```json
{
  "billingDisabled": true,
  "verifiedUntil": "2026-12-22T00:00:00Z",
  "dailyRequests": 10,
  "maxOutputTokens": 256,
  "maxInputChars": 16000,
  "models": [{ "id": "test-model", "tools": false }]
}
```

A profile must declare `costTier: "free"` and select precisely an attested
model. Model identifiers with a free suffix **are insufficient** on their own.
For OpenRouter, the adapter also requires a free route and sends zero
prompt/completion/request/image price caps, `require_parameters` and no provider
fallback. No paid plugins or alternate paid models are supplied.

The gateway reserves a persistent UTC-day request slot before dispatch using
exclusive file creation in DATA_DIR/gateway-quota. Concurrent requests compete
for the same provider quota. Lost responses and timeouts consume a slot because
the provider may already have counted the attempt. Input characters and output
tokens are bounded. This is a conservative per-provider cap, not a substitute
for the provider account's actual RPM/TPM or daily credit ceilings. Keep the
ledger on a private persistent volume; configure lower than real quota. A
future operating task should expire old day directories and add tenant/organization
budgets and verified price snapshots.

## Health, credentials and errors

A cloud health check reports configuration-only status honestly and does not
send background inference. A deliberate bounded completion test is needed to
prove live connectivity and requires the runtime Bearer token if invoked via
the profile test HTTP route. The runtime itself is also authenticated.
Provider error bodies and auth headers are not returned; HTTP status, timeout,
validation and quota reasons are structured. No redirect is followed.

Do not enable on a public installation until all other actions accessing the
model gateway are authenticated and tenant-level isolation, gateway egress
firewall policy and model-specific capabilities have been independently audited.

## Testing

Fixture tests replace fetch entirely and reject unplanned network. They cover
free policy/endpoint refusal, credential references, correlation, OpenRouter
zero-price parameters, concurrent durable quota, true abort and sanitized
provider errors. HTTP legacy tests use local mock servers only.

## P9 — account preflight and acceptance, 21 December 2026

The following are documentary candidates, **not enabled and not live-tested**.
No subscription, existing key, model name or provider's marketing page proves
this operator's account entitlement. There is deliberately no auto-fallback.
An expired or missing verified policy, unknown ID, paid profile or exhausted
request ledger stops before network dispatch. The daily ledger is shared per
provider, not per user; current auth/tenant isolation is not sufficient for a
public multi-tenant offering, and provider RPM/TPM quotas are external. Keep
this disabled in a publicly reachable installation until runtime/spec mutation
routes, tenant ownership and egress have been separately secured.

| Provider | Documented candidate | Required account evidence before activation | Capability gate |
| --- | --- | --- | --- |
| OpenRouter | Exact catalog `:free` chat model or `openrouter/free` | Dedicated key restricted to zero spend; no auto top-up or enabled BYOK credential that could be billed elsewhere; current pricing and rate limit per model/route | Router is text-only; exact free model requires successful client function call AND correlated continuation before `tools:true` |
| Groq | `openai/gpt-oss-20b`, `openai/gpt-oss-120b` | Organization confirmed on Free plan without Developer billing; exact organization/project RPD/RPM/TPM/TPD | Fixed model, sequential local tools; low reasoning effort and `parallel_tool_calls:false` with tools; no built-in browser/code/MCP |
| NVIDIA | One selected text/chat NIM listed for current Developer access | Account eligible for hosted development/prototyping, no paid contract or balance auto-charge; actual model access, limits and allowed use confirmed | Text first; tool support model-specific, not inherited from NIM branding |
| Gemini | `gemini-2.5-flash-lite` as a documentary candidate, verify still offered; alternative exact ID from current Free table | Dedicated AI Studio project explicitly Free, no Cloud Billing account/pay-as-you-go/prepaid purchase, exact model input/output free and quota available; verify regional/account eligibility | Text-only, no native tools, grounding, image or audio; native continuation metadata not yet retained |
| OpenAI | None assumed free | API billing is independent of ChatGPT Plus; leave disabled unless an independently enforced zero-spend API entitlement exists | No reuse of ChatGPT session/OAuth tokens as API credentials |
| Ollama | Verified entirely local model | Server is private/trusted, no remote/cloud model forwarding, no third-party token; confirm local model installed | Existing explicit profile only; not an automatic fallback |

Provider documentation consulted (primary sources, current at audit):

- OpenRouter [free catalog and limits](https://openrouter.ai/collections/free-models), [routing limits](https://openrouter.ai/docs/guides/routing/provider-selection), [BYOK billing](https://openrouter.ai/docs/guides/overview/auth/byok). Published free-variant limits are 20 RPM and 50 total RPD without prior purchase; higher allowance is not a request to buy credits. Failures count. `max_price` constrains the enumerated model fees, not any separate account/BYOK spending or unrelated tools. No paid fallback array/plugins supplied.
- Groq [rate limits](https://console.groq.com/docs/rate-limits), [billing](https://console.groq.com/docs/billing-faqs), [tool use](https://console.groq.com/docs/tool-use/overview), [reasoning](https://console.groq.com/docs/reasoning). Published Free GPT-OSS 120B/20B values at audit: 10 RPM, 100 RPD, 8K TPM, 200K TPD. Limits can differ by organization. No `reasoning_format` for GPT-OSS.
- NVIDIA [NIM FAQ](https://docs.api.nvidia.com/nim/docs/product), [development access](https://docs.api.nvidia.com/nim/docs/run-anywhere), [catalog](https://build.nvidia.com/explore/discover). Free hosted access is for eligible Developer prototyping, not evidence of unlimited production access or SLA.
- Gemini [billing](https://ai.google.dev/gemini-api/docs/billing), [pricing](https://ai.google.dev/gemini-api/docs/pricing), [OpenAI compatibility](https://ai.google.dev/gemini-api/docs/openai), [rate limits](https://aistudio.google.com/rate-limit). The project can be ineligible for Free despite key existence. Some free services' content may be used for product improvement; verify applicable terms/region and never send private documents or user data for acceptance. Google AI Plus does not prove a separate API project's Free entitlement.
- OpenAI [ChatGPT Plus scope](https://help.openai.com/en/articles/6950777-what-is-chatgpt-plus) explicitly separates API charges.

### Exact acceptance procedure (not executed here)

1. **Offline, no credential:** run `node --test dist/tests/provider-preflight.test.js dist/tests/openai-compatible.test.js` from built backend with isolated DATA_DIR. Mocks reject any real fetch; tests establish wire format and guards, not model availability or actual billing.
2. **Operator account review only:** in the provider's authenticated dashboard, verify current tier/attached billing/no automatic funding/no BYOK, exact model pricing, remaining credits/quota, and permitted data processing. Do not copy secrets into reports, commands, profiles, issue bodies or screenshots. Record dated nonsecret evidence. If any fact is missing, **do not enable** or send a completion. Public model catalog metadata is not account authorization.
3. **Isolated private acceptance only with operator approval:** put a dedicated credential in the private server-side secret store; never share existing cross-project keys. Set `UIEP_<PREFIX>_API_KEY` and exact `UIEP_<PREFIX>_FREE_POLICY` with `billingDisabled:true`, UTC expiry no later than 31 days (recommend 24 hours for initial acceptance), `dailyRequests` <= verified remaining quota with margin (e.g. 3 for smoke), `maxOutputTokens` <= 256, `maxInputChars` <= 4000, and a single exact verified model with `tools:false`. Never alter account billing to pass a test. Keep the ledger on a private persistent volume. Register a separate, versioned ModelProfile with `costTier:free`, `capabilities:[chat]`, matching provider/model. Avoid automatic routing or provider-native tools other than the documented text-only OpenRouter route.
4. **Config check:** inspect `/api/profiles/<profile-id>/health` on that private isolated instance. An accepted cloud configuration deliberately returns `ok:false` plus a configuration-valid note because connectivity remains untested. Do not mistake it for ready/inference. Missing/expired policy or credential errors mean stop. `/api/profiles/resolve` resolves registry metadata only, not current provider entitlement.
5. **Explicit smoke only after steps 2–4:** `POST /api/profiles/<profile-id>/test` on the isolated private instance with an authenticated `Authorization: Bearer <UIEP_RUNTIME_TOKEN>` header passed securely by an authorized client, body `{"prompt":"Reply with OK only"}`. Cloud route requires the runtime token (the present console cookie-only test is not a substitute; leave disabled rather than expose the token). No private input, no tools. The adapter sends one bounded request, no retries or arbitrary fallback. Capture status, latency, returned text, provider/account usage prior and after, and confirm zero charged amount. If rate-limited (429), blocked (403) or quota missing (402), stop; never buy credits or rotate keys to evade limits. A low token cap can truncate reasoning models: it is not evidence that the credential is invalid; if truly zero-spend, a separate explicitly authorized capped test may be needed, not an automatic retry.
6. **Optional function capability after separate confirmation:** ONLY exact model/account where client tools are documented; use a local immutable inert fixture (e.g. function `clock` returning constant), with no access to real files/browser/HTTP. Verify first response has declared name, single unique call ID, JSON object arguments; second request includes the exact assistant call and matching tool-result ID and receives valid final text. Verify token usage and zero charge after both, and that negative fixtures (unsolicited tool, unknown name, malformed argument) are rejected. Only then change that exact model's tested policy to tools=true. Dynamic `openrouter/free` and current Gemini adapter remain text-only even if a policy asserts otherwise.
7. **Postcondition:** disable policy/credential if evidence disappears, quotas change, costs appear, provider status is ambiguous or tests fail. Do not make external tools or shared runtime generally accessible until ownership, quotas, RPM/TPM enforcement, privacy defaults and private egress are reviewed. Mocks never prove this postcondition.

Open design issues: cloud settings are operator attestations, not a remote proof
of account state. The public legacy registry mutation route and shared provider
daily ledger need tenant-bound authorization and resource budgets; UIEP does
not yet attest all account quotas or check confirmed billed amount per response.
Never expose a profile as free/available solely from these mock tests.
