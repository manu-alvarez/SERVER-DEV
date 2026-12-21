import { executeSupervisedTeam, prepareSupervisedTeam, type TeamPlan } from './supervised-team.service';
import { sameApprovalOperator } from './approval-operator.service';
import { effectLedgerState, isEffectBlock } from './effect-ledger.service';
import { acquireSessionExecutionLock, persistApprovalRequest, sessionApprovalBlock } from './runtime-approval.service';
import { AgentSpecV1Schema, type AgentSpecV1, type ToolSpecV1, type ModelProfileV1 } from '@uiep/agent-spec';
import {
  describeProfile,
  modelCapabilities,
  providerChat,
  resolveModelRef,
  type RuntimeChatMessage,
  type RuntimeChatTool,
} from './model-gateway.service';
import { getToolSpec, validateToolArguments, executeTool, type ToolContext } from './tool-registry.service';
import { getLatestSpec, saveSpec } from './spec-registry.service';
import { retrieveForAgent, type RetrievalHit } from './retrieval.service';
import { retrieveMemories, type MemoryHit } from './memory-store.service';
import { audit, recordMetric } from './observability.service';
import { tryAcquireAgentSlot, releaseAgentSlot } from './reliability.service';
import {
  listSessionRuns,
  loadRun,
  loadSession,
  newExecutionId,
  newSessionId,
  saveRun,
  saveSession,
  type AgentRunRecord,
  type ApprovalOperatorIdentity,
  type AgentSessionRecord,
  type RunStatus,
  type SessionMessage,
} from './agent-runtime-store.service';

/**
 * agent-runtime — Fase 3 (P0), Fase 4 (ejecución asíncrona para la UI).
 *
 * Runtime de ejecución de AgentSpecs: agnóstico de proveedor y de framework.
 * Bucle secuencial de agentes individuales: contexto (spec) + mensajes + tools
 * declaradas/autorizadas → proveedor (vía model-gateway) → respuesta o
 * llamada de herramienta → resultado persistido en el volumen existente.
 *
 * Límites aplicados (env, con defaults): RUNTIME_MAX_ITERATIONS (16),
 * RUNTIME_TIMEOUT_MS (180000), RUNTIME_MAX_INPUT_CHARS (4000),
 * RUNTIME_MAX_CONTEXT_CHARS (24000).
 *
 * Doble superficie con EL MISMO motor (semántica idéntica):
 *  - runAgent()      → ejecuta de forma síncrona y devuelve el registro final
 *                      (API protegida clásica, Fase 3: contrato intacto).
 *  - startAgentRun() → prepara y PERSISTE el registro 'running', despacha el
 *                      bucle en background y devuelve executionId al momento;
 *                      el cliente hace polling hasta estado terminal
 *                      (Control Center: ejecuciones largas + polling; el
 *                      turno sobrevive a recargas del navegador).
 */

