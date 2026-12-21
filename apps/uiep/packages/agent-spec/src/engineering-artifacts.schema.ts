import { z } from 'zod';
import { EntityIdSchema, MetadataSchema, SemVerSchema } from './common.schema';

/**
 * Artefactos de INGENIERÍA (Misión 12) — documentos registrables en el
 * Universal Artifact Registry (data/engineering/artifacts/{kind}/) que NO son
 * specs de runtime (esos 5 viven en data/specs y NO cambian).
 *
 * Todos siguen el envelope v1 (apiVersion uiep.io/v1 + kind + metadata + spec).
 * Cada generator valida su entrada, verifica referencias contra los servicios
 * reales y registra procedencia. Sin secretos en ningún campo.
 */

export const EngineeringApiVersionSchema = z.literal('uiep.io/v1');

/* ── Prompt System ───────────────────────────────────────────────────────── */

export const PromptVariableSchema = z.object({
  name: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,31}$/),
  type: z.enum(['string', 'number', 'boolean']),
  required: z.boolean().default(true),
  default: z.unknown().optional(),
});

export const PromptTemplateSchema = z.object({
  id: EntityIdSchema,
  name: z.string().min(1).max(120),
  description: z.string().max(300).optional(),
  /** Plantilla con variables {{nombre}} — sin código, solo texto sustituible. */
  template: z.string().min(1).max(20_000),
  variables: z.array(PromptVariableSchema).max(32).default([]),
});

export const PromptCompositionStepSchema = z.object({
  promptId: EntityIdSchema,
  /** Valores literales o referencias {{otraVariable}} — sin ejecución. */
  inputs: z.record(z.string().max(64), z.string().max(4000)).default({}),
});

/* Deterministic literal guardrails and fixtures for the portable renderer.
 * These are not semantic/model evaluations or authorization policies. */
const PromptValueSchema = z.union([z.string().max(8000), z.number().finite(), z.boolean()]);
const PromptLiteralListSchema = z.array(z.string().min(1).max(500)).max(12);
export const PromptRenderPolicySchema = z.object({
  maxOutputChars: z.number().int().min(1).max(64_000).optional(),
  requiredIncludes: PromptLiteralListSchema.optional(),
  forbiddenIncludes: PromptLiteralListSchema.optional(),
});
export const PromptFixtureSchema = z.object({
  name: z.string().min(1).max(80),
  targetKind: z.enum(['prompt', 'composition']),
  targetId: EntityIdSchema,
  vars: z.record(z.string().regex(/^[a-z][a-zA-Z0-9_]{0,31}$/), PromptValueSchema).refine(v => Object.keys(v).length <= 32).default({}),
  expected: z.string().max(20_000).optional(),
  contains: PromptLiteralListSchema.optional(),
  excludes: PromptLiteralListSchema.optional(),
  expectError: z.enum(['unknown_target', 'missing_variable', 'unknown_variable', 'type_mismatch', 'missing_reference', 'output_limit', 'policy_required', 'policy_forbidden']).optional(),
}).superRefine((f, ctx) => {
  const hasOutputChecks = f.expected !== undefined || Boolean(f.contains?.length) || Boolean(f.excludes?.length);
  if (hasOutputChecks === (f.expectError !== undefined)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['expected'], message: 'define comprobaciones de salida o expectError, no ambos ni ninguno' });
});

