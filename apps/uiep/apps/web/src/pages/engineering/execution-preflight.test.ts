import { describe, expect, it } from 'vitest'
import { allowed, artifactFromQuery, artifactRef, behaviorEvidence, contractEndpoints, deployable, jsonObject, latestAgents, sandboxReady, validTimeout } from './execution-preflight'
import type { ArtifactSummary, ExecutionRecord, SandboxStatus, SpecSummary } from '../../lib/api'
const base = { kind: 'Harness', id: 'my-harness', version: '1.0.0', lifecycle: 'ready', name: 'Harness' } as ArtifactSummary
const run = (result: Record<string, unknown>): ExecutionRecord => ({ runId: 'run-1', kind: 'harness', artifact: base, invocationSummary: {}, status: 'succeeded', sandbox: {image:'test',mode:'local'}, limits:{timeoutMs:2000}, startedAt:'2026-12-21', result })
describe('P8 honest execution preflight', () => {
  it('pins artifact version from route and does not invent an incomplete ref', () => {
    expect(artifactFromQuery(new URLSearchParams('kind=Harness&id=my-harness&version=1.0.0'))).toBe(artifactRef(base))
    expect(artifactFromQuery(new URLSearchParams('kind=Harness&id=my-harness'))).toBe('')
  })
  it('requires configured and healthy sandbox and explicit permission', () => {
    expect(sandboxReady(null)).toBe(false)
    expect(sandboxReady({ configured: false, healthy: true } as SandboxStatus)).toBe(false)
    expect(sandboxReady({ configured: true, healthy: false } as SandboxStatus)).toBe(false)
    expect(sandboxReady({ configured: true, healthy: true } as SandboxStatus)).toBe(true)
    expect(allowed(null, 'executions:run')).toBe(false)
    expect(allowed(['engineering:read'], 'executions:run')).toBe(false)
  })
  it('validates timeout and JSON body without defaulting malformed input', () => {
    for (const v of ['', 'NaN', '1999', '300001', '2e3', '2000.5']) expect(validTimeout(v)).toBe(false)
    expect(validTimeout('2000')).toBe(true)
    expect(validTimeout('300000')).toBe(true)
    for (const v of ['', 'null', '[]', '1', '"x"', '{']) expect(jsonObject(v)).toBeNull()
    expect(jsonObject('{"x":2}')).toEqual({ x: 2 })
  })
  it('only accepts known deployment kind and lifecycle', () => {
    expect(deployable(base)).toBe(false)
    expect(deployable({ ...base, kind: 'AgenticApp', lifecycle: 'draft' })).toBe(false)
    expect(deployable({ ...base, kind: 'AgenticApp' })).toBe(true)
  })
  it('selects endpoints and latest agent only from actual records', () => {
    expect(contractEndpoints({ spec: { endpoints: [{id:'ep1',method:'POST',path:'/x'}, {id:'bad'}] } })).toEqual([{id:'ep1',method:'POST',path:'/x'}])
    const agent = { id: 'a', name: 'Agent', kind: 'Agent', apiVersion: '1', version: '1.2.0' } as SpecSummary
    expect(latestAgents([agent, { ...agent, version: '1.10.0' }, { ...agent, version: '1.3.0' }, { ...agent, kind: 'Workflow', id:'w' }])).toEqual([{ ...agent, version: '1.10.0' }])
  })
  it('requires actual non-empty coherent behavior record for pass', () => {
    const result = {body:{fixtures:[{passed:true}], passed:1, total:1}}
    expect(behaviorEvidence(null, base, 'run-1')).toBe('unverified')
    expect(behaviorEvidence(run(result), {...base, version:'2.0.0'}, 'run-1')).toBe('unverified')
    expect(behaviorEvidence(run(result), base, 'run-2')).toBe('unverified')
    expect(behaviorEvidence(run({body:{fixtures:[], passed:0,total:0}}), base,'run-1')).toBe('unverified')
    expect(behaviorEvidence(run({body:{fixtures:[{passed:true}], passed:0,total:1}}), base,'run-1')).toBe('unverified')
    expect(behaviorEvidence(run(result), base,'run-1')).toBe('pass')
    expect(behaviorEvidence(run({body:{fixtures:[{passed:false}], passed:0,total:1}}), base,'run-1')).toBe('fail')
    expect(behaviorEvidence({...run(result),status:'timeout'}, base,'run-1')).toBe('fail')
  })
  it('dataset needs explicit verdict with real case count', () => {
    const artifact = {...base,kind:'EvaluationDataset'}
    const r = {...run({body:{metrics:{cases:2,passed:1}, verdict:'pass'}}), artifact}
    expect(behaviorEvidence(r,artifact,'run-1')).toBe('pass')
    expect(behaviorEvidence({...r,result:{body:{metrics:{cases:2,passed:1}}}},artifact,'run-1')).toBe('unverified')
    expect(behaviorEvidence({...r,result:{body:{metrics:{cases:0,passed:0},verdict:'pass'}}},artifact,'run-1')).toBe('unverified')
  })
})
