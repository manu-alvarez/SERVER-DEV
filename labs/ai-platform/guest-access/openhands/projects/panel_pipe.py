"""
title: OpenHands · Proyectos
version: 0.1.0
description: Crea, edita y prueba proyectos checklist HTML offline con historial privado.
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
            spec = json.loads(spec)
            if type(spec) is not dict:
                raise ValueError
        except ValueError:
            return 'Ejemplo: {"op":"create","project":"mi-lista","base":0,"spec":{"title":"Mi lista","description":"Mis tareas","items":["Primer paso"]}}. Usa edit con base igual a la última revisión, o test/show sin base.'
        conn = http.client.HTTPConnection("central-projects",8793,timeout=48)
        try:
            conn.request("POST","/v1/projects",json.dumps(spec).encode(),
                         {"Authorization":"Bearer "+token,"X-Central-Owner":uid,"Content-Type":"application/json"})
            res=conn.getresponse()
            raw=res.read(32769)
            if res.status != 200 or len(raw)>32768:
                return "No se completó el cambio. Revisa el formato y la revisión base."
            data=json.loads(raw)
            html=data.get("html")
            result = f"Proyecto **{data['project']}**, revisión **{data['revision']}**. Verificado: " + ", ".join(data["tests"]) + "."
            if html is None:
                return result
            if not isinstance(html,str) or len(html.encode())>16384 or "\n```" in html:
                return "El resultado no supera la validación."
            return result + "\n\nCopia el bloque en un archivo `index.html` y ábrelo en el navegador (sin conexión).\n\n```html\n" + html + "\n```"
        except (OSError,ValueError,http.client.HTTPException):
            return "El generador local no está disponible."
        finally:
            conn.close()