export const PromptSystemV1Schema = z
  .object({
    apiVersion: EngineeringApiVersionSchema,
    kind: z.literal('PromptSystem'),
    metadata: MetadataSchema,
    spec: z.object({
      prompts: z.array(PromptTemplateSchema).min(1).max(64),
      compositions: z.array(z.object({ id: EntityIdSchema, steps: z.array(PromptCompositionStepSchema).min(1).max(16) })).max(16).default([]),
      renderPolicy: PromptRenderPolicySchema.optional(),
      fixtures: z.array(PromptFixtureSchema).max(50).optional(),
    }),
  })
  .superRefine((doc, ctx) => {
    const ids = new Set<string>();
    for (const p of doc.spec.prompts) {
      if (ids.has(p.id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'prompts'], message: `prompt duplicado: ${p.id}` });
      }
      ids.add(p.id);
      const variableNames = new Set<string>();
      for (const v of p.variables) {
        if (variableNames.has(v.name)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'prompts'], message: p.id + ': variable duplicada ' + v.name });
        variableNames.add(v.name);
        if (v.default !== undefined && (typeof v.default !== v.type || (v.type === 'number' && !Number.isFinite(v.default))))
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'prompts'], message: p.id + ': default incompatible con tipo de ' + v.name });
      }

    }
    // Variables usadas en la plantilla {{x}} ⊆ variables declaradas
    for (const p of doc.spec.prompts) {
      const declared = new Set(p.variables.map((v) => v.name));
      for (const used of p.template.match(/\{\{([a-zA-Z0-9_]+)\}\}/g) ?? []) {
        const name = used.slice(2, -2);
        if (!declared.has(name)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'prompts'], message: `${p.id}: variable {{${name}}} usada pero no declarada` });
        }
      }
    }
    // Composiciones: prompt existe, inputs ⊆ variables, requeridas cubiertas
    const compositionIds = new Set<string>();
    for (const c of doc.spec.compositions) {
      if (compositionIds.has(c.id)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'compositions'], message: 'composición duplicada: ' + c.id });
      compositionIds.add(c.id);
      for (const step of c.steps) {
        if (Object.keys(step.inputs).length > 32) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'compositions'], message: `${c.id}: demasiados inputs en un paso (máx 32)` });
        }
        if (!ids.has(step.promptId)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'compositions'], message: `composición ${c.id} referencia un prompt inexistente: ${step.promptId}` });
          continue;
        }
        const p = doc.spec.prompts.find((x) => x.id === step.promptId)!;
        for (const key of Object.keys(step.inputs)) {
          if (!declaredHas(p, key)) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'compositions'], message: `${c.id}: input '${key}' no es variable de ${step.promptId}` });
          }
        }
        for (const v of p.variables) {
          const covered = step.inputs[v.name] !== undefined || v.default !== undefined || !v.required;
          if (!covered) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'compositions'], message: `${c.id}: falta la variable requerida '${v.name}' de ${step.promptId}` });
          }
        }
      }
    }

    const fixtureNames = new Set<string>();
    for (const f of doc.spec.fixtures ?? []) {
      if (fixtureNames.has(f.name)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'fixtures'], message: 'fixture duplicada: ' + f.name });
      fixtureNames.add(f.name);
      const exists = (f.targetKind === 'prompt' ? ids : compositionIds).has(f.targetId);
      if (!exists && f.expectError !== 'unknown_target') ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'fixtures'], message: 'objetivo inexistente: ' + f.targetId });
    }

    function declaredHas(p: z.infer<typeof PromptTemplateSchema>, name: string): boolean {
      return p.variables.some((v) => v.name === name);
    }
  });

/* ── Skill Pack ──────────────────────────────────────────────────────────── */

export const SkillIOSchema = z.object({ name: z.string().max(64), type: z.enum(['string', 'number', 'boolean', 'object']) });

export const SkillPackV1Schema = z
  .object({
    apiVersion: EngineeringApiVersionSchema,
    kind: z.literal('SkillPack'),
    metadata: MetadataSchema,
    spec: z.object({
      skills: z
        .array(
          z.object({
            id: EntityIdSchema,
            name: z.string().min(1).max(120),
            description: z.string().max(500),
            instructions: z.string().min(1).max(10_000),
            inputs: z.array(SkillIOSchema).max(16).default([]),
            outputs: z.array(SkillIOSchema).max(16).default([]),
            dependencies: z.array(EntityIdSchema).max(8).default([]),
          }),
        )
        .min(1)
        .max(32),
      compatibility: z.object({ notes: z.string().max(300).optional() }).optional(),
    }),
  })
  .superRefine((doc, ctx) => {
    const ids = new Set<string>();
    for (const s of doc.spec.skills) {
      if (ids.has(s.id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec'], message: `skill duplicada: ${s.id}` });
      }
      ids.add(s.id);
    }
    for (const s of doc.spec.skills) {
      for (const d of s.dependencies) {
        if (d === s.id) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec'], message: `${s.id} depende de sí misma` });
        } else if (!ids.has(d)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec'], message: `${s.id} depende de una skill inexistente: ${d}` });
        }
      }
    }
  });

