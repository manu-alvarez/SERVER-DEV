import { describe, expect, test } from 'vitest'
import { buildPreset, DraftRevision, generationErrors, nextStep, outcomeQuery, presetRefKind, selectableRefs } from '../src/lib/engineering-draft'

const api = { kind: 'ApiPlatform', id: 'real-api', name: 'API real', version: '2.0.0' }
const agent = { kind: 'Agent', id: 'real-agent', name: 'Agent real', version: '1.2.0' }
const application = { kind: 'Application', id: 'real-app', name: 'App real', version: '1.1.0' }
const tool = { kind: 'Tool', id: 'real-tool', name: 'Tool real', version: '1.0.0' }

describe('P8 guided engineering draft', () => {
  test('all 17 generable families have a real preset, with an explicit reference when required', () => {
    const types = ['agent','workflow','multi-agent-system','prompt-system','tool-collection','knowledge-base','rag-system','mcp-server','skill-pack','evaluation','harness','framework','api-platform','application','agentic-app','saas','source-project']
    const refs = [agent, api, application, tool]
    for (const type of types) {
      const kind = presetRefKind(type)
      const value = buildPreset(type, refs.find((ref) => ref.kind === kind))
      expect(value, type).not.toBeNull()
      expect(JSON.stringify(value)).not.toContain('REEMPLAZAR')
      if (kind) expect(buildPreset(type)).toBeNull()
    }
    expect(buildPreset('enterprise-architecture')).toBeNull()
  })
  test('source recipes are version-pinned and wrong type fails closed', () => {
    expect(buildPreset('source-project', api)).toEqual({ apiId: 'real-api', apiVersion: '2.0.0', version: '1.0.0' })
    expect(buildPreset('source-project', api, true)).toBeNull()
    expect(buildPreset('source-project', application, true)).toEqual({ target: 'browser-extension', applicationId: 'real-app', applicationVersion: '1.1.0', version: '1.0.0' })
  })
  test('unversioned reference recipes collapse duplicate IDs; source keeps versions', () => {
    const versions = [api, {...api, version: '10.0.0'}, {...api}]
    expect(selectableRefs(versions, 'ApiPlatform', false).map(v => v.version)).toEqual(['10.0.0'])
    expect(selectableRefs(versions, 'ApiPlatform', true)).toHaveLength(2)
  })
  test('draft revision rejects stale requests, even if source text later returns to its former value', () => {
    const revision = new DraftRevision()
    const pending = revision.snapshot()
    expect(revision.matches(pending)).toBe(true)
    revision.change(); revision.change()
    expect(revision.matches(pending)).toBe(false)
    expect(revision.matches(revision.snapshot())).toBe(true)
  })
  test('actual backend field errors are retained and generation identity is exact', () => {
    expect(generationErrors({ error: 'generation_failed', details: { 'skills.0.id': ['invalid'], name: ['required'] } })).toEqual({ 'skills.0.id': ['invalid'], name: ['required'] })
    expect(generationErrors({ error: 'server_error' })).toBeNull()
    expect(Object.fromEntries(new URLSearchParams(outcomeQuery({ store: 'engineering', artifactKind: 'SkillPack', id: 'real-skill', version: '1.3.2' }, 'gen-real')))).toEqual({ kind: 'SkillPack', id: 'real-skill', version: '1.3.2', generationId: 'gen-real' })
    expect(nextStep('output-harness', true)).toContain('No invoca agentes')
    expect(nextStep(undefined, false)).toContain('declarativo')
  })
})
