import assert from 'node:assert/strict';
import { test } from 'node:test';
import { promises as fs } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import './helpers/test-env';
import { validateEngineeringArtifact } from '@uiep/agent-spec';
import { runGeneration, validateGeneration } from '../services/engineering-generator.service';
import { buildArtifactExport, bundleToZip } from '../services/engineering-export.service';
import { crc32 } from '../services/zip.service';

function readZip(buf: Buffer): Map<string, string> {
  const files = new Map<string,string>(); let at=0;
  while(buf.readUInt32LE(at)===0x04034b50) {
    const size=buf.readUInt32LE(at+18), nameSize=buf.readUInt16LE(at+26);
    const start=at+30+nameSize+buf.readUInt16LE(at+28);
    const name=buf.subarray(at+30,at+30+nameSize).toString('utf8');
    const data=buf.subarray(start,start+size);
    assert.equal(crc32(data),buf.readUInt32LE(at+14)); assert.ok(!files.has(name)); files.set(name,data.toString('utf8')); at=start+size;
  }
  assert.equal(buf.readUInt32LE(at),0x02014b50); return files;
}
test('SourceProject MV3 ZIP derives real Application and runs its generated local tests', async () => {
  const app = await runGeneration('application', { id:'board-fixture',name:'Tablero <img src=x onerror=alert(1)>',entryModule:'ui',modules:[{ref:'ui',kind:'frontend'}],runtime:'static-www' });
  assert.equal(app.ok,true,JSON.stringify(app));
  const spec={target:'browser-extension',applicationId:'board-fixture',applicationVersion:'1.0.0'};
  assert.equal((await validateGeneration('source-project',spec)).ok,true);
  const generated=await runGeneration('source-project',spec);
  assert.equal(generated.ok,true,JSON.stringify(generated)); if(!generated.ok)return;
  assert.equal((await runGeneration('source-project',spec)).ok,true);
  const exported=await buildArtifactExport('SourceProject',generated.outcome.id);
  assert.equal(exported.ok,true); if(!exported.ok)return;
  const zip=bundleToZip(exported); assert.deepEqual(zip,bundleToZip(exported));
  const files=readZip(zip), prefix='codigo/ext-board-fixture@1.0.0/';
  const project=Object.entries(exported.bundle.documents).find(([,doc])=>(doc as {kind?:string}).kind==='SourceProject')?.[1];
  assert.ok(project); assert.equal(validateEngineeringArtifact(project).ok,true);
  const bad=structuredClone(project) as {spec:{from:{kind:string}}};bad.spec.from.kind='ApiPlatform';assert.equal(validateEngineeringArtifact(bad).ok,false);
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'uiep-mv3-fixture-'));
  try{
    for(const [name,content] of files)if(name.startsWith(prefix)){const dest=path.join(dir,name.slice(prefix.length));await fs.mkdir(path.dirname(dest),{recursive:true});await fs.writeFile(dest,content);}
    for(const browser of ['chromium','firefox']) {
      const manifest=JSON.parse(await fs.readFile(path.join(dir,browser,'manifest.json'),'utf8'));
      assert.deepEqual(manifest.permissions,['storage']);assert.equal(manifest.content_security_policy.extension_pages.includes("connect-src 'none'"),true);
      for(const src of ['board.js','popup.js','identity.js']){
        const result=spawnSync(process.execPath,['--check',browser+'/'+src],{cwd:dir,encoding:'utf8'});assert.equal(result.status,0,result.stderr);
      }
    }
    const result=spawnSync(process.execPath,['--test','test/extension.test.js'],{cwd:dir,encoding:'utf8'});
    assert.equal(result.status,0,result.stdout+result.stderr);
    const target=process.env.UIEP_ACCEPTANCE_EXTENSION_OUTPUT;
    if(target)await fs.cp(dir,target,{recursive:true,errorOnExist:true,force:false});
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('MV3 SourceProject rejects missing/mixed sources and invalid manifest versions', async()=>{
 for(const bad of [
   {target:'browser-extension',applicationId:'missing-app'},
   {target:'browser-extension',applicationId:'board-fixture',apiId:'mixed-api'},
   {target:'browser-extension',applicationId:'board-fixture',version:'01.0.0'},
   {target:'browser-extension',applicationId:'board-fixture',version:'65536.0.0'},
   {target:'browser-extension',applicationId:'board-fixture',version:'0.0.0'},
 ]){
   assert.equal((await validateGeneration('source-project',bad)).ok,false);
   assert.equal((await runGeneration('source-project',bad)).ok,false);
 }
});