/* ── MCP Server manifest (genera el MANIFIESTO — nunca despliega/expone) ─── */

export const McpServerManifestV1Schema = z
  .object({
    apiVersion: EngineeringApiVersionSchema,
    kind: z.literal('McpServerManifest'),
    metadata: MetadataSchema,
    spec: z.object({
      serverId: EntityIdSchema,
      transport: z.literal('http-json-rpc').default('http-json-rpc'),
      tools: z
        .array(
          z.object({
            name: z.string().regex(/^[a-z0-9_-]{1,64}$/),
            sourceToolId: EntityIdSchema,
            description: z.string().max(200).optional(),
            exposed: z.boolean().default(true),
          }),
        )
        .min(1)
        .max(64),
      resources: z.array(z.object({ uri: z.string().min(1).max(200), name: z.string().min(1).max(120), description: z.string().max(300).optional() })).max(32).default([]),
      prompts: z.array(z.object({ name: z.string().regex(/^[a-z0-9_-]{1,64}$/), template: z.string().min(1).max(5000) })).max(32).default([]),
      notes: z.string().max(300).optional(),
    }),
  })
  .superRefine((doc, ctx) => {
    const seen = new Set<string>();
    for (const t of doc.spec.tools) {
      if (seen.has(t.name)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec'], message: `nombre de tool duplicado: ${t.name}` });
      }
      seen.add(t.name);
    }
  });

/* ── Tool Collection ─────────────────────────────────────────────────────── */

export const ToolCollectionV1Schema = z.object({
  apiVersion: EngineeringApiVersionSchema,
  kind: z.literal('ToolCollection'),
  metadata: MetadataSchema,
  spec: z.object({
    /** Solo herramientas YA registradas en el ToolRegistry (el generator lo verifica). */
    tools: z
      .array(
        z.object({
          toolId: EntityIdSchema,
          permissions: z.array(z.string().min(1).max(80)).max(16).default([]),
          policy: z
            .object({
              approvalRequired: z.boolean().default(false),
              maxConcurrency: z.number().int().min(1).max(8).optional(),
            })
            .optional(),
        }),
      )
      .min(1)
      .max(32),
    notes: z.string().max(300).optional(),
  }),
});

/* ── RAG System ──────────────────────────────────────────────────────────── */

const SafeIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,80}$/);

export const RagSystemV1Schema = z.object({
  apiVersion: EngineeringApiVersionSchema,
  kind: z.literal('RagSystem'),
  metadata: MetadataSchema,
  spec: z.object({
    bindings: z
      .array(
        z.object({
          agentSpecId: EntityIdSchema,
          sourceIds: z.array(SafeIdSchema).max(16).default([]),
        }),
      )
      .max(32)
      .default([]),
    retrieval: z.object({
      minScore: z.number().min(0).max(1).default(0.7),
      topK: z.number().int().min(1).max(20).default(4),
    }),
    citations: z.object({ format: z.string().max(40).default('[n]') }).default({ format: '[n]' }),
    evaluation: z
      .object({
        thresholds: z.object({
          recall: z.number().min(0).max(1).optional(),
          precision: z.number().min(0).max(1).optional(),
          mrr: z.number().min(0).max(1).optional(),
        }),
      })
      .optional(),
  }),
});

/* ── Knowledge Base (registro de lo instalado por el generator) ──────────── */

export const KnowledgeBaseV1Schema = z.object({
  apiVersion: EngineeringApiVersionSchema,
  kind: z.literal('KnowledgeBase'),
  metadata: MetadataSchema,
  spec: z.object({
    sources: z.array(z.object({ sourceId: SafeIdSchema, title: z.string().min(1).max(160) })).max(64).default([]),
    bindings: z.array(z.object({ agentSpecId: EntityIdSchema, sourceIds: z.array(SafeIdSchema).max(16) })).max(32).default([]),
    notes: z.string().max(300).optional(),
  }),
});

/* ── Multi-Agent System (registro de composición + workflow real) ────────── */

