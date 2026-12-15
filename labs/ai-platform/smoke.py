"""Integration smoke test from the lab gateway networks, no external traffic."""
import json
import os
import time
from urllib.request import build_opener, ProxyHandler, Request

opener = build_opener(ProxyHandler({}))


def request(url, token=None, body=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    data = json.dumps(body).encode() if body is not None else None
    with opener.open(Request(url, data=data, headers=headers), timeout=5) as r:
        return r.status, r.read()


def ready(name, url):
    for attempt in range(24):
        try:
            code, _ = request(url)
            if code == 200:
                print(f"{name}: 200")
                return
        except OSError:
            pass
        if attempt != 23:
            time.sleep(5)
    raise RuntimeError(f"{name} did not become ready")


ready("n8n", "http://n8n:5678/healthz/readiness")
ready("Open WebUI", "http://webui:8080/health")
for token_name in ("LAB_CHAT_TOKEN", "LAB_FLOW_TOKEN"):
    token = os.environ[token_name]
    status, data = request("http://gateway:8765/v1/models", token)
    assert status == 200 and json.loads(data)["data"][0]["id"] == "lab-local"
    status, data = request("http://gateway:8765/v1/chat/completions", token, {
        "model": "lab-local", "messages": [{"role": "user", "content": "synthetic smoke test"}]
    })
    output = json.loads(data)
    assert status == 200 and "simulada" in output["choices"][0]["message"]["content"]
    assert output["usage"]["total_tokens"] == 0
print("Two service keys validated; no live provider was called.")

_, state = request("http://gateway:8765/healthz")
if json.loads(state)["local_model_enabled"]:
    token = os.environ["LAB_CHAT_TOKEN"]
    with opener.open(Request("http://gateway:8765/v1/chat/completions",
        data=json.dumps({"model":"vps-qwen","messages":[{"role":"user","content":"Responde solo LISTO a esta prueba sintetica."}]}).encode(),
        headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"}),timeout=85) as r:
        result=json.load(r)
        assert r.status==200 and result["model"]=="vps-qwen"
        assert result["choices"][0]["message"]["content"].strip().strip(".!").upper()=="LISTO"
    print("Ollama local: respuesta LISTO verificada por el gateway.")
