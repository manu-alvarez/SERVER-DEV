const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const cli = path.resolve(__dirname, '../dist/index.js');
const cleanEnv = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR };
const sdkModules = process.env.UIEP_ACCEPTANCE_REAL_SDK;
const tests = [ ['agent', 'Clasificar incidencias de prueba por prioridad', 0], ['multi-agent-system', 'Cooperación: `pruebas` y ${código}; ¡válido!', 4] ];

for (const [type, goal, specialistCount] of tests) {
  test(`exports ${type} with valid names and complete entrypoints`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uiep-export-'));
    t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
    const args = [cli, 'generate', goal, '--type', type, '--framework', 'openai-agents', '--output', dir];
    const report = execFileSync(process.execPath, args, {encoding:'utf8', env:cleanEnv});
    assert.match(report, /Design score:.*not an artifact build result/);
    assert.ok(report.includes(dir));
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    assert.match(pkg.name, /^[a-z0-9][a-z0-9-]*$/);
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.dependencies['@openai/agents'], '0.24.0');
    assert.ok(fs.existsSync(path.join(dir, 'src/index.ts')));
    const generated = fs.readFileSync(path.join(dir, 'src/agent.ts'), 'utf8');
    assert.ok(generated.includes(JSON.stringify(goal).slice(1,-1)));
    const ast = ts.createSourceFile('agent.ts', generated, ts.ScriptTarget.Latest, true);
    assert.equal(ast.parseDiagnostics.length, 0);
    const names = ast.statements.filter(ts.isVariableStatement).flatMap(stmt=>stmt.declarationList.declarations.map(decl=>decl.name.getText(ast)));
    assert.equal(new Set(names).size, names.length);
    assert.match(generated, new RegExp(`specialistCount = ${specialistCount}`));
    const previous = fs.readFileSync(path.join(dir,'src/agent.ts'),'utf8');
    const overwrite = spawnSync(process.execPath,args,{encoding:'utf8', env:cleanEnv});
    assert.notEqual(overwrite.status,0);
    assert.equal(fs.readFileSync(path.join(dir,'src/agent.ts'),'utf8'),previous);
    if (sdkModules) {
      // Point to separately installed, official SDK dependencies; no model credentials or mocks.
      fs.symlinkSync(path.resolve(sdkModules),path.join(dir,'node_modules'),'dir');
      execFileSync(process.execPath,[path.join(sdkModules,'typescript','bin','tsc'), '-p', path.join(dir,'tsconfig.json')], {stdio:'pipe', env:cleanEnv});
      const started = JSON.parse(execFileSync(process.execPath,[path.join(dir,'dist','index.js'),'--check'],{encoding:'utf8',env:cleanEnv}));
      assert.deepEqual(started,{agent:'Main Agent',specialistCount,ready:true,modelCalled:false});
      const missingKey=spawnSync(process.execPath,[path.join(dir,'dist','index.js'),'test request'],{encoding:'utf8',env:cleanEnv});
      assert.notEqual(missingKey.status,0);
      assert.match(missingKey.stderr,/OPENAI_API_KEY is required/);
    } else {
      t.diagnostic('Artifact SDK compilation skipped; set UIEP_ACCEPTANCE_REAL_SDK to an installed official SDK node_modules directory.');
    }
  });
}

test('CLI --json emits parseable JSON',()=>{
  const output=execFileSync(process.execPath,[cli,'generate','Classify synthetic tickets','--json'],{encoding:'utf8',env:cleanEnv});
  assert.ok(JSON.parse(output).verification);
});
