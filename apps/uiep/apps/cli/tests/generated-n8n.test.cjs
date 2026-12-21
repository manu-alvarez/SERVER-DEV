const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const cli = path.resolve(__dirname, '../dist/index.js');
const runtime = process.env.UIEP_ACCEPTANCE_N8N_RUNTIME;
const n8nNode = process.env.UIEP_ACCEPTANCE_N8N_NODE;

function runNode(node, items) {
  const result = vm.runInNewContext(`(function(){${node.parameters.jsCode}})()`, {$input:{all:()=>items}}, {timeout: 1000});
  return JSON.parse(JSON.stringify(result));
}

test('n8n export uses official Manual Trigger v1 + Code v2 and prepares a local review item', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'uiep-export-n8n-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const goal = 'Preparar incidencias: "comillas", \\ y ${literal}; {{expresión}} ¡válido!';
  const report = execFileSync(process.execPath,[cli,'generate',goal,'--type','workflow','--framework','n8n','--output',dir],{encoding:'utf8'});
  assert.match(report,/Executable local review workflow/);
  const file=path.join(dir,'workflow.json');
  const workflow=JSON.parse(fs.readFileSync(file,'utf8'));
  assert.equal(workflow.active,false);
  assert.equal(workflow.isArchived,false);
  assert.match(workflow.id,/^[0-9a-f]{16}$/);
  assert.equal(workflow.nodes.length,3);
  assert.equal(new Set(workflow.nodes.map(n=>n.id)).size,3);
  assert.deepEqual(workflow.nodes.map(n=>[n.type,n.typeVersion]),[['n8n-nodes-base.manualTrigger',1],['n8n-nodes-base.code',2],['n8n-nodes-base.code',2]]);
  assert.deepEqual(workflow.connections['Manual Trigger'].main,[[{node:'Validate Request',type:'main',index:0}]]);
  assert.deepEqual(workflow.connections['Validate Request'].main,[[{node:'Prepare Review Item',type:'main',index:0}]]);
  assert.ok(workflow.nodes.every(node=>!node.credentials));
  const input=runNode(workflow.nodes[1],[{json:{}},{json:{request:' synthetic input '}}]);
  assert.deepEqual(input,[{json:{request:goal}},{json:{request:'synthetic input'}}]);
  const output=runNode(workflow.nodes[2],input);
  assert.equal(output.length,2);
  assert.equal(output[0].json.goal,goal);
  assert.equal(output[1].json.request,'synthetic input');
  for(const item of output) {
    assert.equal(item.json.status,'requires_review');
    assert.equal(item.json.modelCalled,false);
    assert.equal(item.json.externalActionsExecuted,false);
    assert.deepEqual(item.json.connectedTools,[]);
  }
  assert.throws(()=>runNode(workflow.nodes[1],[{json:{request:'  '}}]),/1–32000/);
  assert.throws(()=>runNode(workflow.nodes[1],[]),/1 to 100/);
  assert.throws(()=>runNode(workflow.nodes[1],[{json:{request:42}}]),/1–32000/);
  if (!runtime || !n8nNode) return t.diagnostic('Official n8n Workflow constructor optional; set UIEP_ACCEPTANCE_N8N_RUNTIME and UIEP_ACCEPTANCE_N8N_NODE. Fixed-code local fixture passed.');
  const source=`const assert=require('node:assert/strict');const fs=require('node:fs');const {Workflow,MANUAL_TRIGGER_NODE_TYPE,CODE_NODE_TYPE}=require('n8n-workflow');const Manual=require('n8n-nodes-base/dist/nodes/ManualTrigger/ManualTrigger.node.js').ManualTrigger;const Code=require('n8n-nodes-base/dist/nodes/Code/Code.node.js').Code;const nodeTypes={getByNameAndVersion:(name,version)=>{const node=name===MANUAL_TRIGGER_NODE_TYPE?new Manual():name===CODE_NODE_TYPE?new Code():null;if(!node||![node.description.version].flat().includes(version))throw new Error('Unsupported node version');return node;}};const raw=JSON.parse(fs.readFileSync(process.argv[1]));const workflow=new Workflow({...raw,nodeTypes});assert.deepEqual(workflow.getChildNodes('Manual Trigger').sort(),['Prepare Review Item','Validate Request']);assert.equal(workflow.getNode('Validate Request').parameters.jsCode,raw.nodes[1].parameters.jsCode);assert.equal(workflow.getNode('Prepare Review Item').parameters.language,'javaScript');`;
  execFileSync(n8nNode,['-e',source,file],{cwd:runtime,env:{PATH:process.env.PATH,HOME:dir}});
});
