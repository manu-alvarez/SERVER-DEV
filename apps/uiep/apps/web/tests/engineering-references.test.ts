import { afterEach, describe, expect, test, vi } from 'vitest'
import { api, type ArtifactSummary, type GenerationRecord, type ProjectDocument, type ProjectGraphReport, type SpecSummary } from '../src/lib/api'
import { allReferences, generationHasExactRefs, latestComposable, normalizeProjectGraph, readGenerationId, readReference, referenceKey, referenceQuery } from '../src/lib/engineering-references'
import { graphToView } from '../src/lib/engineering'

const artifacts: ArtifactSummary[] = [
  {kind:'PromptSystem',id:'prompt-one',name:'First',version:'1.2.0',lifecycle:'generated'},
  {kind:'PromptSystem',id:'prompt-one',name:'Second',version:'1.10.0',lifecycle:'generated'},
]
const specs: SpecSummary[] = [
  {kind:'Agent',id:'agent-one',name:'Old',version:'1.0.0',apiVersion:'uiep.io/v1'},
  {kind:'Agent',id:'agent-one',name:'New',version:'2.0.0',apiVersion:'uiep.io/v1'},
]
describe('versioned engineering references',()=>{
  test('deep links preserve exact version and record; invalid references fail closed',()=>{
    const ref=artifacts[0],gen='gen-abc12345-abcdef'
    const params=new URLSearchParams(referenceQuery(ref,gen))
    expect(readReference(params)).toEqual({kind:'PromptSystem',id:'prompt-one',version:'1.2.0'})
    expect(readGenerationId(params)).toBe(gen)
    expect(readReference(new URLSearchParams('kind=PromptSystem&id=../a&version=1.0.0'))).toBeNull()
    expect(readReference(new URLSearchParams('kind=Agent&id=agent-one'))).toBeNull()
  })
  test('all export/registry versions retained; only actual latest for composition',()=>{
    const all=allReferences(artifacts,specs)
    expect(all).toHaveLength(4)
    expect(latestComposable(all).map(referenceKey)).toEqual(['Agent/agent-one@2.0.0','PromptSystem/prompt-one@1.10.0'])
    expect(latestComposable(all).find(r=>r.version==='1.2.0')).toBeUndefined()
  })
  test('generation fallback rejected when exact spec is absent',()=>{
    const record:GenerationRecord={id:'gen-abc12345-abcdef',type:'agent',status:'succeeded',startedAt:'',durationMs:0,inputHash:'hash',outcome:{store:'specs',specKind:'Agent',id:'agent-one',version:'1.0.0'}}
    expect(generationHasExactRefs(record,allReferences(artifacts,specs))).toBe(true)
    expect(generationHasExactRefs(record,allReferences(artifacts,[specs[1]]))).toBe(false)
  })
  test('actual graph report count and ref strings normalized with version mismatch red',()=>{
    const doc:ProjectDocument={metadata:{id:'proj-one',name:'Project',version:'1.0.0'},artifacts:[{ref:'first',type:'agent',dependencies:[]},{ref:'second',type:'prompt-system',dependencies:[{ref:'first'}]}]}
    const report:ProjectGraphReport={id:'proj-one',artifacts:2,internal:{missing:[],cycles:[],order:['first','second'],compatIssues:[]},specRefs:[{artifact:'first',ref:'agent-one',expectedKind:'Agent',found:true,kindMatch:true,versionMatch:false,registeredVersion:'2.0.0'}],ok:true}
    const graph=normalizeProjectGraph(doc,report,{id:'proj-one',version:'1.0.0'})
    expect(graphToView(graph).nodes.find(n=>n.id==='first')?.found).toBe(false)
    expect(graphToView(graph).edges).toContainEqual({from:'first',to:'second'})
    expect(()=>normalizeProjectGraph(doc,report,{id:'proj-one',version:'0.0.1'})).toThrow(/versión/)
    expect(()=>normalizeProjectGraph(doc,{...report,internal:{...report.internal,cycles:[['first','second']],order:null}},{id:'proj-one',version:'1.0.0'})).toThrow(/cíclico/)
  })
})
describe('version-specific BFF client',()=>{
  afterEach(()=>vi.unstubAllGlobals())
  test('GET/export and quality/run forward exact version rather than latest',async()=>{
    const fetch=vi.fn(async(_input:RequestInfo|URL,_init?:RequestInit)=>new Response('{}',{status:200,headers:{'content-type':'application/json'}}))
    vi.stubGlobal('fetch',fetch)
    await api.eng.artifact('PromptSystem','prompt-one','1.2.0')
    await api.eng.exportArtifact('PromptSystem','prompt-one',true,'1.2.0')
    await api.eng.exportProject('proj-one',true,'1.0.0')
    await api.eng.run('harness','harness-one',{x:1},'1.2.0')
    await api.eng.quality('Harness','harness-one',undefined,'1.2.0')
    expect(fetch.mock.calls.map(c=>c[0])).toEqual([
      '/_uiep/api/console/engineering/artifacts/PromptSystem/prompt-one?version=1.2.0',
      '/_uiep/api/console/engineering/artifacts/PromptSystem/prompt-one/export?format=zip&version=1.2.0',
      '/_uiep/api/console/engineering/projects/proj-one/export?format=zip&version=1.0.0',
      '/_uiep/api/console/engineering/harness/harness-one/runs',
      '/_uiep/api/console/engineering/quality/Harness/harness-one',
    ])
    expect(JSON.parse((fetch.mock.calls[3] as unknown as [string,RequestInit])[1].body as string)).toEqual({invocation:{x:1},version:'1.2.0'})
    expect(JSON.parse((fetch.mock.calls[4] as unknown as [string,RequestInit])[1].body as string)).toEqual({version:'1.2.0'})
    await api.eng.run('harness','harness-one',{})
    expect(JSON.parse((fetch.mock.calls[5] as unknown as [string,RequestInit])[1].body as string)).toEqual({invocation:{}})
  })
})
