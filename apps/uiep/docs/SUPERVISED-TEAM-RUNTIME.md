# P7 — bounded explicit supervised team runtime

UIEP now has a **real, one-level supervised-team execution path**. A fixed
ordered list of handoffs is authored in an AgentSpec and separately approved by
the server operator. Each handoff invokes the selected child AgentSpec's own
verified ModelProfile once; the supervisor subsequently synthesizes the
reports in one model call. No model-selected or recursive delegation, A2A,
parallel dynamic team, delegated tools, delegated effectful actions, or
shared-memory access is implemented in this slice.

## Declare a team

Example orchestration block inside a supervisor AgentSpec:

```json
{
  "mode": "supervised-team",
  "maxIterations": 8,
  "team": {
    "handoffs": [
      {"agentSpecId":"research-a","task":"Evaluate evidence A","includeUserInput":true},
      {"agentSpecId":"research-b","task":"Check independent evidence","includeUserInput":false}
    ],
    "maxDelegations":2,
    "maxDepth":1,
    "maxChildTurns":1,
    "childOutputTokens":256,
    "supervisorOutputTokens":256,
    "maxTotalOutputTokens":1024,
    "maxTotalInputChars":24000,
    "maxReportChars":4000
  }
}
```

All members in this slice, including the supervisor, must declare no tools,
no memory (enabled false, strategy none), and no approval-required actions.
Children must be single-agent without a nested team. An old supervised-team
spec without a team plan is not silently treated as a single agent. The
supervised-team path reserves one actual supervisor turn, regardless of the
legacy maxIterations value. The separate WorkflowSpec engine is unchanged.
An explicitly delegated task is literal; raw user input is supplied to a child
only when includeUserInput is true. Children never receive the parent system
prompt, prior messages, other child reports or shared memory. Parent synthesis
uses current turn and child reports as untrusted data, not instructions; there
is no implicit use of historical conversation in team mode.

## Server trust policy (disabled by default)

Because the spec registry can be edited independently, registering a team or
changing an AgentSpec alone does not grant delegation. The caller must first
create a P5 operator-bound session with the separate dedicated operator
credential, and the server operator must authorize exact validated snapshot
hashes in the server-only UIEP_TEAM_POLICY_JSON environment variable:

```json
{
  "supervisor-agent": {
    "operatorId": "<configured-operator-id>",
    "supervisorAgentDigest": "<64 hex SHA-256>",
    "supervisorProfileDigest": "<64 hex SHA-256>",
    "children": [
      {"agentSpecId":"research-a","agentDigest":"<64 hex>","profileDigest":"<64 hex>"},
      {"agentSpecId":"research-b","agentDigest":"<64 hex>","profileDigest":"<64 hex>"}
    ],
    "maxDelegations": 2,
    "maxTotalOutputTokens": 1024,
    "maxTotalInputChars": 24000
  }
}
```

Compute each digest from the complete validated AgentSpec/ModelProfile JSON
using the exported teamSnapshotDigest in
backend/dist/services/supervised-team.service.js after the build. Parse the
documents first with AgentSpecV1Schema or ModelProfileV1Schema from the
versioned @uiep/agent-spec package; the digest canonicalizes object key order,
not array order. Do not copy credentials into these specifications or policy.
Hashes must be re-approved when a spec/profile changes. Provider configuration
must independently satisfy the existing free-only gateway policy (P1).
A name, free label, or team hash does not authorize billable model activity.
No model/provider fallback is enabled by this feature.

All handoffs, agent permissions, profiles, operator scope and lower-bound
context/output budget are preflighted before dispatching any model. The number
of children is at most four, depth exactly one, each child once, supervisor
once. Requested output token caps are reserved cumulatively; actual token
usage is recorded only when every provider reports valid usage. Aggregate
serialized input character caps and per-call runtime context limits are checked
before dispatch. A report above its cap or an aggregate synthesis exceeding
budget fails honestly rather than silently dropping data. The provider may
report less/more or omit token counts; there is no guarantee of exact cost or
token consumption. Every inference uses existing deadline, provider account
quota and free-only checks.

## Runtime records and cancellation

Every child receives a distinct persisted session and AgentRunRecord with
parentExecutionId; its session declares delegatedFrom and is not an independent
runtime dispatch entrypoint. The parent records each child's execution/session,
status and successful report, plus teamUsage counters (model dispatch attempts,
reserved output tokens/input characters, usage completeness). Records remain
linked by ID. The parent's global execution slot covers sequential child
calls; child creation does not reacquire that slot or create unbounded jobs.

The parent's P6 signal/deadline is inherited by every model invocation. Failure,
cancellation, out-of-budget report or hallucinated tool call stops the team
without dispatching remaining children or another supervisor call. There are
no effectful child adapters, implicit approval bypasses or automatic retries.
A cancelled transport does not establish that the remote provider stopped
computing/billing; existing free-only policies still apply.

This is single-operator opt-in (P5), not tenant isolation. Internal workflow
and console sessions without an operator binding cannot activate this path.
Use the authenticated runtime API and P5 operator header. No provider or team
policy has been activated by this patch. Tests exercise actual dispatch through
the gateway using deterministic mocked responses only.
