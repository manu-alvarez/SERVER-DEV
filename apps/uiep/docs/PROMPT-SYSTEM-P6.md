# UIEP P6 · PromptSystem portable

## What exists

The original PromptSystem registered templates, typed variable declarations and composition step references. Before P6 it did not render the stored templates or evaluate them; its dry-run could also accept invalid declarations that later failed on persistence. The native Harness is a separate sandbox agent runtime and remains unchanged.

P6 adds a fifth portable ZIP output. It does not add a native execution flag or a new type to the UES catalog. The ZIP contains manifest.json, prompt.mjs and README.md. Node 20+ runs it without dependencies, network or credentials.

## Use

- Render a prompt: node prompt.mjs render --id saludo --vars '{"quien":"Ana"}'
- Compose: node prompt.mjs compose --id composicion-1 --vars-file variables.json
- Test: node prompt.mjs test

Direct values are typed string/number/boolean; optional missing variables become empty text and required missing values reject the request. Composition resolves external references and prev from the previous *rendered text*, not a model response; exact references preserve primitive types, literals are explicitly converted. Interpolation is single-pass, so inserted text is never recursively interpreted. Both per-render and aggregate output budgets are bounded.

Optional renderPolicy checks final text length and exact required/forbidden substrings. Optional fixtures can declare expected exact output, contains/excludes, or an expected error. A fixture without an oracle or with conflicting expectations is rejected. Test reports per-case check results without showing variable values or prompt text, returns exit 1 if any case fails or none exist, and exit 2 on invalid CLI/render requests.

These are literal contract checks, not semantic guardrails, model-behavior evaluation, security authorization, or guarantees of reasoning. No automatic LLM calls, agent actions, prompt-injection detector or cognitive evaluation are claimed. Users provide test cases, not synthetic assertions invented by the generator. Real model evaluations and agent runtime policies remain separate future integration work.

## Acceptance

- Backend test prompt-renderer-export.test.ts creates a real PromptSystem, downloads ZIP contents, verifies CRC and manifest, runs the CLI under a constrained environment with no model configuration, and checks typed defaults, composition, literal and error fixtures, nonrecursive substitution, length/forbidden literal rejection, failure exit code and empty fixture failure. Dry-run tests reject malformed prompt declarations and fixture oracles.
- The HTTP export-quality.test.ts console smoke now covers all five portable artifact outputs, including this PromptSystem.
- UI catalog distinguishes portable external render/test from internal execution; Generator exposes an example fixture preset.
