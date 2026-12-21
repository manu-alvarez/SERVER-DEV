# Cloudflare Workers AI relay (P12, not enabled)

Standalone reference Worker and application adapter. Nothing here creates a
Cloudflare resource, activates a model profile, or enables an outbound route.
`wrangler.example.toml` is a template with preview and workers.dev exposure
disabled and no account identifier, hostname, access token or attestation.

The relay accepts a bounded text-only request for its configured model and
authenticates with a dedicated bearer supplied by the operator. A Durable
Object reserves the daily request count before invoking the model. This cap
applies only to this relay; it is not an account-wide cap, a billing guarantee,
or proof of a free allowance. No streaming, tool calls, remote fallback or
retries. Do not send sensitive data in a canary.

The backend adapter and the optional local egress gate both require a
fresh Free-plan attestation, a dedicated host and explicit operator
configuration. The adapter does not treat configuration as healthy
connectivity. No live inference, quota, billing, account or deployment was
verified by these synthetic tests. Leave the feature disabled until verified
against the operator's account and approved independently.

Run the fixture without network or credentials:

```sh
node --test src/worker.test.mjs
```

This tests the Worker against mock AI and quota bindings; it does not
exercise Cloudflare's service.
