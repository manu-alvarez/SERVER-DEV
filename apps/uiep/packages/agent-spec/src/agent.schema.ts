import { z } from 'zod';
import { ApiVersionSchema, EntityIdSchema, MetadataSchema, ToolRefSchema } from './common.schema';

export const MemoryStrategySchema = z.enum([
  'none',
  'working',
  'episodic',
  'semantic',
  'procedural',
  'shared',
  'graph',
  'hybrid',
]);

export const OrchestrationModeSchema = z.enum(['single-agent', 'supervised-team', 'workflow']);

/** AgentSpec v1 — documento declarativo, versionado e independiente de framework.
 *  Describe QUÉ es el agente; los adaptadores (runtime nativo, LangGraph, CrewAI,
 *  externos) deciden CÓMO se ejecuta. `model.profile` es una referencia a un
 *  ModelProfile (Model Gateway, Fase 2) — nunca un modelo concreto incrustado. */
export const AgentSpecV1Schema = z.object({
  apiVersion: ApiVersionSchema,
  /** Literal pinado: un documento AgentSpec ES kind 'Agent' (SpecKindSchema
   *  describe el universo de kinds, cada esquema exige el suyo). */
  kind: z.literal('Agent'),
  metadata: MetadataSchema,
  spec: z
    .object({
      identity: z.object({
        role: z.string().min(1).max(80),
        objective: z.string().min(1).max(2000),
      }),
      model: z.object({
        profile: z.string().min(1).max(80),
      }),
      instructions: z.object({
        system: z.string().min(1).max(20000),
      }),
      capabilities: z.array(z.string().min(1).max(64)).max(32).default([]),
      tools: z.array(ToolRefSchema).max(64).default([]),
      memory: z
        .object({
          enabled: z.boolean().default(false),
          strategy: MemoryStrategySchema.default('none'),
        })
        .default({ enabled: false, strategy: 'none' }),
      orchestration: z
        .object({
          mode: OrchestrationModeSchema.default('single-agent'),
          maxIterations: z.number().int().min(1).max(200).default(8),
          /** One-level, explicit supervised text handoffs. No dynamic delegation. */
          team: z.object({
            handoffs: z.array(z.object({
              agentSpecId: EntityIdSchema,
              task: z.string().min(1).max(2000),
              includeUserInput: z.boolean().default(false),
            }).strict()).min(1).max(4),
            maxDelegations: z.number().int().min(1).max(4).default(2),
            maxDepth: z.literal(1).default(1),
            maxChildTurns: z.literal(1).default(1),
            childOutputTokens: z.number().int().min(16).max(1024).default(256),
            supervisorOutputTokens: z.number().int().min(16).max(1024).default(256),
            maxTotalOutputTokens: z.number().int().min(32).max(4096).default(1024),
            maxTotalInputChars: z.number().int().min(512).max(100000).default(24000),
            maxReportChars: z.number().int().min(128).max(16000).default(4000),
          }).strict().optional(),
        })
        .default({ mode: 'single-agent', maxIterations: 8 }),
      security: z
        .object({
          approvalRequired: z.array(z.string().min(1)).default([]),
        })
        .default({ approvalRequired: [] }),
      evaluation: z
        .object({
          testSuite: z.string().max(120).optional(),
        })
        .default({}),
    })
    .default({
      identity: { role: 'assistant', objective: 'Assist the user' },
      model: { profile: 'default' },
      instructions: { system: 'You are a helpful assistant.' },
    }),
});

export type AgentSpecV1 = z.infer<typeof AgentSpecV1Schema>;
export type AgentSpecMetadata = z.infer<typeof MetadataSchema>;
