const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cli = path.resolve(__dirname, '../dist/index.js');
const python = process.env.UIEP_ACCEPTANCE_LANGGRAPH_PYTHON;
const cases = [['agent', 1], ['multi-agent-system', 5], ['workflow', 1]];
const goal = 'Clasificación: "incidencias", ${literal}; ¡válido!';

for (const [type, roles] of cases) {
  test(`LangGraph ${type} exports a bounded graph project`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uiep-langgraph-export-'));
    t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
    const cmd = [cli,'generate',goal,'--type',type,'--framework','langgraph','--output',dir];
    const report = execFileSync(process.execPath,cmd,{encoding:'utf8'});
    assert.match(report,/actual local preparation graph/);
    assert.match(report,/PYTHONPATH=src python -m uiep_graph --check/);
    const source = fs.readFileSync(path.join(dir,'src/uiep_graph/agent.py'),'utf8');
    assert.doesNotMatch(source,/Executed \$|Executed web-search|from langchain_core.tools import tool/);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir,'src/uiep_graph/manifest.json'),'utf8'));
    assert.equal(manifest.goal,goal);
    assert.equal(manifest.roles.length,roles);
    assert.equal(manifest.liveSupported,true);
    assert.match(fs.readFileSync(path.join(dir,'requirements.txt'),'utf8'),/langgraph==1\.3\.5/);
    if (!python) return t.diagnostic('Real LangGraph acceptance skipped; set UIEP_ACCEPTANCE_LANGGRAPH_PYTHON to a venv with official pinned requirements.');
    const env = {PATH:process.env.PATH,HOME:dir,PYTHONPATH:path.join(dir,'src'),LANGSMITH_TRACING:'false',LANGCHAIN_TRACING_V2:'false',PYTHONNOUSERSITE:'1'};
    const invoke = args => execFileSync(python,args,{encoding:'utf8',env,cwd:dir});
    invoke(['-c','import tomllib; x=tomllib.load(open("pyproject.toml","rb")); assert x["project"]["name"].startswith("uiep-"); import langchain_openai']);
    const verified = JSON.parse(invoke(['-m','uiep_graph','--check']));
    assert.equal(verified.status,'prepared'); assert.equal(verified.model_called,false); assert.equal(verified.roles.length,roles);
    assert.ok(verified.roles.every(x=>x.status==='prepared'));
    const prep=JSON.parse(invoke(['-m','uiep_graph','  synthetic request  ']));
    assert.equal(prep.request,'synthetic request'); assert.equal(prep.goal,goal); assert.equal(prep.status,'prepared'); assert.equal(prep.result,undefined);
    const bad=spawnSync(python,['-m','uiep_graph','   '],{encoding:'utf8',env,cwd:dir});
    assert.notEqual(bad.status,0); assert.match(bad.stderr,/1–32000/);
    const keyless=spawnSync(python,['-m','uiep_graph','--live','--allow-paid','--model','dummy','request'],{encoding:'utf8',env,cwd:dir});
    assert.notEqual(keyless.status,0); assert.match(keyless.stderr,/no model request made/);
    // Real LangGraph runner traverses role nodes with an explicitly synthetic test callable.
    const mock=JSON.parse(invoke(['-c',`from uiep_graph import run\nimport json\ncalls=[]\ndef fixture(system,human):\n calls.append([system,human])\n return 'fixture-output-'+str(len(calls))\nresult=run('test input',fixture)\nprint(json.dumps({'result':result,'calls':calls}))`]));
    assert.equal(mock.calls.length,roles); assert.equal(mock.result.status,'completed'); assert.equal(mock.result.result,`fixture-output-${roles}`);
    if(roles>1) assert.match(mock.calls[1][1],/fixture-output-1/);
  });
}
