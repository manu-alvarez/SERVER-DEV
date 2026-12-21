# Connector execution policy P2

Importing or registering an IntegrationSpec does not grant network access. The
operator must independently approve every connector in the server-only
`UIEP_CONNECTOR_POLICY_JSON` environment variable. The policy is keyed by
IntegrationSpec metadata ID and binds an exact base URL, allowed routes/methods,
authentication and byte limits. The spec cannot declare its own trust exception.

Example (illustrative, not configured):
```json
{
  "internal-example": {
    "baseUrl": "http://127.0.0.1:8765",
    "trustedPrivateAddresses": ["127.0.0.1"],
    "routes": [
      { "path": "/api/health", "methods": ["GET"] },
      { "path": "/api/query", "methods": ["POST"] }
    ],
    "auth": {
      "type": "bearer",
      "secretEnv": "UIEP_CONNECTOR_SECRET_INTERNAL_EXAMPLE"
    },
    "maxRequestBytes": 65536,
    "maxResponseBytes": 100000
  }
}
```

The corresponding IntegrationSpec must use the same ID, exact base URL and
auth type/reference. An operator sets `UIEP_CONNECTOR_SECRET_INTERNAL_EXAMPLE`
separately as a server environment variable. No credentials in specifications or
policy documents. Auth type `none` requires explicit matching policy. Header
auth can use an explicitly permitted `x-*` header (excluding infrastructure
override prefixes), e.g. `x-api-key`. Dedicated credentials scoped to this
connector are required; do not copy deployment or administrative tokens
into connector accounts.

Default: no execution for unregistered connectors. Public endpoints require
HTTPS, certificate validation and public resolved addresses. Private connectors
are allowed only with an exact private literal address on the server policy;
link-local/metadata, unspecified, mapped, multicast, transition and reserved
addresses remain blocked. DNS answers are all validated; the accepted address is
pinned into the actual socket lookup, retaining TLS hostname verification.
No redirects or arbitrary query strings; route/method must be explicitly
allowed. Reconfigure old legitimate connectors by adding a reviewed policy,
not by bypassing it.

All destination, auth, header, method, and request body checks happen before
connection. Only accept, content-type and user-agent static headers are accepted;
secrets are injected from the dedicated namespace. Response streaming is bounded
before accumulation; compressed responses are rejected, redirect/error bodies
are not returned and the configured credential is redacted if a server reflects
it in plain text or JSON escaping. A genuine timeout aborts the request and its
body stream. A network error or response limit after transmission is uncertain,
not evidence that a remote side effect did not happen.

Remaining deployment gates: enforce egress firewall/proxy restrictions,
tenant-scoped credentials and authentication, ensure all connector policy entries
are explicitly reviewed, persist/reconcile idempotency before retrying uncertain
side effects and treat external response content as untrusted. Redaction protects
direct token reflection; no general protection against arbitrary encoded
disclosure by a malicious destination. Never authorize a destination without
review. The generic ingestion SSRF guard is separate and not changed here.

Tests: injected DNS results for private/mixed answers, malformed scope, embedded
credentials, headers and paths; real **local** HTTP mock for private pin,
redirect, reflected credential, response byte limit, timeout; existing integration
and MCP fixtures with synthetic explicitly configured policies.
