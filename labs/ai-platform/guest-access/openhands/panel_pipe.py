"""
title: OpenHands · Crear checklist
version: 0.1.0
description: Genera un checklist HTML offline. Escribe el título en la primera línea y una tarea por línea.
"""
import http.client
import json
from pydantic import BaseModel

class Pipe:
    class Valves(BaseModel):
        approved_users: str = ""
        owner_uid: str = ""
        bridge_token: str = ""

    def __init__(self):
        self.valves = self.Valves()

    def pipe(self, body: dict, __user__: dict = None) -> str:
        uid = self.valves.owner_uid
        token = self.valves.bridge_token
        if not uid or (__user__ or {}).get("id") not in self.valves.approved_users.split(",") or len(token) < 32:
            return "Esta herramienta no está habilitada para esta cuenta."
        if body.get("files") or body.get("tool_ids"):
            return "Usa solo una especificación de checklist sin adjuntos ni otras herramientas."
        messages = body.get("messages") or []
        last = messages[-1] if messages else {}
        spec = last.get("content") if last.get("role") == "user" else None
        if isinstance(spec, list) and spec and all(isinstance(part, dict) and part.get("type") in {"text", "input_text"} and isinstance(part.get("text"), str) for part in spec):
            spec = "\n".join(part["text"] for part in spec)
        if not isinstance(spec,str) or len(spec.encode()) > 12000:
            return "Envía un JSON con title, description e items."
        try:
            if spec.lstrip().startswith("{"):
                spec = json.loads(spec)
            else:
                lines = [line.strip() for line in spec.splitlines() if line.strip()]
                if len(lines) < 2:
                    raise ValueError
                items = [line.removeprefix("- ").removeprefix("• ") for line in lines[1:]]
                spec = {"title": lines[0], "description": "Mi lista de tareas", "items": items}
            if type(spec) is not dict:
                raise ValueError
        except ValueError:
            return "Escribe el título en la primera línea y una tarea por línea debajo."
        conn = http.client.HTTPConnection("central-checklist",8792,timeout=48)
        try:
            conn.request("POST","/v1/apps/checklist",json.dumps(spec).encode(),
                         {"Authorization":"Bearer "+token,"X-Central-Owner":uid,"Content-Type":"application/json"})
            res=conn.getresponse()
            raw=res.read(32769)
            if res.status != 200 or len(raw)>32768:
                return "No se generó la app. Revisa la especificación o inténtalo más tarde."
            data=json.loads(raw)
            html=data.get("html")
            if not isinstance(html,str) or len(html.encode())>16384 or "\n```" in html:
                return "El resultado no supera la validación."
            return "App checklist creada. Copia el bloque en un archivo `index.html` y ábrelo en el navegador (sin conexión).\n\n```html\n" + html + "\n```"
        except (OSError,ValueError,http.client.HTTPException):
            return "El generador local no está disponible."
        finally:
            conn.close()
