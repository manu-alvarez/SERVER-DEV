# P5 — explicitly approved read-only execution (opt-in)

The default remains fail-closed. P5 adds actual execution of an approved
**local read-only tool batch**, not general agent continuation or mutation
approval. It never calls an LLM at approval time and does not run network,
MCP, memory-write or other async/effectful adapters.

## One-operator identity

This narrow, single-operator mode is off until the administrator configures
both server-only variables:

- UIEP_APPROVAL_OPERATOR_ID: an explicit operator identifier.
- UIEP_APPROVAL_OPERATOR_TOKEN: an independently generated high-entropy secret
  of at least 32 characters, different from UIEP_RUNTIME_TOKEN. Never expose
  this token in a profile, source code, logs, or web bundle.

The existing runtime Bearer remains required. To create a session bound to the
operator, add the dedicated header X-UIEP-Approval-Token to the authenticated
session creation request. The server verifies the token in constant time and
stores a credential fingerprint and ID, not the credential itself. An unbound
legacy session cannot be upgraded by presenting this header after the fact.
Subsequent runtime turns, approval inspection and decision for the bound
session require the same authenticated operator. Rotating the dedicated
credential invalidates the historical binding (operator reconciliation needed).

This is not tenant/multi-user authorization. The broader console/listing
surfaces are not a tenant isolation boundary; do not expose this mode in a
public or multi-tenant deployment.

## Exact receipt and decision

At the approval checkpoint, the server snapshots every complete ToolSpec and
ordered call ID/name/arguments, plus the operator, agent/model snapshot hashes
and iteration. It positively verifies every call is permitted by its AgentSpec,
matches the input schema, and uses the audited local clock or runtime-info
adapter. If any call is not pure read-only, any call is unauthorized, the
session has no bound operator, or there is evidence of prior potentially
effectful work in this execution, the checkpoint remains non-executable with
an explicit blocking reason.

The authenticated approval GET endpoint returns the digest and readiness,
while POST decision accepts only the digest and approve/deny. No alternative
arguments, tools or operator identifiers from the caller are accepted.
For read-only execution, the server verifies the latest AgentSpec and all
complete ToolSpecs exactly match the snapshot and that the original correlated
messages remain unchanged, acquires the session lock, then writes an immutable
one-time claim before executing the pure adapters. The result is recorded,
correlated placeholder results are replaced and a final commit receipt is
written. An uncommitted claim is uncertain and cannot be replayed.

Successful decision: HTTP 200 with state
readonly_batch_completed_no_agent_resume, executed:true and the actual tool
results. Replay is denied. A next independently requested turn can use the
persisted read-only results; no model call or original agent loop is replayed.
The historical run retains requires_approval with approvalExecution showing
the real committed read-only outcome, not a fictional completed model response.

Effectful, mixed, unbound, stale, legacy and mismatched approvals never execute
tools. They retain the fail-closed ledger semantics of P3/P4. An explicit denial
can close a pending unexecuted batch. An in-flight/uncertain read-only claim
cannot be repeated or closed implicitly.

No actual operator token or other service credential is installed by this
patch. Tests use synthetic fixture tokens and local built-ins/mocked models.
