# UIEP public AI adapter · contract (candidate, off)

Root endpoint: a new dedicated HTTPS Worker URL, assigned only after owner verifies Workers Free, account/quota isolation, creates the Turnstile widget, approves one synthetic test, and completes deployment gates. This file intentionally contains no URL to a deployed worker and no private credentials.

## Status request

`GET /v1/status`, exact origin `https://manuelalvarez.dev` or `https://manu-alvarez.github.io`, `credentials:'omit'`, `cache:'no-store'`. Response when configured:

```json
{"enabled":true,"model":"@cf/ibm-granite/granite-4.0-h-micro","limits":{"inputBytes":2500,"outputTokens":512}}
```

This means **configuration is enabled**, not quota/latency/availability verified. Disabled status means `enabled:false,model:null`. Do not dispatch inference automatically on load. The local offline tools remain usable.

## AI draft request

Show consent: *“Este texto se procesará en el servicio de IA de Cloudflare. No incluyas datos personales, claves ni secretos. La salida será un borrador no validado, no una ejecución.”* Use a dedicated managed Turnstile widget only when the visitor asks for the AI draft, configured for exact allowed hostnames and `action:'uiep-draft'`. Keep the ephemeral callback token in memory only, reset widget after each attempt (tokens single-use). Never persist token to LocalStorage or cookies. Do not send UIEP private sessions or provider tokens.

`POST /v1/draft`, CORS allowed exactly as above, request JSON strict:

```json
{"kind":"skill-pack","text":"Propón una habilidad breve para revisar textos técnicos.","turnstileToken":"TOKEN_EFÍMERO_DEL_WIDGET","consent":true}
```

`kind`: one of 17 public generator families declared in worker source. Text max 2500 UTF-8 bytes, total body 6144 bytes. No user model, temperature, tools, URLs, token budgets, history or arbitrary HTTP requests. Every invocation requires a new captcha proof. Success (actual response only):

```json
{"ok":true,"kind":"skill-pack","model":"@cf/ibm-granite/granite-4.0-h-micro","draft":"Texto o JSON sugerido","elapsedMs":123,"validated":false,"executed":false}
```

`elapsedMs` measured per call, not advertised benchmark. The frontend shows the returned draft using textContent (or React escaping). User may copy or explicitly apply it to the existing editable contract. Applying invalidates previous validation. If response JSON is not valid for chosen generator, the local Validator reports field-level problems; never auto-generate/register/execute/authorize. No fabricated model results when unavailable.

Errors structured: `{ok:false,error:string,localFallback:true}`. `400` malformed, `403` disallowed origin or invalid Turnstile including duplicate; `405` method/media; `413` body too large; `429` IP rate/daily budget/provider quota; `502` unsafe/nonconforming model output; `503` disabled/provider/limit storage failure. On non-200, show short status and local preset option; never automatically retry or switch provider. The endpoint enforces 200 model attempts/day globally via singleton DO (no refunds) and approximate 3/min per client key. Timeout response doesn't promise cancellation of a remote inference already dispatched (reserved budget remains spent). No prompt or output stored in Worker/DO.

## Deployment state and gates

`wrangler.toml.example`: no route/account IDs; `workers_dev=false`, `preview_urls=false`, `PUBLIC_AI_ENABLED=0`, `FREE_PLAN_ATTESTED=0`, no Turnstile secret. No deploy performed. To enable later, external account verification and authorization required: Workers Free only, no Paid or AI Gateway credits, dedicated account preferred. Renew `FREE_PLAN_VERIFIED_UNTIL` UTC attestation ≤7 days, direct from owner billing review; stale/invalid attestation fails closed. Attestation is a guardrail, not an API verification of billing state, and cannot protect if someone deliberately switches account to paid mid-period. Separate no-paid account protects against accidental usage. No personal API keys reused. `node --test worker.test.mjs` is CPU-only mock tests without Cloudflare bindings, captcha calls, network or inferencing. No real Worker/DO availability or model quality is claimed until one separately approved synthetic request and live quota check.

CSP change only after deployment: retain current local WASM security directives; add `connect-src` only for verified endpoint origin, and script/frame only exact official Turnstile origin as required by vendor. No wildcard, no host execution or access to private UIEP. Do not add a remote model URL until actual endpoint is known. See ADR for official sources and limits.
