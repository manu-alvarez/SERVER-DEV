import type { ArtifactSummary, EngineeringOutcome, GenerationRecord, ProjectDocument, ProjectGraph, ProjectGraphReport, SpecSummary } from './api'
import { topoSortDraft } from './engineering'

export interface RegisteredReference { kind: string; id: string; version: string; name?: string; store: 'specs' | 'engineering' }
export const KIND_TYPES: Record<string, string> = {
  Agent:'agent', Workflow:'workflow', MultiAgentSystem:'multi-agent-system', PromptSystem:'prompt-system', ToolCollection:'tool-collection',
  KnowledgeBase:'knowledge-base', RagSystem:'rag-system', McpServerManifest:'mcp-server', SkillPack:'skill-pack', EvaluationDataset:'evaluation',
  Harness:'harness', Framework:'framework', ApiPlatform:'api-platform', Application:'application', AgenticApp:'agentic-app', Saas:'saas', SourceProject:'source-project',
}
export const referenceKey=(ref: Pick<RegisteredReference,'kind'|'id'|'version'>)=>`${ref.kind}/${ref.id}@${ref.version}`
const safeId=(value:string)=>/^[a-z0-9][a-z0-9-]{2,79}$/.test(value)
const safeVersion=(value:string)=>/^\d+\.\d+\.\d+$/.test(value)
export function readReference(params: URLSearchParams): { kind: string; id: string; version: string } | null {
  const kind=params.get('kind')??'', id=params.get('id')??'', version=params.get('version')??''
  if (!/^[A-Za-z][A-Za-z0-9]{1,39}$/.test(kind)||!safeId(id)||!safeVersion(version)) return null
  return {kind,id,version}
}
export function readGenerationId(params: URLSearchParams): string | null {
  const id=params.get('generationId')??''
  return /^gen-[a-z0-9-]{6,60}$/.test(id)?id:null
}
export function referenceQuery(ref: Pick<RegisteredReference,'kind'|'id'|'version'>, generationId?: string): string {
  const p=new URLSearchParams({kind:ref.kind,id:ref.id,version:ref.version})
  if(generationId)p.set('generationId',generationId)
  return '?'+p.toString()
}
export function allReferences(artifacts: ArtifactSummary[], specs: SpecSummary[]): RegisteredReference[] {
  return [...artifacts.map(a=>({...a,store:'engineering' as const})),...specs.map(a=>({...a,store:'specs' as const}))].filter(a=>safeId(a.id)&&safeVersion(a.version))
}
export function compareVersion(a:string,b:string):number {
  const aa=a.split('.').map(Number),bb=b.split('.').map(Number)
  return aa[0]-bb[0]||aa[1]-bb[1]||aa[2]-bb[2]
}
/** Composition currently resolves latest only; don't offer historical specRefs as if accepted. */
export function latestComposable(refs: RegisteredReference[]):RegisteredReference[]{
  const map=new Map<string,RegisteredReference>()
  for(const ref of refs){
    const key=ref.store==='specs'?`specs/${ref.id}`:`engineering/${ref.kind}/${ref.id}`
    const old=map.get(key)
    if(!old||compareVersion(ref.version,old.version)>0)map.set(key,ref)
  }
  return [...map.values()].filter(r=>!!KIND_TYPES[r.kind]).sort((a,b)=>referenceKey(a).localeCompare(referenceKey(b)))
}
export function toOutcomeRef(outcome:EngineeringOutcome):Pick<RegisteredReference,'kind'|'id'|'version'>|null{
  const kind=outcome.store==='specs'?outcome.specKind:outcome.artifactKind
  return kind?{kind,id:outcome.id,version:outcome.version}:null
}
export function generationHasExactRefs(record:GenerationRecord,refs:RegisteredReference[]):boolean{
  const keys=new Set(refs.map(r=>referenceKey(r)))
  return [record.outcome,...(record.extraOutcomes??[])].filter((o):o is EngineeringOutcome=>!!o).every(o=>{
    const ref=toOutcomeRef(o)
    return !!ref&&keys.has(referenceKey(ref))
  })
}
export function normalizeProjectGraph(doc:ProjectDocument, report:ProjectGraphReport, selected:{id:string;version:string}):ProjectGraph {
  if(doc.metadata.id!==selected.id||doc.metadata.version!==selected.version||report.id!==selected.id||report.artifacts!==doc.artifacts.length) throw Error('La versión solicitada del grafo no está disponible.')
  if(!report.internal.order||report.internal.cycles.length||report.internal.missing.length||!topoSortDraft(doc.artifacts).ok)throw Error('Grafo inválido o cíclico; no se ha dibujado.')
  return {artifacts:doc.artifacts,specRefs:report.specRefs.map(s=>({ ...s, artifact:{ref:s.artifact,type:doc.artifacts.find(a=>a.ref===s.artifact)?.type??''}, found:s.found&&s.kindMatch!==false&&s.versionMatch!==false }))}
}
