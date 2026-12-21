# Runtime approval checkpoint P3

UIEP P3 implements **durable approval recording and a fail-closed barrier**, not
execution resume of approved external effects. It deliberately does not pretend
that a recorded approval means the batch ran.

## Runtime behavior

When any tool call in a model batch requires approval, every call in that batch
is blocked. The run remains `requires_approval`. An immutable ledger request
records the session, execution, agent/profile snapshot hashes, iteration and the
ordered tool call IDs, names and arguments; the SHA-256 digest binds the whole
batch. The run exposes this digest and `executionSupported: false`.

An exclusive lock per session prevents concurrent synchronous turns,
asynchronous turns and approval decisions across workers sharing the same
persistent DATA_DIR. A corrupt/missing pending approval record or a stale
execution lock leaves that session blocked rather than granting approval.
Unexpected execution failure can leave a stale lock: reconcile externally before
unlocking. Never remove locks automatically at startup or on timeout; an external
effect could have reached its destination.

## Authenticated API

Existing runtime Bearer authentication is required. This is the existing
operator authentication, not a fully implemented per-tenant identity system.

- GET `/api/runtime/sessions/{sessionId}/approvals/{executionId}`: inspect the
  pending batch and current receipt state.
- POST `/api/runtime/sessions/{sessionId}/approvals/{executionId}/decision`
  with `{"digest":"<exact SHA-256 from the response>","decision":"approve"}`
  records approval at most once and responds with HTTP 409,
  `approval_resume_unavailable`, `recorded:true`, `executed:false`.
- POST the same endpoint with `decision:"deny"` closes the pending batch
  without executing anything and permits a later independent turn in that
  session. An earlier recorded approval can be explicitly denied because it
  has never run. No prior approval is carried into a new turn.

Changing arguments, using another session or stale run, replaying a decision,
tampering with a stored batch, or providing mismatched digest cannot trigger
a tool. Plain messages such as "yes, proceed" cannot unblock the session.
The original run remains historically marked `requires_approval`; inspect
the ledger for its actual decision state.

Legacy runs requiring approval have no trustworthy immutable batch record and
are not resumable; use a new session and reconcile any previous effects.

## Remaining gate for actual resume

Before enabling resume, restore the original model/tool versions and context,
bind approval to an authenticated tenant/operator, implement durable operation
IDs plus per-effect reservation/reconciliation across process restarts, and
ensure workflow retry/cancellation cannot repeat completed/uncertain effects.
Then atomically claim the exact approved batch, reauthorize permissions and
destination, execute only the approved calls and resume the original model
conversation from correlated tool results. The ledger currently does not grant
such execution.

The ledger itself uses only filesystem operations, does not call external tools,
and stores proposed arguments already available in authenticated runtime history.
Protect DATA_DIR and do not expose this API publicly.
