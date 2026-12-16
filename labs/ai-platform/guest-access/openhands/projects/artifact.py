"""Render a bounded app specification without executing generated source."""
from base64 import b64encode
from hashlib import sha256
from html import escape
import json
from pathlib import Path
import tempfile

CSS = '''body{font:1rem system-ui;max-width:38rem;margin:3rem auto;padding:0 1rem;background:#111827;color:#f9fafb}h1{font-size:2rem}ul{padding:0;list-style:none}li{margin:.65rem 0}label{display:flex;align-items:center;gap:.75rem;padding:.8rem;background:#1f2937;border-radius:.5rem}input{width:1.2rem;height:1.2rem;accent-color:#5eead4}button{padding:.65rem}output{display:block;color:#a7f3d0;margin:1rem 0}'''
JS = '''"use strict";
const rows=Array.from(document.querySelectorAll("input[type=checkbox]"));
const counter=document.querySelector("output");
const key=document.body.dataset.key;
try{const saved=JSON.parse(localStorage.getItem(key)||"[]");if(Array.isArray(saved)){rows.forEach((v,i)=>{v.checked=saved[i]===true;});}}catch{}
function update(){counter.textContent=rows.filter(v=>v.checked).length+" / "+rows.length+" completadas";}
function persist(){update();try{localStorage.setItem(key,JSON.stringify(rows.map(v=>v.checked)));}catch{}}
rows.forEach(v=>v.addEventListener("change",persist));document.querySelector("button").addEventListener("click",()=>{rows.forEach(v=>{v.checked=false;});persist();});update();
'''

def text(value, limit):
    if type(value) is not str or not value.strip() or len(value) > limit or any(ord(c) < 32 for c in value):
        raise ValueError("Invalid text field")
    return value.strip()

def parse(raw):
    if type(raw) is not dict or set(raw) != {"title", "description", "items"}:
        raise ValueError("Invalid app schema")
    items = raw["items"]
    if type(items) is not list or not 1 <= len(items) <= 24:
        raise ValueError("Checklist requires 1–24 items")
    return {"title": text(raw["title"], 90), "description": text(raw["description"], 280),
            "items": [text(i, 140) for i in items]}

def csp_hash(value):
    return "sha256-" + b64encode(sha256(value.encode()).digest()).decode()

def generate(raw, artifact_root):
    spec = parse(raw)
    root = Path(artifact_root)
    if root.is_symlink() or not root.is_dir():
        raise ValueError("Expected a private artifact directory")
    folder = Path(tempfile.mkdtemp(prefix="app-", dir=root))
    name, description = escape(spec["title"]), escape(spec["description"])
    items = "".join(f'<li><label><input type="checkbox">{escape(item)}</label></li>' for item in spec["items"])
    policy = (f"default-src 'none'; script-src '{csp_hash(JS)}'; style-src '{csp_hash(CSS)}'; "
              "connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'")
    html = (f'<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
            f'<meta http-equiv="Content-Security-Policy" content="{policy}"><title>{name}</title><style>{CSS}</style>'
            f'<body data-key="central-ia-{folder.name}"><main><h1>{name}</h1><p>{description}</p>'
            f'<output aria-live="polite"></output><ul>{items}</ul><button type="button">Restablecer</button></main>'
            f'<script>{JS}</script></body></html>')
    data = html.encode("utf-8")
    (folder / "index.html").write_bytes(data)
    manifest = {"schema": 1, "type": "offline-checklist", "entry": "index.html",
                "sha256": sha256(data).hexdigest(), "items": len(spec["items"])}
    (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    return folder