export const MultiAgentSystemV1Schema = z.object({
  apiVersion: EngineeringApiVersionSchema,
  kind: z.literal('MultiAgentSystem'),
  metadata: MetadataSchema,
  spec: z.object({
    coordinationWorkflowId: EntityIdSchema,
    style: z.enum(['pipeline', 'orchestrator']),
    members: z
      .array(
        z.object({
          agentSpecId: EntityIdSchema,
          role: z.string().min(1).max(80),
          responsibilities: z.string().max(500).optional(),
        }),
      )
      .min(1)
      .max(12),
    sharedMemory: z.boolean().default(false),
  }),
});

/* ── Evaluation dataset ──────────────────────────────────────────────────── */

export const EvaluationDatasetV1Schema = z
  .object({
    apiVersion: EngineeringApiVersionSchema,
    kind: z.literal('EvaluationDataset'),
    metadata: MetadataSchema,
    spec: z.object({
      corpusFormat: z.literal('uiep-rag-corpus-v1').default('uiep-rag-corpus-v1'),
      cases: z
        .array(
          z.object({
            id: EntityIdSchema,
            query: z.string().min(1).max(2000),
            expected: z.string().min(1).max(2000),
            refs: z.array(z.string().max(80)).max(8).default([]),
          }),
        )
        .min(1)
        .max(200),
      metrics: z.array(z.enum(['recall', 'precision', 'mrr'])).min(1).default(['recall', 'precision', 'mrr']),
      thresholds: z
        .object({
          recall: z.number().min(0).max(1).optional(),
          precision: z.number().min(0).max(1).optional(),
          mrr: z.number().min(0).max(1).optional(),
        })
        .default({}),
    }),
  })
  .superRefine((doc, ctx) => {
    const seen = new Set<string>();
    for (const c of doc.spec.cases) {
      if (seen.has(c.id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec'], message: `caso duplicado: ${c.id}` });
      }
      seen.add(c.id);
    }
  });

/* ── Harness ─────────────────────────────────────────────────────────────── */

/* Portable deterministic checks over explicitly provided captured outputs.
 * Separate from native agent runs, dataset scores and runtime authorization. */
const OfflineCheckLabel = z.string().min(1).max(80).optional();
const JsonPointer = z.string().max(256).regex(/^(?:\/(?:[^~/]|~[01])*)*$/, 'JSON Pointer RFC 6901 inválido');
const JsonScalar = z.union([z.string().max(8000), z.number().finite(), z.boolean(), z.null()]);
export const HarnessOfflineCheckSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text-equals'), value: z.string().max(8000), label: OfflineCheckLabel }),
  z.object({ kind: z.literal('text-contains'), value: z.string().min(1).max(2000), label: OfflineCheckLabel }),
  z.object({ kind: z.literal('text-excludes'), value: z.string().min(1).max(2000), label: OfflineCheckLabel }),
  z.object({ kind: z.literal('max-chars'), value: z.number().int().min(0).max(64000), label: OfflineCheckLabel }),
  z.object({ kind: z.literal('min-chars'), value: z.number().int().min(0).max(64000), label: OfflineCheckLabel }),
  z.object({ kind: z.literal('json-valid'), label: OfflineCheckLabel }),
  z.object({ kind: z.literal('json-exists'), pointer: JsonPointer, label: OfflineCheckLabel }),
  z.object({ kind: z.literal('json-absent'), pointer: JsonPointer, label: OfflineCheckLabel }),
  z.object({ kind: z.literal('json-type'), pointer: JsonPointer, value: z.enum(['object', 'array', 'string', 'number', 'boolean', 'null']), label: OfflineCheckLabel }),
  z.object({ kind: z.literal('json-equals'), pointer: JsonPointer, value: JsonScalar, label: OfflineCheckLabel }),
]);
export const HarnessOfflineChecksSchema = z.object({
  version: z.literal('uiep-output-checks-v1').default('uiep-output-checks-v1'),
  cases: z.array(z.object({
    id: EntityIdSchema,
    label: z.string().min(1).max(120).optional(),
    checks: z.array(HarnessOfflineCheckSchema).min(1).max(32),
  })).min(1).max(100),
}).superRefine((doc, ctx) => {
  const ids = new Set<string>();
  for (const c of doc.cases) {
    if (ids.has(c.id)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['cases'], message: 'caso offline duplicado: ' + c.id });
    ids.add(c.id);
  }
});

