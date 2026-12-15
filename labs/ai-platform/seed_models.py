"""Create private local-model presets in the synthetic Open WebUI lab."""
import json
import os
from urllib.request import build_opener, ProxyHandler, Request

BASE = "http://127.0.0.1:8080"
BASE_MODEL = "vps-qwen"
CATALOG = (
    ("lab-centinela", "Centinela de servicios", "Clasifica observaciones de disponibilidad.",
     "Usa solo las señales del texto. Devuelve ESTADO VERIFICADO, INFERENCIA y SIGUIENTE PRUEBA. "
     "Un 200 del frontend no prueba el backend. No digas que reiniciaste o accediste a un sistema."),
    ("lab-triage", "Triage IT", "Convierte notas sintéticas en un ticket revisable.",
     "Devuelve APERTURA, DATOS APORTADOS y POR CONFIRMAR. No inventes sede, prioridad o causa raíz. "
     "No ejecutes comandos ni reenvíes datos. Pide solo el dato que desbloquea el diagnóstico."),
    ("lab-atlas", "Atlas de proyectos", "Ordena cambios y evidencia de proyectos.",
     "Devuelve HECHO, PENDIENTE y VERIFICACION MINIMA. No inventes commits, resultados de CI, "
     "enlaces ni despliegues. Señala contradicciones en los datos aportados."),
)


def catalog():
    return [{
        "id": id_, "base_model_id": BASE_MODEL, "name": name, "is_active": True,
        "params": {"system": system, "temperature": 0.1},
        "meta": {"description": description, "toolIds": [], "knowledge": [],
                 "capabilities": {"web_search": False, "code_interpreter": False,
                                  "image_generation": False, "file_upload": False}},
        "access_grants": [],
        "commit_message": "Initialize a private synthetic lab preset",
    } for id_, name, description, system in CATALOG]


def main():
    owner = os.environ.get("WEBUI_ADMIN_EMAIL", "")
    if owner != "owner@lab.invalid":
        raise RuntimeError("Only run inside the synthetic lab instance")
    opener = build_opener(ProxyHandler({}))

    def call(path, body=None, token=None):
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        payload = json.dumps(body).encode() if body is not None else None
        with opener.open(Request(BASE + path, payload, headers), timeout=80) as r:
            return json.load(r)

    session = call("/api/v1/auths/signin", {"email": owner, "password": os.environ["WEBUI_ADMIN_PASSWORD"]})
    token = session["token"]
    listed = {x["id"] for x in call("/api/models", token=token)["data"]}
    if BASE_MODEL not in listed:
        raise RuntimeError("The fixed local model must be present before creating presets")
    for item in catalog():
        if item["id"] not in listed:
            result = call("/api/v1/models/create", item, token)
            if result.get("id") != item["id"]:
                raise RuntimeError("Unexpected create response")
        print(item["id"], "private preset ready")
    first = catalog()[0]["id"]
    result = call("/api/chat/completions", {"model": first, "stream": False,
        "messages": [{"role": "user", "content": "Prueba ficticia: HTTP de la portada 200; no hay datos del backend."}]}, token)
    response = result.get("choices", [{}])[0].get("message", {}).get("content", "")
    if not isinstance(response, str) or not response.strip():
        raise RuntimeError("The preset did not return a local response")
    print("Private preset returned a nonempty response through Open WebUI.")


if __name__ == "__main__":
    main()
