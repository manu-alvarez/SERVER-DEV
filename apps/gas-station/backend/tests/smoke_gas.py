import os
import secrets
from tempfile import TemporaryDirectory
from pathlib import Path
import shutil
import sys
from fastapi.testclient import TestClient

os.environ["AUTH_ENABLED"] = "true"
os.environ["NEWTON_JWT_SECRET"] = secrets.token_hex(32)
source = Path(__file__).with_name("main.py")
if not source.exists():
    source = Path(__file__).resolve().parents[1] / "main.py"
sandbox = TemporaryDirectory(prefix="gas-station-smoke-")
shutil.copyfile(source, Path(sandbox.name) / "main.py")
sys.path.insert(0, sandbox.name)
import main

with TestClient(main.app, raise_server_exceptions=False) as c:
    assert c.get("/health").json()["db"] == "ok"
    assert c.get("/api/auth/me").status_code == 401
    pin = secrets.token_hex(8)
    db = main.get_db()
    db.execute("INSERT INTO users (id,name,pin,role) VALUES (?,?,?,?)", ("recovery-smoke", "Recuperación ficticia", main.hash_pin(pin), "encargado"))
    db.commit()
    login = c.post("/api/auth/login", json={"name":"Recuperación ficticia","pin":pin})
    assert login.status_code == 200
    c.headers["Authorization"] = "Bearer " + login.json()["token"]
    assert c.get("/api/auth/me").json()["id"] == "recovery-smoke"
    assert c.get("/api/checklists/entries", params={"date":"2026-12-08","phase":"apertura"}).json() == []
    template = c.post("/api/checklists/templates", json={"phase":"apertura","task_name":"Tarea ficticia"})
    assert template.is_success
    tid = template.json()["id"]
    other = c.post("/api/checklists/templates", json={"phase":"apertura","task_name":"Otra tarea ficticia","order_index":1})
    assert other.is_success
    assert c.put(f"/api/checklists/templates/{tid}", json={"phase":"apertura","task_name":"Tarea editada","order_index":0}).json()["task_name"] == "Tarea editada"
    assert c.put(f"/api/checklists/templates/{tid}/move", json={"direction":"down"}).json()["ok"]
    assert c.get("/api/checklists/templates").json()[1]["id"] == tid
    db.execute("INSERT INTO checklist_entries(id,template_id,user_id,date,phase) VALUES (?,?,?,?,?)", ("recovery-entry",tid,"recovery-smoke","2026-12-08","apertura"))
    db.commit()
    assert c.put("/api/checklists/entries/recovery-entry",json={"completed":1}).json()["ok"]
    assert c.get("/api/checklists/entries",params={"date":"2026-12-08","phase":"apertura"}).json()[0]["completed"] == 1
    product = c.post("/api/products",json={"name":"Producto ficticio"}).json()
    batch = {"product_id": product["id"], "expiry_date":"2027-01-01","quantity":1}
    batch_id = c.post("/api/products/batches",json=batch).json()["id"]
    batch["quantity"] = 2
    assert c.put(f"/api/products/batches/{batch_id}",json=batch).json()["quantity"] == 2
    shift = {"date":"2026-12-08","start_time":"08:00","end_time":"14:00"}
    shift_id = c.post("/api/timesheet",json=shift).json()["id"]
    shift["end_time"] = "15:00"
    assert c.put(f"/api/timesheet/{shift_id}",json=shift).json()["total_hours"] == 7
    inc = c.post("/api/incidents",json={"description":"Incidencia ficticia"})
    assert inc.status_code == 200
    updated = c.put("/api/incidents/"+inc.json()["id"],json={"description":"Prueba resuelta","status":"resuelta"})
    assert updated.status_code==200, f"Editar incidencia: esperado 200, obtenido {updated.status_code}"
    assert updated.json()["status"] == "resuelta"
    assert c.get("/api/incidents").json()[0]["description"] == "Prueba resuelta"
print("OK: SQLite, login con PIN, rechazo sin sesión, checklists, lotes, turnos e incidencias: ediciones persistidas")