export const HarnessV1Schema = z.object({
  apiVersion: EngineeringApiVersionSchema,
  kind: z.literal('Harness'),
  metadata: MetadataSchema,
  spec: z.object({
    targetRefs: z.array(EntityIdSchema).max(16).default([]),
    allowedTools: z.array(EntityIdSchema).max(16).default([]),
    limits: z
      .object({
        maxIterations: z.number().int().min(1).max(50).optional(),
        timeoutMs: z.number().int().min(1000).max(300_000).optional(),
        maxConcurrency: z.number().int().min(1).max(8).optional(),
      })
      .default({}),
    fixtures: z.array(z.object({ name: z.string().min(1).max(80), input: z.string().max(2000), expected: z.string().max(2000).optional() })).max(100).default([]),
    testCases: z.array(z.object({ id: EntityIdSchema, datasetRef: EntityIdSchema.optional() })).max(64).default([]),
    offlineChecks: HarnessOfflineChecksSchema.optional(),
  }),
});

export type PromptSystemV1 = z.infer<typeof PromptSystemV1Schema>;
export type SkillPackV1 = z.infer<typeof SkillPackV1Schema>;
export type McpServerManifestV1 = z.infer<typeof McpServerManifestV1Schema>;
export type ToolCollectionV1 = z.infer<typeof ToolCollectionV1Schema>;
export type RagSystemV1 = z.infer<typeof RagSystemV1Schema>;
export type KnowledgeBaseV1 = z.infer<typeof KnowledgeBaseV1Schema>;
export type MultiAgentSystemV1 = z.infer<typeof MultiAgentSystemV1Schema>;
export type EvaluationDatasetV1 = z.infer<typeof EvaluationDatasetV1Schema>;
export type HarnessV1 = z.infer<typeof HarnessV1Schema>;

/* ── Api Platform (Misión 13): contratos REST tipados con validación declarativa ─ */

export const ApiFieldSchema = z.object({
  name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/),
  type: z.enum(['string', 'number', 'boolean', 'object', 'array']),
  required: z.boolean().default(true),
  /** Restricciones declarativas (se VALIDAN en el doc; sin código). */
  constraints: z
    .array(z.object({ kind: z.enum(['min', 'max', 'pattern', 'enum', 'maxLength']), value: z.union([z.string().max(200), z.number()]) }))
    .max(8)
    .default([]),
  description: z.string().max(200).optional(),
});

export const ApiPlatformV1Schema = z
  .object({
    apiVersion: EngineeringApiVersionSchema,
    kind: z.literal('ApiPlatform'),
    metadata: MetadataSchema,
    spec: z.object({
      title: z.string().min(1).max(120),
      description: z.string().max(500).optional(),
      auth: z
        .object({
          type: z.enum(['console-session', 'bearer', 'none']).default('console-session'),
          csrfHeader: z.string().max(60).optional(),
        })
        .default({ type: 'console-session' }),
      endpoints: z
        .array(
          z.object({
            id: EntityIdSchema,
            method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
            path: z.string().min(1).max(200),
            summary: z.string().min(1).max(200),
            request: z.array(ApiFieldSchema).max(16).default([]),
            response: z.array(ApiFieldSchema).max(16).default([]),
            errors: z.array(z.object({ status: z.number().int().min(400).max(599), code: z.string().min(1).max(60), when: z.string().max(160) })).max(6).default([]),
            rateLimit: z.object({ max: z.number().int().min(1).max(10_000), windowMs: z.number().int().min(1000).max(3_600_000) }).optional(),
            /** El endpoint puede estar SERVIDO por un agente (runtime existente). */
            agentBinding: EntityIdSchema.optional(),
          }),
        )
        .min(1)
        .max(32),
    }),
  })
  .superRefine((doc, ctx) => {
    const seen = new Set<string>();
    const methodPath = new Set<string>();
    doc.spec.endpoints.forEach((e, i) => {
      if (!e.path.startsWith('/')) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'endpoints', i, 'path'], message: `${e.id}: la ruta debe empezar por '/'` });
      }
      if (seen.has(e.id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'endpoints', i, 'id'], message: `id de endpoint duplicado: ${e.id}` });
      }
      seen.add(e.id);
      const mp = `${e.method} ${e.path}`;
      if (methodPath.has(mp)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'endpoints', i, 'path'], message: `método+ruta duplicados: ${mp}` });
      }
      methodPath.add(mp);
    });
  });