function envLimit(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

async function loadAgentSpec(agentSpecId: string): Promise<
  { ok: true; spec: AgentSpecV1 } | { ok: false; reason: 'agent_not_registered' | 'agent_spec_invalid' }
> {
  const envelope = await getLatestSpec(agentSpecId);
  if (!envelope || (envelope as { kind?: string }).kind !== 'Agent') {
    return { ok: false, reason: 'agent_not_registered' };
  }
  const parsed = AgentSpecV1Schema.safeParse(envelope);
  if (!parsed.success) {
    return { ok: false, reason: 'agent_spec_invalid' };
  }
  return { ok: true, spec: parsed.data };
}

/* ── Sesiones ─────────────────────────────────────────────────────────────── */

export type CreateSessionResult =
  | { ok: false; reason: 'agent_not_registered' | 'agent_spec_invalid' }
  | { ok: false; reason: 'profile_not_resolvable'; message: string }
  | { ok: true; session: Pick<AgentSessionRecord, 'sessionId' | 'agentSpecId' | 'profileId' | 'createdAt'> };

export async function createSession(agentSpecId: string, operator?: ApprovalOperatorIdentity): Promise<CreateSessionResult> {
  const loaded = await loadAgentSpec(agentSpecId);
  if (!loaded.ok) {
    return loaded;
  }
  const profile = await resolveModelRef(loaded.spec.spec.model.profile);
  if (!profile.ok) {
    return { ok: false, reason: 'profile_not_resolvable', message: profile.message };
  }
  const session: AgentSessionRecord = {
    sessionId: newSessionId(),
    agentSpecId,
    profileId: profile.profile.metadata.id,
    ...(operator ? { approvalOperator: operator } : {}),
    createdAt: new Date().toISOString(),
    messages: [],
    runExecutionIds: [],
  };
  await saveSession(session);
  return { ok: true, session };
}

export async function getSession(sessionId: string): Promise<AgentSessionRecord | null> {
  return loadSession(sessionId);
}

export { listSessionRuns, loadRun };

/* ── Autorización de herramientas ─────────────────────────────────────────── */

export type ToolAuthzDecision =
  | { authorized: true; tool: ToolSpecV1 }
  | {
      authorized: false;
      reason: 'tool_not_authorized' | 'tool_not_registered' | 'insufficient_permissions' | 'requires_approval';
    };

/**
 * Deny-by-default: la herramienta debe estar REGISTRADA en el Tool Registry y
 * DECLARADA por el AgentSpec (tools[].id). Si el ToolSpec exige permisos, el
 * AgentSpec debe otorgarlos en tools[].permissions ('*' otorga todos).
 * security.approvalRequired detiene la ejecución con estado explícito.
 */
export async function authorizeToolCall(spec: AgentSpecV1, toolName: string): Promise<ToolAuthzDecision> {
  const entry = spec.spec.tools.find((t) => t.id === toolName);
  if (!entry) {
    return { authorized: false, reason: 'tool_not_authorized' };
  }
  if ((spec.spec.security.approvalRequired ?? []).includes(toolName)) {
    return { authorized: false, reason: 'requires_approval' };
  }
  const tool = await getToolSpec(toolName);
  if (!tool) {
    return { authorized: false, reason: 'tool_not_registered' };
  }
  const required = tool.spec.permissions ?? [];
  const granted = entry.permissions ?? [];
  const satisfied = required.every((p) => granted.includes(p) || granted.includes('*'));
  if (!satisfied) {
    return { authorized: false, reason: 'insufficient_permissions' };
  }
  return { authorized: true, tool };
}

/* ── Ejecución ────────────────────────────────────────────────────────────── */

export type RunAgentResult =
  | { ok: false; reason: 'session_not_found' | 'input_too_large' | 'session_busy' | 'approval_pending' | 'approval_state_unavailable' | 'approval_legacy_unresumable' | 'approval_ledger_invalid' | 'approval_batch_changed' | 'approval_not_found' | 'approval_stale_session' | 'effect_reconciliation_required' | 'approval_operator_mismatch' | 'concurrency_limit' | 'run_cancelled' | 'delegation_session_read_only' }
  | { ok: true; record: AgentRunRecord };

const MAX_TOOLDEFS = 64;
const MAX_TOOLCALLS_PER_ITER = 8;

/** Contexto precalculado de un turno (todo lo resuelto en la fase de preparación). */
interface RunContext {
  spec: AgentSpecV1;
  profile: ModelProfileV1;
  systemContent: string;
  wantsTools: boolean;
  toolsSupported: boolean;
  toolDefs: RuntimeChatTool[];
  maxIterations: number;
  maxContextChars: number;
  deadline: number;
  signal: AbortSignal;
  externalSignal?: AbortSignal;
  teamPlan?: TeamPlan;
  // Fase 5.1 — contexto de ejecución para adaptadores con efectos (memoria)
  toolContext: ToolContext;
}

type PreRun =
  | { ok: false; reason: 'session_not_found' | 'input_too_large' | 'session_busy' | 'approval_pending' | 'approval_state_unavailable' | 'approval_legacy_unresumable' | 'approval_ledger_invalid' | 'approval_batch_changed' | 'approval_not_found' | 'approval_stale_session' | 'effect_reconciliation_required' | 'approval_operator_mismatch' | 'concurrency_limit' | 'run_cancelled' | 'delegation_session_read_only' }
  // ctx null ⇒ el registro quedó YA FINALIZADO (spec inválido / perfil no resoluble).
  | { ok: true; record: AgentRunRecord; session: AgentSessionRecord; ctx: RunContext | null };

/**
 * Fase de preparación: valida entrada, crea el registro 'running' persistido
 * (con la sesión avanzada), resuelve spec + perfil y anuncia las tools. Si
 * algo falla en esta fase, el registro queda terminado con el motivo y ctx
 * null — el resultado (síncrono o asíncrono) es un run failed real, nunca
 * simulado.
 */
async function prepareRun(sessionId: string, rawInput: string, externalSignal?: AbortSignal): Promise<PreRun> {
  if (externalSignal?.aborted) return { ok: false, reason: 'run_cancelled' };
  const session = await loadSession(sessionId);
  if (!session) {
    return { ok: false, reason: 'session_not_found' };
  }
  const block = await sessionApprovalBlock(session);
  if (block) {
    return { ok: false, reason: block as 'approval_pending' | 'approval_state_unavailable' | 'approval_legacy_unresumable' | 'approval_ledger_invalid' | 'approval_batch_changed' | 'approval_not_found' | 'approval_stale_session' | 'effect_reconciliation_required' | 'approval_operator_mismatch' | 'concurrency_limit' | 'run_cancelled' | 'delegation_session_read_only' };
  }
  const previous = session.runExecutionIds.at(-1);
  if (previous) {
    const effects = await effectLedgerState(previous);
    const previousRun = await loadRun(previous);
    if (effects === 'uncertain' || (effects === 'attempted' && !previousRun?.status.startsWith('completed'))) {
      return { ok: false, reason: 'effect_reconciliation_required' };
    }
  }
  if (rawInput.length > envLimit('RUNTIME_MAX_INPUT_CHARS', 4000)) {
    return { ok: false, reason: 'input_too_large' };
  }
  const maxContextChars = envLimit('RUNTIME_MAX_CONTEXT_CHARS', 24000);
  const maxIterations = Math.min(envLimit('RUNTIME_MAX_ITERATIONS', 16), 64);
  const budgetMs = Math.max(1, Math.min(2147483647, Math.floor(envLimit('RUNTIME_TIMEOUT_MS', 180000))));
  const deadline = Date.now() + budgetMs;
  const ownDeadline = AbortSignal.timeout(budgetMs);
  const signal = externalSignal ? AbortSignal.any([externalSignal, ownDeadline]) : ownDeadline;

  const loaded = await loadAgentSpec(session.agentSpecId);
  const specOk = loaded.ok;
  const spec = specOk ? loaded.spec : null;

  const preview: AgentRunRecord = {
    executionId: newExecutionId(),
    sessionId,
    agentSpecId: session.agentSpecId,
    agentSpec: spec ?? { unavailable: loaded.ok ? null : loaded.reason },
    profileUsed: {
      id: session.profileId,
      version: '',
      provider: '',
      model: '',
      endpoint: '',
    },
    input: rawInput,
    status: 'running',
    result: { toolExecutions: [], iterations: 0 },
    errors: [],
    startedAt: new Date().toISOString(),
  };
  await saveRun(preview);
  session.runExecutionIds.push(preview.executionId);
  session.messages.push({ role: 'user', content: rawInput, at: preview.startedAt });
  await saveSession(session);

  if (signal.aborted) return { ok: true, record: await finalizeRun(preview, externalSignal?.aborted ? 'cancelled' : 'timeout', [externalSignal?.aborted ? 'runtime_cancelled_before_dispatch' : 'runtime_timeout_before_dispatch']), session, ctx: null };
  if (!specOk || !spec) {
    return { ok: true, record: await finalizeRun(preview, 'failed', ['agent_spec_invalid']), session, ctx: null };
  }

  const profile = await resolveModelRef(spec.spec.model.profile);
  if (!profile.ok) {
    return {
      ok: true,
      record: await finalizeRun(preview, 'failed', [`profile_not_resolvable: ${profile.message}`]),
      session,
      ctx: null,
    };
  }
  const descriptor = describeProfile(profile.profile);
  preview.profileUsed = {
    id: profile.profile.metadata.id,
    version: profile.profile.metadata.version,
    provider: descriptor.provider,
    model: descriptor.model,
    endpoint: descriptor.endpoint,
  };

  let teamPlan: TeamPlan | undefined;
  if (spec.spec.orchestration.mode === 'supervised-team') {
    const prepared = await prepareSupervisedTeam(spec, profile.profile, session, rawInput, maxContextChars);
    if (!prepared.ok) return { ok: true, record: await finalizeRun(preview, 'failed', [prepared.reason]), session, ctx: null };
    teamPlan = prepared.plan;
  }
  /* Tools: se anuncian SOLO las declaradas y registradas. Si el modelo carece
   * de tool-calling, el estado será 'completed_without_tools' (nunca simulado). */
  const wantsTools = spec.spec.tools.length > 0;
  const toolDefs: RuntimeChatTool[] = [];
  let toolsSupported = false;
  if (wantsTools) {
    const caps = (await modelCapabilities(profile.profile, signal)) ?? [];
    toolsSupported = caps.includes('tools') || (profile.profile.spec.capabilities ?? []).includes('tools');
    for (const declared of spec.spec.tools.slice(0, MAX_TOOLDEFS)) {
      const tool = await getToolSpec(declared.id);
      if (tool) {
        toolDefs.push({
          type: 'function',
          function: {
            name: tool.metadata.id,
            description: tool.spec.description,
            parameters: {
              type: 'object',
              properties: Object.fromEntries(
                Object.entries(tool.spec.inputSchema.properties).map(([k, v]) => [
                  k,
                  { type: v.type, description: v.description },
                ]),
              ),
              required: tool.spec.inputSchema.required,
            },
          },
        });
      }
    }
  }
  if (signal.aborted) return { ok: true, record: await finalizeRun(preview, externalSignal?.aborted ? 'cancelled' : 'timeout', [externalSignal?.aborted ? 'runtime_cancelled_before_dispatch' : 'runtime_timeout_before_dispatch']), session, ctx: null };
  // Persistir profileUsed pronto: la consola hace polling del run 'running'
  // y así ve modelo/endpoint resueltos sin esperar el resultado final.
  await saveRun(preview);

  const systemContent = [
    `[Rol] ${spec.spec.identity.role}`,
    `[Objetivo] ${spec.spec.identity.objective}`,
    `[Instrucciones]`,
    spec.spec.instructions.system,
  ].join('\n');

  // Fase 5 — memoria semántica: si el spec la activa (memory.enabled +
  // strategy 'semantic') y el agente tiene fuentes autorizadas (bindings),
  // se recupera contexto del KNOWLEDGE BASE para ESTE turno y se inyecta en
  // el system prompt con referencias [n] trazables (result.retrievals).
  // DEGRADACIÓN HONESTA: un fallo del subsistema NO bloquea el turno — se
  // anota en errors y el agente responde sin conocimiento inyectado.
  let retrievals: RetrievalHit[] = [];
  if (!signal.aborted && spec.spec.memory?.enabled && spec.spec.memory.strategy === 'semantic') {
    try {
      const r = await retrieveForAgent(session.agentSpecId, rawInput);
      if (r.ok) {
        retrievals = r.hits;
      } else if (r.reason === 'embedding_failed') {
        preview.errors.push(`knowledge_retrieval_failed: ${r.message ?? 'fallo del servicio de embeddings'}`);
      } // no_authorized_sources: configuración (sin bindings) — silencioso.
    } catch (err) {
      preview.errors.push(`knowledge_retrieval_failed: ${(err as Error).message}`);
    }
  }
  if (retrievals.length > 0) {
    preview.result.retrievals = retrievals.map((h) => ({
      sourceId: h.sourceId,
      title: h.title,
      ref: h.ref,
      chunkIdx: h.chunkIdx,
      score: h.score,
    }));
    await saveRun(preview); // visible para el polling del Control Center
  }

  // Fase 5.1 — memoria del agente y de la sesión (si memory.enabled): los
  // recuerdos de agente se recuperan POR SIMILITUD con la entrada; los de
  // sesión por recencia. Degradación honesta igual que knowledge.
  let memoryAgent: MemoryHit[] = [];
  let memorySession: MemoryHit[] = [];
  if (!signal.aborted && spec.spec.memory?.enabled) {
    try {
      const m = await retrieveMemories(session.agentSpecId, session.sessionId, rawInput);
      memoryAgent = m.agent;
      memorySession = m.session;
    } catch (err) {
      preview.errors.push(`memory_retrieval_failed: ${(err as Error).message}`);
    }
  }

  const systemContentWithKnowledge =
    [
      systemContent,
      retrievals.length > 0
        ? `\n[Contexto de conocimiento recuperado — úsalo para responder y cita las referencias [n]]\n${retrievals
            .map((h, i) => `[${i + 1}] (${h.title}${h.ref ? ' · ' + h.ref : ''}) ${h.text}`)
            .join('\n---\n')}`
        : '',
      memoryAgent.length > 0
        ? `\n[Memoria del agente — recuerdos persistentes de interacciones previas]\n${memoryAgent.map((m, i) => `[M${i + 1}] ${m.content}`).join('\n')}`
        : '',
      memorySession.length > 0
        ? `\n[Notas de esta sesión]\n${memorySession.map((m, i) => `[S${i + 1}] ${m.content}`).join('\n')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');

  return {
    ok: true,
    record: preview,
    session,
    ctx: {
      spec,
      profile: profile.profile,
      systemContent: systemContentWithKnowledge,
      wantsTools,
      toolsSupported,
      toolDefs,
      maxIterations,
      maxContextChars,
      deadline,
      signal,
      externalSignal,
      teamPlan,
      toolContext: {
        agentSpecId: session.agentSpecId,
        sessionId: session.sessionId,
        executionId: preview.executionId,
        input: rawInput,
        memoryEnabled: spec.spec.memory?.enabled === true,
      },
    },
  };
}

/** Keep entire user turns together (including assistant call + results). Old
 * sessions remain readable; historical uncorrelated tool results are not sent
 * to a provider, because they cannot be matched to an assistant call. */
export function buildRuntimeConversation(system: string, messages: SessionMessage[], maxChars: number): RuntimeChatMessage[] | null {
  const turns: RuntimeChatMessage[][] = [];
  let active: RuntimeChatMessage[] = [];
  let expected = new Set<string>();
  for (const message of messages) {
    if (message.role === 'system') continue;
    if (message.role === 'user') {
      if (active.length) turns.push(active);
      active = [];
      expected = new Set();
    }
    if (message.role === 'assistant') {
      expected = new Set((message.toolCalls ?? []).map((call) => call.id).filter((id): id is string => Boolean(id)));
    }
    if (message.role === 'tool') {
      if (!message.toolCallId || !expected.delete(message.toolCallId)) continue;
    }
    const { at: _at, ...runtimeMessage } = message;
    active.push(runtimeMessage);
  }
  if (active.length) turns.push(active);
  const size = (turn: RuntimeChatMessage[]) => turn.reduce((n, m) => n + m.content.length + (m.toolCalls ? JSON.stringify(m.toolCalls).length : 0), 0);
  while (turns.length > 1 && system.length + turns.reduce((n, turn) => n + size(turn), 0) > maxChars) turns.shift();
  if (system.length + turns.reduce((n, turn) => n + size(turn), 0) > maxChars) return null;
  return [{ role: 'system', content: system }, ...turns.flat()];
}

/** Bucle del runtime — motor único, desnudo ante síncrono/asíncrono. */
async function executeRun(
  preview: AgentRunRecord,
  session: AgentSessionRecord,
  ctx: RunContext,
): Promise<{ ok: true; record: AgentRunRecord }> {
  const { spec, profile, maxContextChars, maxIterations, deadline, signal, externalSignal } = ctx;
  if (ctx.teamPlan) {
    const outcome = await executeSupervisedTeam(ctx.teamPlan, preview, session, { signal, externalSignal, deadline, maxContextChars });
    if (outcome.status === 'completed' && outcome.text !== undefined) {
      preview.result.text = outcome.text;
      session.messages.push({ role: 'assistant', content: outcome.text, at: new Date().toISOString() });
      await saveSession(session);
    }
    return { ok: true, record: await finalizeRun(preview, outcome.status, outcome.error ? [outcome.error] : []) };
  }
  const interruptStatus = (): RunStatus => externalSignal?.aborted ? 'cancelled' : 'timeout';

  let status: RunStatus = 'failed';
  let finalText: string | undefined;
  let iterations = 0;
  let timedOut = false;
  let interrupted = false;
  const tokens = { prompt: 0, completion: 0 };
  let sawTokens = false;

  for (let i = 1; i <= maxIterations; i += 1) {
    if (signal.aborted) { interrupted = true; break; }
    if (Date.now() > deadline) {
      timedOut = true;
      break;
    }
    const conversation = buildRuntimeConversation(ctx.systemContent, session.messages, maxContextChars);
    if (!conversation) {
      return { ok: true, record: await finalizeRun(preview, 'failed', ['context_too_large']) };
    }
    iterations = i;
    preview.result.iterations = i;

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 2000) {
      timedOut = true;
      break;
    }
    const chat = await providerChat(profile, {
      messages: conversation,
      tools: ctx.wantsTools && ctx.toolsSupported ? ctx.toolDefs : undefined,
      numPredict: 256,
      temperature: 0,
      timeoutMs: Math.min(remainingMs, 120000),
      signal,
    });
    if (signal.aborted) { interrupted = true; break; }
    if (!chat.ok) {
      return { ok: true, record: await finalizeRun(preview, 'failed', [`provider_error: ${chat.error}`]) };
    }
    // Fase 8 — consumo acumulado del turno (si el proveedor lo expone).
    if (chat.tokens) {
      tokens.prompt += chat.tokens.prompt;
      tokens.completion += chat.tokens.completion;
      sawTokens = true;
    }
    if (chat.toolCalls.length > 0) {
      // No partial batches: never execute any call until all approval requirements
      // have been evaluated, and reject oversized / ambiguous batches entirely.
      const calls = chat.toolCalls.map((call, index) => ({
        ...call,
        id: call.id ?? `${preview.executionId}:${i}:${index}`,
      }));
      if (calls.length > MAX_TOOLCALLS_PER_ITER || new Set(calls.map((call) => call.id)).size !== calls.length) {
        return { ok: true, record: await finalizeRun(preview, 'failed', ['invalid_tool_call_batch']) };
      }
      const decisions = await Promise.all(calls.map((call) => authorizeToolCall(spec, call.name)));
      const stopForApproval = decisions.some((decision) => !decision.authorized && decision.reason === 'requires_approval');
      const at = new Date().toISOString();
      const toolMessages: SessionMessage[] = [];
      let uncertainEffect = false;
      session.messages.push({ role: 'assistant', content: chat.content, toolCalls: calls, at });
      for (let index = 0; index < calls.length; index += 1) {
        const call = calls[index];
        const decision = decisions[index];
        let payload: { ok: boolean; result?: unknown; error?: string; detail?: unknown };
        if (signal.aborted && !uncertainEffect) {
          payload = { ok: false, error: 'batch_cancelled_before_dispatch' };
        } else if (uncertainEffect) {
          payload = { ok: false, error: 'batch_blocked_for_uncertain_effect' };
        } else if (!decision.authorized) {
          payload = { ok: false, error: decision.reason };
        } else if (stopForApproval) {
          payload = { ok: false, error: 'batch_blocked_for_approval' };
        } else {
          const executed = await executeTool(decision.tool, call.arguments, { ...ctx.toolContext, toolCallId: call.id, signal });
          if (!executed.ok && isEffectBlock(executed.error)) uncertainEffect = true;
          payload = executed.ok
            ? { ok: true, result: executed.result }
            : { ok: false, error: executed.error, detail: executed.detail };
        }
        preview.result.toolExecutions.push({
          name: call.name, toolCallId: call.id, ok: payload.ok,
          ...(payload.error ? { error: payload.error } : {}),
          ...(payload.result !== undefined ? { result: payload.result } : payload.detail !== undefined ? { result: payload.detail } : {}),
        });
        toolMessages.push({
          role: 'tool',
          toolName: call.name,
          toolCallId: call.id,
          content: JSON.stringify(payload),
          at: new Date().toISOString(),
        });
      }
      session.messages.push(...toolMessages);
      await saveSession(session);
      if (uncertainEffect) {
        if (sawTokens) preview.result.tokens = { ...tokens };
        return { ok: true, record: await finalizeRun(preview, signal.aborted ? interruptStatus() : 'failed', ['effect_reconciliation_required: lote detenido; no repetir efectos inciertos']) };
      }
      if (signal.aborted) { interrupted = true; break; }
      if (stopForApproval) {
        try {
          const approval = await persistApprovalRequest(preview, calls, i, session);
          preview.result.approvalRequest = { digest: approval.digest, executionSupported: Boolean(approval.readOnly), blockingReason: approval.blockingReason };
        } catch {
          // A failed/partial ledger cannot silently release the session.
          return { ok: true, record: await finalizeRun(preview, 'requires_approval', ['approval_ledger_unavailable: lote no ejecutado; sesión bloqueada']) };
        }
        if (sawTokens) preview.result.tokens = { ...tokens };
        return {
          ok: true,
          record: await finalizeRun(preview, 'requires_approval', [
            'herramienta en security.approvalRequired del spec: se detiene el lote completo sin ejecutar efectos',
          ]),
        };
      }
      continue;
    }
    // Respuesta final del modelo (sin llamadas de herramienta).
    finalText = chat.content;
    status = ctx.wantsTools && !ctx.toolsSupported ? 'completed_without_tools' : 'completed';
    break;
  }

  if (interrupted || signal.aborted) {
    status = interruptStatus();
    preview.errors.push(status === 'cancelled' ? 'runtime_cancelled' : 'runtime_timeout');
  } else if (timedOut) {
    status = 'timeout';
    preview.errors.push('timeout: se superó RUNTIME_TIMEOUT_MS');
  } else if (finalText === undefined) {
    // El bucle terminó sin respuesta final del modelo ni salida temprana:
    // es el límite de iteraciones (y cualquier caso no capturado queda registrado).
    status = 'max_iterations_reached';
    if (preview.errors.length === 0) {
      preview.errors.push('sin respuesta final del modelo dentro del límite de iteraciones');
    }
  }

  if (finalText !== undefined) {
    session.messages.push({ role: 'assistant', content: finalText, at: new Date().toISOString() });
    preview.result.text = finalText;
    // Fase 5.1 — fiabilidad de citas: separamos fragmentos recuperados
    // (result.retrievals), referencias DISPONIBLES para el modelo y citas
    // EFECTIVAMENTE EMITIDAS. Validación determinista (sin modelo extra):
    // cada cita [n] se contrasta con retrievals[n-1] → verified true/false.
    const citedRefs = [...finalText.matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1]));
    const retrievals = preview.result.retrievals ?? [];
    const unique = [...new Set(citedRefs)];
    if (citedRefs.length > 0 && retrievals.length > 0) {
      preview.result.citations = unique.map((n) => {
        const r = retrievals[n - 1];
        return { ref: n, verified: Boolean(r), sourceId: r?.sourceId ?? null, chunkIdx: r?.chunkIdx ?? null, score: r?.score ?? null };
      });
    }
  }
  await saveSession(session);
  if (sawTokens) {
    preview.result.tokens = { ...tokens };
  }
  return { ok: true, record: await finalizeRunRecord(preview, status) };
}

/* ── Superficie síncrona (API protegida Fase 3, contrato intacto) ─────────── */

export async function runAgent(sessionId: string, rawInput: string, operator?: ApprovalOperatorIdentity, externalSignal?: AbortSignal): Promise<RunAgentResult> {
  const currentSession = await loadSession(sessionId);
  if (!currentSession) return { ok: false, reason: 'session_not_found' };
  if (!sameApprovalOperator(currentSession.approvalOperator, operator)) return { ok: false, reason: 'approval_operator_mismatch' };
  if (currentSession.delegatedFrom) return { ok: false, reason: 'delegation_session_read_only' };
  if (externalSignal?.aborted) return { ok: false, reason: 'run_cancelled' };
  if (!tryAcquireAgentSlot()) return { ok: false, reason: 'concurrency_limit' };
  try {
    const release = await acquireSessionExecutionLock(sessionId);
    if (!release) return { ok: false, reason: 'session_busy' };
    const pre = await prepareRun(sessionId, rawInput, externalSignal);
    if (!pre.ok) { await release(); return pre; }
    if (!pre.ctx) { await release(); return { ok: true, record: pre.record }; }
    const result = await executeRun(pre.record, pre.session, pre.ctx);
    await release();
    return result;
  } finally { releaseAgentSlot(); }
}

/* ── Superficie asíncrona (Control Center: ejecuciones largas + polling) ──── */

export type StartAgentRunResult =
  | { ok: false; reason: 'session_not_found' | 'input_too_large' | 'concurrency_limit' | 'session_busy' | 'approval_pending' | 'approval_state_unavailable' | 'approval_legacy_unresumable' | 'approval_ledger_invalid' | 'approval_batch_changed' | 'approval_not_found' | 'approval_stale_session' | 'effect_reconciliation_required' | 'approval_operator_mismatch' | 'concurrency_limit' | 'run_cancelled' | 'delegation_session_read_only' }
  | { ok: true; executionId: string; status: RunStatus };

/**
 * Despacha el turno en background y devuelve el executionId al momento.
 * El cliente hace polling del registro hasta estado terminal; si el proceso
 * muriera a mitad, el sweep de arranque marca el run como failed
 * (runtime_restarted) — nunca se simula un resultado.
 */
const activeAgentControllers = new Map<string, AbortController>();
export async function cancelActiveAgentRun(executionId: string, operator?: ApprovalOperatorIdentity): Promise<{ ok: boolean; reason?: string }> {
  const run = await loadRun(executionId);
  if (!run) return { ok: false, reason: 'run_not_found' };
  const session = await loadSession(run.sessionId);
  if (!session || !sameApprovalOperator(session.approvalOperator, operator)) return { ok: false, reason: 'approval_operator_mismatch' };
  const controller = activeAgentControllers.get(executionId);
  if (!controller || run.status !== 'running') return { ok: false, reason: 'run_not_active' };
  controller.abort();
  return { ok: true };
}

export async function startAgentRun(sessionId: string, rawInput: string, operator?: ApprovalOperatorIdentity): Promise<StartAgentRunResult> {
  const currentSession = await loadSession(sessionId);
  if (!currentSession) return { ok: false, reason: 'session_not_found' };
  if (!sameApprovalOperator(currentSession.approvalOperator, operator)) return { ok: false, reason: 'approval_operator_mismatch' };
  if (currentSession.delegatedFrom) return { ok: false, reason: 'delegation_session_read_only' };
  // Fase 8 — backpressure GLOBAL (todo el proceso): sin slot libre → 429
  // aguas arriba. El slot se sostiene hasta que el turno en background
  // TERMINA (no al despacharlo).
  if (!tryAcquireAgentSlot()) {
    return { ok: false, reason: 'concurrency_limit' };
  }
  const release = await acquireSessionExecutionLock(sessionId);
  if (!release) {
    releaseAgentSlot();
    return { ok: false, reason: 'session_busy' };
  }
  const controller = new AbortController();
  let pre: PreRun;
  try { pre = await prepareRun(sessionId, rawInput, controller.signal); }
  catch (error) { releaseAgentSlot(); throw error; }
  if (!pre.ok) {
    await release();
    releaseAgentSlot();
    return pre;
  }
  audit({ actor: { kind: 'system' }, action: 'agent.run.start', correlation: { sessionId, agentRunId: pre.record.executionId }, detail: { agentSpecId: String(pre.record.agentSpecId), inputChars: rawInput.length } });
  if (!pre.ctx) {
    await release();
    releaseAgentSlot();
    return { ok: true, executionId: pre.record.executionId, status: pre.record.status };
  }
  const startedAt = Date.now();
  activeAgentControllers.set(pre.record.executionId, controller);
  void executeRun(pre.record, pre.session, pre.ctx)
    .then(async (r) => {
      await release();
      recordMetric('agent', String(pre.record.agentSpecId), { ok: r.record.status.startsWith('completed'), latencyMs: Date.now() - startedAt, error: r.record.status.startsWith('completed') ? undefined : r.record.status });
      audit({ actor: { kind: 'system' }, action: 'agent.run.finish', correlation: { sessionId, agentRunId: pre.record.executionId }, detail: { status: r.record.status, durationMs: r.record.result.durationMs, tokens: r.record.result.tokens } });
    })
    .catch(async (err) => {
      console.error('[UIEP] async_run_failed', err);
      recordMetric('agent', String(pre.record.agentSpecId), { ok: false, latencyMs: Date.now() - startedAt, error: String(err).slice(0, 120) });
      // Persiste el fallo impensado (la promesa huérfana no debe perder el run).
      // Session lock remains in place on unexpected failure.
      await finalizeRun(pre.record, 'failed', [`run_error: ${(err as Error).message || 'error desconocido'}`]).catch(
        () => undefined,
      );
    })
    .finally(() => { activeAgentControllers.delete(pre.record.executionId); releaseAgentSlot(); });
  return { ok: true, executionId: pre.record.executionId, status: pre.record.status };
}

/* ── Finalización ─────────────────────────────────────────────────────────── */

function finalizeRun(record: AgentRunRecord, status: RunStatus, errors: string[]): Promise<AgentRunRecord> {
  record.status = status;
  record.errors.push(...errors);
  return finalizeRunRecord(record, status);
}

async function finalizeRunRecord(
  record: AgentRunRecord,
  status: RunStatus,
): Promise<AgentRunRecord> {
  record.status = status;
  record.finishedAt = new Date().toISOString();
  record.result.durationMs = Date.now() - Date.parse(record.startedAt);
  await saveRun(record);
  return record;
}
