const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cli = path.resolve(__dirname, '../dist/index.js');
const python = process.env.UIEP_ACCEPTANCE_CREWAI_PYTHON || 'python3';
const wheel = process.env.UIEP_ACCEPTANCE_CREWAI_WHEEL;

for (const [type, roles] of [['agent',1],['multi-agent-system',5],['workflow',1]]) {
  test(`CrewAI ${type}: portable preparation and official constructor contract`, t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uiep-crewai-'));
    t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
    const goal = 'Incidencias: "local", {literal}; ¡válido!';
    const report = execFileSync(process.execPath,[cli,'generate',goal,'--type',type,'--framework','crewai','--output',dir],{encoding:'utf8'});
    assert.match(report,/PYTHONPATH=src python -m uiep_crew --check/);
    const env = {PATH:process.env.PATH,HOME:dir,PYTHONPATH:path.join(dir,'src'),PYTHONNOUSERSITE:'1'};
    const invoke = args => execFileSync(python,args,{encoding:'utf8',env,cwd:dir});
    const manifest=JSON.parse(fs.readFileSync(path.join(dir,'src/uiep_crew/manifest.json'),'utf8'));
    assert.equal(manifest.goal,goal); assert.equal(manifest.roles.length,roles); assert.equal(manifest.crewSupported,true);
    const prepared=JSON.parse(invoke(['-m','uiep_crew','--check']));
    assert.equal(prepared.status,'prepared'); assert.equal(prepared.model_called,false);
    assert.equal(prepared.external_actions_executed,false); assert.deepEqual(prepared.connected_tools,[]);
    assert.equal(prepared.roles.length,roles); assert.equal(prepared.goal,goal); assert.equal(prepared.result,undefined);
    assert.equal(JSON.parse(invoke(['-m','uiep_crew','  synthetic {request}  '])).request,'synthetic {request}');
    for(const bad of ['   ','x'.repeat(32001)]){
      const result=spawnSync(python,['-m','uiep_crew',bad],{encoding:'utf8',env,cwd:dir});
      assert.notEqual(result.status,0); assert.match(result.stderr,/1–32000/);
    }
    invoke(['-c',`import ast, pathlib, tomllib
for file in pathlib.Path("src").rglob("*.py"): compile(file.read_text(), str(file), "exec")
project=tomllib.loads(pathlib.Path("pyproject.toml").read_text())
assert project["project"]["name"].startswith("uiep-")
assert project["project"]["optional-dependencies"]["crew"] == ["crewai==1.15.54"]
from uiep_crew.crew import build_crew
try: build_crew(None, "synthetic")
except ValueError as exc: assert "explicit CrewAI BaseLLM required" in str(exc)
else: raise AssertionError("unexpected implicit provider")`]);
    if (!wheel) return t.diagnostic('Official CrewAI wheel source check optional; set UIEP_ACCEPTANCE_CREWAI_WHEEL. Stdlib fixture passed; no SDK runtime certified.');
    const verified=invoke(['-c',`import ast, pathlib, sys, zipfile
def fields(tree, name):
    cls=next(x for x in tree.body if isinstance(x, ast.ClassDef) and x.name==name)
    return {x.target.id for x in cls.body if isinstance(x, ast.AnnAssign) and isinstance(x.target, ast.Name)}
with zipfile.ZipFile(sys.argv[1]) as z:
    metadata=next(n for n in z.namelist() if n.endswith(".dist-info/METADATA"))
    assert "Version: 1.15.54" in z.read(metadata).decode()
    def source(name): return ast.parse(z.read(name).decode())
    known={"Agent":fields(source("crewai/agent/core.py"),"Agent") | fields(source("crewai/agents/agent_builder/base_agent.py"),"BaseAgent"),"Task":fields(source("crewai/task.py"),"Task"),"Crew":fields(source("crewai/crew.py"),"Crew")}
    generated=ast.parse(pathlib.Path("src/uiep_crew/crew.py").read_text())
    seen=set()
    for call in ast.walk(generated):
        if isinstance(call,ast.Call) and isinstance(call.func,ast.Name) and call.func.id in known:
            seen.add(call.func.id)
            assert all(x.arg in known[call.func.id] for x in call.keywords), call.func.id
    assert seen==set(known)
    import_tree=source("crewai/__init__.py")
    assert all(any(isinstance(x,ast.ImportFrom) and any(a.name==name for a in x.names) for x in ast.walk(import_tree)) for name in ["Agent","Task","Crew","Process","BaseLLM"])
print("official CrewAI 1.15.54 constructor source contract matched; no SDK runtime import")`,wheel]);
    assert.match(verified,/official CrewAI 1.15.54 constructor source contract matched/);
  });
}

test('CrewAI unsupported entity remains preparation-only', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'uiep-crewai-scope-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const output=execFileSync(process.execPath,[cli,'generate','Example skill','--type','skill-pack','--framework','crewai','--output',dir],{encoding:'utf8'});
  assert.match(output,/Preparation only for skill-pack/);
  const manifest=JSON.parse(fs.readFileSync(path.join(dir,'src/uiep_crew/manifest.json'),'utf8'));
  assert.equal(manifest.crewSupported,false);
  const env={PATH:process.env.PATH,HOME:dir,PYTHONPATH:path.join(dir,'src'),PYTHONNOUSERSITE:'1'};
  const result=execFileSync(python,['-c',`from uiep_crew.crew import build_crew
from uiep_crew import prepare
assert prepare("fixture")["status"]=="prepared"
try: build_crew(object(),"fixture")
except ValueError as exc: assert "preparation only" in str(exc)
else: raise AssertionError("unsupported type constructed")
print("blocked")`],{env,cwd:dir,encoding:'utf8'});
  assert.equal(result.trim(),'blocked');
});