export type ApiPlatformV1 = z.infer<typeof ApiPlatformV1Schema>;

/* ── Application (Misión 13): estructura de aplicación compuesta por módulos ─── */

export const ApplicationModuleSchema = z.object({
  ref: z.string().min(1).max(64),
  kind: z.enum(['api-platform', 'frontend', 'backend', 'config', 'library', 'agent-runtime']),
  description: z.string().max(200).optional(),
  /** Referencia a un artefacto REAL ya registrado (verificado por el generador). */
  componentRef: z.object({ kind: z.string().min(1).max(40), id: EntityIdSchema, version: SemVerSchema.optional() }).optional(),
  dependencies: z.array(z.string().min(1).max(64)).max(16).default([]),
});

export const ApplicationV1Schema = z
  .object({
    apiVersion: EngineeringApiVersionSchema,
    kind: z.literal('Application'),
    metadata: MetadataSchema,
    spec: z.object({
      entryModule: z.string().min(1).max(64),
      modules: z.array(ApplicationModuleSchema).min(1).max(24),
      /** Solo NOMBRES de variables — los valores NUNCA van en el documento. */
      config: z.object({ envVarNames: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/)).max(24).default([]), runtime: z.enum(['uiep-backend', 'static-www']).default('uiep-backend') }),
    }),
  })
  .superRefine((doc, ctx) => {
    const refs = new Set(doc.spec.modules.map((m) => m.ref));
    if (refs.size !== doc.spec.modules.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'modules'], message: 'refs de módulo duplicadas' });
    }
    if (!refs.has(doc.spec.entryModule)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'entryModule'], message: `entryModule '${doc.spec.entryModule}' no declara ningún módulo` });
    }
    doc.spec.modules.forEach((m, i) => {
      for (const dep of m.dependencies) {
        if (!refs.has(dep)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'modules', i, 'dependencies'], message: `'${m.ref}' depende de '${dep}' inexistente` });
        }
        if (dep === m.ref) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'modules', i, 'dependencies'], message: `'${m.ref}' depende de sí mismo` });
        }
      }
    });
  });

export type ApplicationV1 = z.infer<typeof ApplicationV1Schema>;

/* ── Agentic App (Misión 13): app compuesta SOLO de componentes EJECUTABLES ──── */

export const AgenticAppV1Schema = z.object({
  apiVersion: EngineeringApiVersionSchema,
  kind: z.literal('AgenticApp'),
  metadata: MetadataSchema,
  spec: z.object({
    description: z.string().max(500).optional(),
    /** AgentSpec REGISTRADOS (id@version verificado por el generador). */
    agents: z
      .array(z.object({ agentSpecId: EntityIdSchema, role: z.string().min(1).max(80) }))
      .min(1)
      .max(12),
    workflows: z.array(EntityIdSchema).max(8).default([]),
    tools: z.array(EntityIdSchema).max(16).default([]),
    knowledge: z.array(z.object({ sourceId: EntityIdSchema, purpose: z.string().max(160).optional() })).max(8).default([]),
    surfaces: z
      .array(z.object({ type: z.enum(['console', 'http', 'mcp', 'workflow-engine']), note: z.string().max(160).optional() }))
      .min(1)
      .max(6),
    guardrails: z
      .object({
        maxIterations: z.number().int().min(1).max(16).optional(),
        approvalRequired: z.array(z.string().max(60)).max(8).default([]),
        notes: z.string().max(300).optional(),
      })
      .default({}),
  }),
});

export type AgenticAppV1 = z.infer<typeof AgenticAppV1Schema>;

/* ── SaaS (Misión 13): proyecto compuesto con tenancy preparada ──────────────── */

