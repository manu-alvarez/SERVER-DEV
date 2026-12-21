/** Fixed local-only extension source. Application metadata is separate data, never executable input. */
export const EXT_BOARD = `"use strict";
(function(root) {
  const LIMIT = 80, TEXT_LIMIT = 400, FILE_LIMIT = 128000;
  const fail = message => { throw new Error(message); };
  function text(value) {
    if (typeof value !== "string" || !value.trim() || value.length > TEXT_LIMIT) fail("Escribe entre 1 y 400 caracteres.");
    return value.trim();
  }
  function validate(value) {
    if (!value || Object.getPrototypeOf(value) !== Object.prototype || value.version !== 1 || !Array.isArray(value.items) || value.items.length > LIMIT) fail("Formato de tablero no válido.");
    const seen = new Set();
    return { version: 1, items: value.items.map(item => {
      if (!item || Object.getPrototypeOf(item) !== Object.prototype || typeof item.id !== "string" || !/^[a-zA-Z0-9-]{1,64}$/.test(item.id) || typeof item.done !== "boolean" || seen.has(item.id)) fail("Tarea inválida o duplicada.");
      seen.add(item.id); return { id: item.id, text: text(item.text), done: item.done };
    }) };
  }
  function add(board, id, value) { return validate({version: 1, items: [...validate(board).items, {id, text: text(value), done: false}]}); }
  function edit(board,id,value) { let found=false; const items=validate(board).items.map(item => item.id===id ? (found=true,{...item,text:text(value)}) : item); if (!found) fail("No existe la tarea."); return validate({version:1,items}); }
  function toggle(board,id) { let found=false; const items=validate(board).items.map(item => item.id===id ? (found=true,{...item,done:!item.done}) : item); if (!found) fail("No existe la tarea."); return validate({version:1,items}); }
  function remove(board,id) { const items=validate(board).items; if (!items.some(item=>item.id===id)) fail("No existe la tarea."); return {version:1,items:items.filter(item=>item.id!==id)}; }
  function merge(board,raw) {
    if (typeof raw !== "string" || new TextEncoder().encode(raw).length > FILE_LIMIT) fail("Archivo demasiado grande.");
    const current=validate(board), incoming=validate(JSON.parse(raw));
    const existing=new Map(current.items.map(item=>[item.id,item]));
    for (const item of incoming.items) {
      const known=existing.get(item.id);
      if (known && (known.text!==item.text || known.done!==item.done)) fail("IDs en conflicto; no se ha cambiado el tablero.");
      if (!known) existing.set(item.id,item);
    }
    return validate({version:1,items:[...existing.values()]});
  }
  const api=Object.freeze({LIMIT,TEXT_LIMIT,FILE_LIMIT,validate,add,edit,toggle,remove,merge});
  if (typeof module !== "undefined" && module.exports) module.exports=api;
  else root.UIEP_BOARD=api;
})(globalThis);
`;
export const EXT_HTML = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Tablero local</title><link rel="stylesheet" href="popup.css"></head>
<body><main><header><span class="tag">UIEP · EXTENSIÓN LOCAL</span><h1 id="title">Tablero</h1><p id="subtitle"></p></header>
<form id="create"><label for="new">Nueva tarea o nota</label><textarea id="new" maxlength="400" rows="2" required></textarea><button type="submit">Añadir</button></form>
<p id="status" role="status" aria-live="polite"></p><p id="count"></p><ul id="items" aria-label="Tareas"></ul>
<footer><button id="export" type="button">Exportar JSON</button><button id="import" type="button">Importar JSON</button><input id="file" type="file" accept=".json,application/json" hidden><p>Solo almacenamiento local. Sin acceso a páginas ni red.</p></footer></main>
<script src="identity.js"></script><script src="board.js"></script><script src="popup.js"></script></body></html>
`;
export const EXT_CSS = `*{box-sizing:border-box}body{margin:0;width:360px;max-width:100vw;min-height:320px;background:#0a1020;color:#e5eaf7;font:14px system-ui,sans-serif}main{padding:16px}header{padding-bottom:12px;border-bottom:1px solid #293650}h1{font-size:21px;margin:6px 0;overflow-wrap:anywhere}p{margin:8px 0;overflow-wrap:anywhere}.tag{color:#69d7f0;font-weight:700;font-size:11px;letter-spacing:.07em}form{display:grid;gap:7px;margin:14px 0}textarea{width:100%;background:#151e33;color:#fff;border:1px solid #526082;border-radius:8px;padding:8px;resize:vertical;font:inherit}button{background:#223550;color:#fff;border:1px solid #52759e;border-radius:6px;padding:7px;cursor:pointer;font:inherit}form button{background:#155a89}button:focus-visible,textarea:focus-visible{outline:2px solid #70ddff;outline-offset:2px}button:disabled{opacity:.5;cursor:default}#status{color:#8edbff;min-height:20px}#count{color:#a3b6d5}ul{list-style:none;padding:0;max-height:340px;overflow:auto}li{padding:9px;margin:6px 0;border:1px solid #344260;border-radius:8px;background:#111a2c;display:grid;gap:6px}li p{white-space:pre-wrap;overflow-wrap:anywhere}li[data-done="true"] p{text-decoration:line-through;color:#a8b6c8}.actions{display:flex;gap:5px;flex-wrap:wrap}footer{display:flex;gap:8px;flex-wrap:wrap;border-top:1px solid #293650;padding-top:12px}footer p{font-size:12px;color:#a8b6c8;width:100%}`;
export const EXT_POPUP = `"use strict";
const B=globalThis.UIEP_BOARD, identity=globalThis.UIEP_IDENTITY;
const storage=(globalThis.browser || globalThis.chrome)?.storage?.local;
const key="uiep-local-board-v1";
const el=id=>document.getElementById(id);
let board={version:1,items:[]}, busy=true, loaded=false;
const status=message=>{el("status").textContent=message;};
function button(label,fn) {const b=document.createElement("button");b.type="button";b.textContent=label;b.disabled=busy||!loaded;b.addEventListener("click",fn);return b;}
function updateControls(){for(const b of document.querySelectorAll("button"))b.disabled=busy||!loaded;el("new").disabled=busy||!loaded;}
function render(){
  el("count").textContent=board.items.filter(x=>x.done).length+" completadas · "+board.items.length+" / "+B.LIMIT;
  el("items").replaceChildren();
  for(const item of board.items){
    const li=document.createElement("li");li.dataset.done=String(item.done);
    const p=document.createElement("p");p.textContent=item.text;li.append(p);
    const actions=document.createElement("div");actions.className="actions";
    actions.append(button(item.done?"Reabrir":"Completar",()=>change(current=>B.toggle(current,item.id))),
      button("Editar",()=>{const value=window.prompt("Editar tarea",item.text);if(value!==null)change(current=>B.edit(current,item.id,value));}),
      button("Borrar",()=>{if(window.confirm("¿Borrar esta tarea?"))change(current=>B.remove(current,item.id));}));
    li.append(actions);el("items").append(li);
  }
  updateControls();
}
async function change(mutator){
  if(busy||!loaded)return false;busy=true;updateControls();
  try{
    // Re-read storage before action; do not overwrite a stale snapshot blindly.
    const raw=(await storage.get(key))[key];
    const current=raw===undefined?{version:1,items:[]}:B.validate(raw);
    const next=mutator(current);await storage.set({[key]:next});
    board=next;status("Guardado localmente.");return true;
  }catch(error){status(error?.message||"No se pudo guardar.");return false;}
  finally{busy=false;render();}
}
el("title").textContent=identity.name;el("subtitle").textContent="Tablero personal generado desde "+identity.source;
el("create").addEventListener("submit",event=>{event.preventDefault();const input=el("new");if(!busy&&loaded){const value=input.value;change(current=>{const next=B.add(current,crypto.randomUUID(),value);return next;}).then(saved=>{if(saved)input.value="";});}});
el("export").addEventListener("click",()=>{
  if(!loaded||busy)return;
  const blob=new Blob([JSON.stringify(board,null,2)],{type:"application/json"}),url=URL.createObjectURL(blob);
  const a=document.createElement("a");a.href=url;a.download="uiep-tablero.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
  status("Exportación local solicitada.");
});
el("import").addEventListener("click",()=>el("file").click());
el("file").addEventListener("change",async()=>{
  const file=el("file").files?.[0];el("file").value="";
  if(!file||busy||!loaded)return;
  if(file.size>B.FILE_LIMIT){status("Archivo demasiado grande.");return;}
  try{const content=await file.text();await change(current=>B.merge(current,content));}catch(error){status(error?.message||"No se pudo importar.");}
});
(async()=>{try{if(!storage)throw new Error("Abre esta página como extensión instalada temporalmente, no como archivo HTML.");const raw=(await storage.get(key))[key];if(raw!==undefined)board=B.validate(raw);loaded=true;status("Listo.");}catch(error){status(error?.message||"No se pudo leer el almacenamiento.");}finally{busy=false;render();}})();
`;
export const EXT_TEST = `"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const B=require("../chromium/board.js");
test("CRUD, merge and strict validation",()=>{
 const empty={version:1,items:[]},one=B.add(empty,"a","<img src=x onerror=alert(1)>"),two=B.toggle(one,"a");
 assert.equal(one.items[0].done,false);assert.equal(two.items[0].done,true);
 const edited=B.edit(two,"a","edited");assert.equal(edited.items[0].text,"edited");
 assert.equal(B.remove(edited,"a").items.length,0);
 assert.deepEqual(B.merge(edited,JSON.stringify(edited)),edited);
 assert.throws(()=>B.merge(edited,JSON.stringify(one)),/conflicto/);
 assert.throws(()=>B.validate({version:1,items:[one.items[0],one.items[0]]}),/duplicada/);
 assert.throws(()=>B.validate({version:1,items:[{id:12,text:"x",done:false}]}),/inválida/);
 assert.throws(()=>B.add(empty,"x","x".repeat(401)),/400/);
 assert.throws(()=>B.merge(empty,"x".repeat(B.FILE_LIMIT+1)),/grande/);
 assert.throws(()=>B.validate({version:1,items:Array(81).fill({id:"a",text:"x",done:false})}),/Formato/);
});
test("both manifests only request local storage and files exist",()=>{
 for(const browser of ["chromium","firefox"]){
  const dir=path.join(__dirname,"..",browser),manifest=JSON.parse(fs.readFileSync(path.join(dir,"manifest.json")));
  assert.equal(manifest.manifest_version,3);assert.deepEqual(manifest.permissions,["storage"]);
  for(const forbidden of ["host_permissions","content_scripts","background","optional_permissions","web_accessible_resources"])assert.equal(manifest[forbidden],undefined);
  assert.equal(manifest.action.default_popup,"popup.html");
  for(const file of ["popup.html","popup.css","board.js","popup.js","identity.js"])assert.ok(fs.existsSync(path.join(dir,file)));
  assert.match(manifest.content_security_policy.extension_pages,/connect-src 'none'/);
 }
 const firefox=JSON.parse(fs.readFileSync(path.join(__dirname,"../firefox/manifest.json")));
 assert.deepEqual(firefox.browser_specific_settings.gecko.data_collection_permissions.required,["none"]);
});
`;
