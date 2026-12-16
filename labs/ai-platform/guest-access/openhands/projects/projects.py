"""Private, bounded versioning for generated offline app projects."""
from hashlib import sha256
import json
from pathlib import Path
import re
import shutil
import tempfile

from artifact import parse

SLUG = re.compile(r"[a-z0-9][a-z0-9-]{0,47}\Z")
REV = re.compile(r"rev-([1-9][0-9]?)\Z")
MAX_PROJECTS = 12
MAX_REVISIONS = 12

def decode(raw):
    if type(raw) is not dict:
        raise ValueError("Invalid project request")
    op = raw.get("op")
    slug = raw.get("project")
    if type(slug) is not str or not SLUG.fullmatch(slug):
        raise ValueError("Project id must be letters, digits or hyphens")
    if op in ("create", "edit"):
        if set(raw) != {"op", "project", "base", "spec"}:
            raise ValueError("Invalid write fields")
        base = raw["base"]
        if type(base) is not int or not 0 <= base <= MAX_REVISIONS or (op == "create") != (base == 0):
            raise ValueError("Invalid base revision")
        return op, slug, base, parse(raw["spec"])
    if op in ("test", "show") and set(raw) == {"op", "project"}:
        return op, slug, None, None
    raise ValueError("Unknown operation")

def packet(folder, slug, rev, include_html):
    output = folder / "index.html"
    manifest = folder / "manifest.json"
    if any(p.is_symlink() or not p.is_file() for p in (output, manifest)):
        raise ValueError("Invalid artifact")
    if output.stat().st_size > 16384 or manifest.stat().st_size > 4096:
        raise ValueError("Artifact exceeds limit")
    data = output.read_bytes()
    meta = json.loads(manifest.read_bytes())
    passed = (meta.get("sha256") == sha256(data).hexdigest()
              and b"Content-Security-Policy" in data
              and b"connect-src 'none'" in data
              and b"localStorage" in data
              and 1 <= meta.get("items",0) <= 24
              and data.count(b'type="checkbox"') == meta["items"])
    if not passed:
        raise ValueError("Project artifact tests failed")
    result = {"project":slug,"revision":rev,"manifest":meta,
              "tests":["SHA-256","sin red","persistencia local presente","número de tareas"]}
    if include_html:
        result["html"] = data.decode()
    return result

def apply(command, root, build):
    """Call under the service's single write slot, not a generic filesystem tool."""
    op, slug, base, spec = command
    root = Path(root)
    if root.is_symlink() or not root.is_dir():
        raise ValueError("Private workspace missing")
    folder = root / slug
    if folder.is_symlink() or (folder.exists() and not folder.is_dir()):
        raise ValueError("Invalid project workspace")
    existing = [] if not folder.exists() else [
        int(REV.fullmatch(p.name).group(1)) for p in folder.iterdir()
        if REV.fullmatch(p.name) and not p.is_symlink() and p.is_dir()
    ]
    latest = max(existing, default=0)
    if op in ("show","test"):
        if not latest:
            raise ValueError("Project not found")
        return packet(folder / f"rev-{latest}",slug,latest,op=="show")
    if base != latest or latest >= MAX_REVISIONS:
        raise ValueError("Revision conflict or project limit reached")
    if not folder.exists():
        if sum(1 for p in root.iterdir() if p.is_dir() and SLUG.fullmatch(p.name)) >= MAX_PROJECTS:
            raise ValueError("Project quota reached")
        folder.mkdir(mode=0o700)
    stage = Path(tempfile.mkdtemp(prefix=".staging-",dir=folder))
    try:
        artifact = build(spec, stage)
        result = packet(artifact,slug,latest + 1,True)
        (artifact / "spec.json").write_text(json.dumps(spec,ensure_ascii=False),encoding="utf-8")
        artifact.rename(folder / f"rev-{latest+1}")
    finally:
        shutil.rmtree(stage)
    return result