export const SaasModuleSchema = z.object({
  ref: z.string().min(1).max(64),
  kind: z.enum(['api-platform', 'application', 'auth', 'billing-config', 'config', 'library', 'agent-runtime']),
  description: z.string().max(200).optional(),
  componentRef: z.object({ kind: z.string().min(1).max(40), id: EntityIdSchema, version: SemVerSchema.optional() }).optional(),
  dependencies: z.array(z.string().min(1).max(64)).max(16).default([]),
});

export const SaasV1Schema = z
  .object({
    apiVersion: EngineeringApiVersionSchema,
    kind: z.literal('Saas'),
    metadata: MetadataSchema,
    spec: z.object({
      description: z.string().max(500).optional(),
      entryModule: z.string().min(1).max(64),
      modules: z.array(SaasModuleSchema).min(1).max(24),
      tenancy: z
        .object({
          model: z.enum(['single-tenant-prep', 'multi-tenant-ready']).default('multi-tenant-ready'),
          isolation: z.enum(['logical']).default('logical'),
          identity: z.enum(['console-session', 'external']).default('console-session'),
          roles: z
            .array(z.object({ name: z.string().min(1).max(40), permissions: z.array(z.string().min(1).max(80)).max(16).default([]) }))
            .min(1)
            .max(8),
        })
        .default({ model: 'multi-tenant-ready', isolation: 'logical', identity: 'console-session', roles: [{ name: 'admin', permissions: [] }] }),
      config: z.object({ envVarNames: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/)).max(24).default([]) }),
    }),
  })
  .superRefine((doc, ctx) => {
    const refs = new Set(doc.spec.modules.map((m) => m.ref));
    if (refs.size !== doc.spec.modules.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'modules'], message: 'refs de módulo duplicadas' });
    }
    if (!refs.has(doc.spec.entryModule)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'entryModule'], message: `entryModule '${doc.spec.entryModule}' no declara ningún módulo` });
    }
    doc.spec.modules.forEach((m, i) => {
      for (const dep of m.dependencies) {
        if (!refs.has(dep)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'modules', i, 'dependencies'], message: `'${m.ref}' depende de '${dep}' inexistente` });
        }
      }
    });
  });

export type SaasV1 = z.infer<typeof SaasV1Schema>;

/* ── Source Project (Misión FINAL): código fuente determinista generado ───── */

export const SourceProjectV1Schema = z.object({
  apiVersion: EngineeringApiVersionSchema,
  kind: z.literal('SourceProject'),
  metadata: MetadataSchema,
  spec: z.object({
    /** Proyecto DERIVADO de un artefacto registrado. */
    from: z.object({ kind: z.enum(['ApiPlatform', 'Application']), id: EntityIdSchema, version: SemVerSchema }),
    /** Matriz de tecnologías HONESTA: solo el runtime implementado y probado. */
    runtime: z.enum(['node-express', 'node-http', 'browser-extension-mv3']),
    /** Mapa ruta → contenido (determinista; sin secretos). */
    files: z.record(z.string().max(200), z.string().max(60_000)),
    build: z.object({
      steps: z.array(z.string().max(120)).max(8),
      note: z.string().max(300).optional(),
    }),
    /** Hash del conjunto de ficheros (reproducibilidad verificable). */
    contentHash: z.string().min(16).max(64),
  }),
}).superRefine((doc, ctx) => {
  if ((doc.spec.runtime === 'browser-extension-mv3') !== (doc.spec.from.kind === 'Application')) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['spec', 'from'], message: 'Runtime y artefacto fuente incompatibles' });
  }
});

export type SourceProjectV1 = z.infer<typeof SourceProjectV1Schema>;

/* ── Framework (composición verificada de componentes ya registrados) ────── */

