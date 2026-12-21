# Local Codex Task: operator-only synthetic acceptance (P11)

**Not an OpenAI API provider and not a Chat Completions-compatible adapter.**
Codex CLI is an independent agent/harness; it does not expose UIEP's model
conversation continuation/tool-call accounting contract. This slice is an
explicit standalone local operator command, no HTTP route, no automatic
fallback, no general agent delegation and no live account authentication
changes. It is disabled without a short-lived operator attestation.

## Compatibility and evidence boundary

The prototype targets the official Codex CLI bundled with ChatGPT on macOS.
Local flag syntax and synthetic subprocess behavior were checked; live model
inference and included-only billing were not verified. Sign-in is not a
spending attestation and no auth data belongs in this project.

The official [Codex platform integration guide](https://developers.openai.com/blog/codex-as-a-platform)
identifies `codex exec` as a supported programmatic task runner; SDK/app-server
are options for more complex agent control. [Codex plan guidance](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan)
and [shared usage limits](https://help.openai.com/en/articles/20001625-understanding-chatgpt-and-codex-shared-usage-limits)
explain included allowance and optional additional credits. Existing ChatGPT
Plus access is not a free OpenAI API key; CLI work counts against included quota,
can share allowance with ChatGPT, and could consume purchased credits if enabled.
Do not treat unlimited/extra credit access as a provider guarantee.

## Opt-in gate and exact test procedure

1. Review the ChatGPT account's Settings → Usage or Codex app's Usage & Billing
   directly. Confirm current included allowance is sufficient and additional
   credits cannot be consumed (zero purchased credit balance and no automatic
   purchase/recharge or spending configuration). Evidence cannot be inferred
   from login status, plan name or marketing. If any fact is missing, leave the
   runner disabled; the CLI lacks a verified per-request "included-only" flag.
2. Obtain explicit owner permission for this one synthetic pass and confirm no
   simultaneous work will unexpectedly consume the remaining shared allowance.
   Set **only in the private operator invocation environment**, not UIEP's public
   server or repository, a short-lived attestation (24 hours at most). Example
   **illustrative only**, generate a fresh verified timestamp after the evidence:

   ```json
   {"allowSyntheticCheck":true,"includedAllowanceVerified":true,"additionalCreditsDisabled":true,"verifiedUntil":"2026-12-22T00:00:00Z"}
   ```

3. From an independently reviewed build, execute locally by explicit operator
   action: `node dist/bin/codex-task-check.js --synthetic-check`. This invokes
   one fixed synthetic prompt, not user data. No arbitrary command, model,
   path, session resumption, MCP, attachments, URL, or user prompt is accepted.
   The wrapper does not load or transmit authentication secrets itself. It
   invokes Codex's own authentication flow using forced ChatGPT login, strips
   API keys/provider/proxy settings from inherited environment, uses an empty
   temporary cwd, no daemon, ephemeral session, read-only sandbox, user config
   ignored, no subagents, disables known tool/connector/plugin/browser features,
   and refuses approval prompts. Does not bypass sandbox or trust warnings.
4. A bounded subprocess parses only expected JSONL events; command/tool/file/
   unknown events fail closed and terminate the process group. Output must be a
   completed single turn matching `{ "ok": true }`, no other fields. Only
   nonsecret status and reported input/output counts are returned. Unexpected
   output, timeout/cancel, malformed response or tool activity fails; no retry.
   Process timeout is 30 s. Temporary schema/workdir is deleted. This defense
   does not establish that Codex never had an undeclared server-side capability;
   a tool event may arrive after an attempted action, and a timed out task can
   still have consumed included usage. This is why the slice accepts synthetic
   input only and must not be exposed as arbitrary prompt execution.
5. Recheck account balance/usage after the one pass. Stop if credit spend,
   unknown billing or tool behavior is observed. A successful response proves
   only the synthetic local task; it does not prove a general provider,
   autonomous UIEP code execution, token billing limit, tool parity, or a zero
   charge for future tasks. No periodic/background use until provider and
   account controls are separately validated.

## Test evidence

`node --test dist/tests/local-codex-task.test.js`: offline test-only subprocess
fixtures verify opt-in/expiry, argument construction, structured JSONL output,
forbidden activity, malformed output, output caps, real process start, error,
timeout and external cancel. They do not invoke Codex or a provider API. A
further local shell `codex ... --help` accepted the flags without a model call.

## Gemini CLI and Central IA alternatives

Do not install or activate Gemini CLI assuming Google AI Plus covers it: the
[official quota page](https://geminicli.com/docs/resources/quota-and-pricing/)
explicitly excludes Google AI Plus, [consumer service deprecation](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals)
removes Google login from legacy consumer access, and [the CLI site](https://geminicli.com/)
points to Antigravity migration. Use a dedicated separately verified zero-billing
Gemini API project for UIEP instead. Existing AI Studio projects assigned to
other apps are not dedicated UIEP projects; do not copy credentials or enable
billing to pass acceptance. The other Central IA environments are separate
users/projects: an existing relay/connection is not authorization to share its
keys, account allowance, private data or sessions. A future relay would require
its own UIEP scoped authentication, verified free-only policy, egress, quotas,
privacy/tenant isolation and operator authorization; no live relay was used.
