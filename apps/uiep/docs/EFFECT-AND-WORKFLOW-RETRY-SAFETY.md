# Durable effect ledger and retry barriers (P4)

Runtime operations through asynchronous tool adapters (HTTP, MCP and memory
write) are conservatively considered potentially effectful. The execution
registers a durable reservation before invoking any such adapter. Synchronous
adapters clock and runtime-info do not need this ledger. Memory disabled is
rejected before dispatch. Direct effectful calls without an actual runtime
execution/session/call identity are denied.

## Identity and outcomes

A reservation is scoped to one execution + tool ID + canonical JSON arguments.
The scope hash binds session ID, agent ID, input, memory policy and exact ToolSpec.
Individual model tool call IDs are independently bound to the operation, so
reusing a call ID with modified arguments or tool configuration is a conflict.
Equivalent object key order is canonicalized; distinct executions are **not**
silently deduplicated.

Exclusive file creation and fsync on the private persistent DATA_DIR record the
reservation before dispatch. Results are immutable. If the exact operation
already completed durably, its result is replayed without another adapter call.
If a reservation exists without a completed outcome (including crash, network
error, HTTP error, response limit or failure to persist the result), the outcome
is uncertain and cannot be repeated. The ledger has no automatic TTL for
reservations. This mechanism does not claim externally guaranteed exactly-once
delivery; it deliberately chooses safety over availability where effects are
uncertain.

The previous global HTTP result cache is no longer used for dispatch or replay.
An unresolved uncertain operation recorded by that legacy ledger is also
blocked. Histories and old registry interfaces remain compatible.

When one call has an uncertain effect/conflict, the runtime blocks subsequent
calls in that batch, returns a failed/reconciliation-required run and refuses
a later turn in the same session until an operator reconciles the operation.
Independent new sessions or changes of business intent need a future tenant/
business-operation idempotency key and explicit authorization; do not use them
as a workaround for unresolved operations. No credentials enter the ledger
by design, but tool results/proposed inputs can contain user data: protect DATA_DIR.

## Workflow retries and resume

Every workflow agent attempt has an independent immutable receipt reserved
before starting the agent. A failed attempt can retry only when its terminal
record exists, that termination is not an approval/timeout/unknown failure,
and its effect ledger positively reports no reservations. Approval-required
and uncertain outcomes stop retrying immediately. The workflow retains agent
session/run IDs for review. Timeouts currently fence retry/resume rather than
canceling a model already in flight; this limitation is explicit. Already-started
parallel branches may finish; do not assume a stopped branch cancels its peers.

Resume is denied when incomplete steps have missing, blocked or in-flight
receipts, or the actual workflow specification has changed/is unverified.
Completed parallel branches are never executed again when retrying their
parent. Cross-process workflow locks prevent concurrent resume; a crashed
execution retains its lock until operator reconciliation.

## Approval resume remains fail-closed

An exact explicit approval remains recorded but is not executed. Earlier
approval snapshots bind the agent/model/calls but not the exact ToolSpec
semantics and scoped caller identity. Therefore even apparently read-only
historical batches must not be resumed on that evidence alone. Enabling
pure-read-only resume requires a new snapshot contract covering all tool
definitions and authorization and a separately verified execution path.
External effects require business-operation identifiers and operator-bound
reconciliation/authorization before resume.

## Operational guidance

- Never remove reservations or locks automatically to make a run look healthy.
- Reconcile uncertain effects against the authoritative destination (outside
  this offline test phase). A failed status is not proof of no side effect.
- A separate, authenticated operation reconciliation tool and tenant-scoped
  permissions must be implemented before public effectful workloads.
- Keep the receipt and ledger directories on persistent protected storage.
- Test restart safety, duplicate reservations, mutated arguments, blocked
  batch follow-up and approval/timeout workflow retry barriers before deployment.