export const FrameworkV1Schema = z.object({
  apiVersion: EngineeringApiVersionSchema,
  kind: z.literal('Framework'),
  metadata: MetadataSchema,
  spec: z.object({
    description: z.string().max(300).optional(),
    conventions: z
      .object({
        description: z.string().max(500).optional(),
        config: z.record(z.string().max(64), z.unknown()).optional(),
      })
      .optional(),
    components: z
      .array(
        z.object({
          type: z.string().min(1).max(40),
          ref: z.object({ id: EntityIdSchema, kind: z.string().min(1).max(40), version: SemVerSchema.optional() }),
          // Versión REAL registrada, verificada por el generador al componer.
          registeredVersion: SemVerSchema.optional(),
          use: z.string().max(120).optional(),
        }),
      )
      .min(1)
      .max(16),
    extensionPoints: z.array(z.object({ name: z.string().min(1).max(60), description: z.string().min(1).max(200) })).max(8).default([]),
    /** M13 — módulos reutilizables: agrupan componentes con dependencias
     *  internas (el generador verifica cada ref contra los almacenes reales
     *  y valida que el grafo de módulos sea acíclico). */
    modules: z
      .array(
        z.object({
          id: EntityIdSchema,
          description: z.string().max(200).optional(),
          components: z
            .array(
              z.object({
                type: z.string().min(1).max(40),
                ref: z.object({ id: EntityIdSchema, kind: z.string().min(1).max(40), version: SemVerSchema.optional() }),
                registeredVersion: SemVerSchema.optional(),
                use: z.string().max(120).optional(),
              }),
            )
            .min(1)
            .max(16),
          dependencies: z.array(EntityIdSchema).max(8).default([]),
        }),
      )
      .max(12)
      .default([]),
  }),
});

export type FrameworkV1 = z.infer<typeof FrameworkV1Schema>;

/** Despachador de artefactos de ingeniería (sin lanzar).
 *  Unión SIMPLE (los 7 kinds con superRefine son ZodEffects — incompatible
 *  con discriminatedUnion); la validación real va por despacho de kind en
 *  validateEngineeringArtifact (errores por campo, como el resto de schemas). */
export const EngineeringArtifactSchema = z.union([
  PromptSystemV1Schema,
  SkillPackV1Schema,
  McpServerManifestV1Schema,
  ToolCollectionV1Schema,
  RagSystemV1Schema,
  KnowledgeBaseV1Schema,
  MultiAgentSystemV1Schema,
  EvaluationDatasetV1Schema,
  HarnessV1Schema,
  FrameworkV1Schema,
  ApiPlatformV1Schema,
  ApplicationV1Schema,
  AgenticAppV1Schema,
  SaasV1Schema,
  SourceProjectV1Schema,
]);
export type EngineeringArtifact = z.infer<typeof EngineeringArtifactSchema>;

export type EngineeringArtifactValidationResult =
  | { ok: true; spec: EngineeringArtifact }
  | { ok: false; errors: Record<string, string[]> };

const KIND_SCHEMAS: Record<string, z.ZodTypeAny> = {
  PromptSystem: PromptSystemV1Schema,
  SkillPack: SkillPackV1Schema,
  McpServerManifest: McpServerManifestV1Schema,
  ToolCollection: ToolCollectionV1Schema,
  RagSystem: RagSystemV1Schema,
  KnowledgeBase: KnowledgeBaseV1Schema,
  MultiAgentSystem: MultiAgentSystemV1Schema,
  EvaluationDataset: EvaluationDatasetV1Schema,
  Harness: HarnessV1Schema,
  Framework: FrameworkV1Schema,
  ApiPlatform: ApiPlatformV1Schema,
  Application: ApplicationV1Schema,
  AgenticApp: AgenticAppV1Schema,
  Saas: SaasV1Schema,
  SourceProject: SourceProjectV1Schema,
};

export function validateEngineeringArtifact(input: unknown): EngineeringArtifactValidationResult {
  const kind = (input as { kind?: unknown } | null)?.kind;
  if (typeof kind !== 'string' || !KIND_SCHEMAS[kind]) {
    return { ok: false, errors: { kind: [`kind de artefacto de ingeniería desconocido: ${String(kind)}`] } };
  }
  const parsed = KIND_SCHEMAS[kind].safeParse(input);
  if (parsed.success) {
    return { ok: true, spec: parsed.data as EngineeringArtifact };
  }
  const errors: Record<string, string[]> = {};
  for (const issue of parsed.error.issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : '(raíz)';
    (errors[key] ??= []).push(issue.message);
  }
  return { ok: false, errors };
}
