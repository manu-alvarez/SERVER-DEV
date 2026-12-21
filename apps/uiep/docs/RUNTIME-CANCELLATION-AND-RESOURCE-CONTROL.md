# P6 — cooperative cancellation and resource control

The runtime propagates an AbortSignal across agent execution, gateway requests
(Ollama and configured cloud-compatible adapters), outgoing pinned HTTP
connections and MCP client's HTTP tool calls. The effective signal combines the
external cancellation with local execution/provider/connector deadlines.
No second request is allowed as an automatic response to cancellation.

## Agent execution

Both synchronous and asynchronous turns acquire the global runtime execution
slot, then the exclusive per-session lock. Slots release when the terminal
operation settles; unexpected exceptions leave the session lock fail-closed.
Runtime checks cancellation before and after a provider response and before
each tool dispatch. Even a provider fixture that ignores abort and returns late
cannot cause subsequent tool execution. A cancelled turn reports cancelled;
the runtime's own elapsed deadline reports timeout. Cancelled is distinct from
successful completion and provider failure.

A currently active asynchronous turn can be cancelled by the authenticated
POST /api/runtime/runs/{executionId}/cancel route. Bound P5 sessions still
require their dedicated operator credential. Console-authenticated unbound
sessions may use POST /api/console/runs/{executionId}/cancel, surfaced as the
Playground's Cancelar turno button. HTTP 202 acknowledges the request only;
the UI continues polling until actual terminal status. An unknown, finished,
or non-local active run returns a refusal rather than pretending it stopped.
New async turn IDs are returned after preparation; the pre-response
preparation stage is not addressable by this endpoint.

## Workflows

Each execution maintains an active controller and a cancellation marker on
persistent DATA_DIR independent of branch writes. The active worker observes
requests directly or via cross-process polling. Global deadline and each
node deadline are combined with the workflow cancellation signal and passed
to the agent. The previous Promise.race timeout is removed: execution
cooperatively cancels and waits for settlement, instead of abandoning a still
running agent and retrying a fresh session. The durable per-attempt P4 safety
receipts fence retry and manual resume whenever interruption is uncertain.
Parallel nodes receive the same workflow signal; queued branches do not start
once cancellation is observed.

## Effects and limitations

Abort of an HTTP/MCP transport does not prove that the remote service stopped
or rolled back an already-dispatched operation. The P4 ledger records uncertainty
and blocks replay; if an external effect completed before cancellation, its
durable completion is retained. The session remains blocked for reconciliation
when a cancelled or failed turn has attempted or uncertain effects.

Preparation-time knowledge/memory retrieval and local embedding/file work do
not yet accept propagated cancellation signals. They are allowed to settle
within their existing limits; subsequent new work is not dispatched. Memory
adapters may complete already-started local writes; the ledger observes their
actual completion or uncertainty. This is not a claim of immediate OS/process
kill, MCP server-side cancellation notification, a remote rollback, or
cancellation of a remote provider's private computation/billing after the
client disconnects.

No provider credentials or real endpoints are enabled by this change.
