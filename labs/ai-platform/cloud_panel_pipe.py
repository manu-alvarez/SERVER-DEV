"""
title: Nube gratuita · Texto
version: 1.0.0
description: Envía solo el mensaje actual al proveedor gratuito. No adjunta archivos ni usa herramientas.
"""
import json
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler, Request
from pydantic import BaseModel


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class Pipe:
    class Valves(BaseModel):
        approved_users: str = ""
        router_token: str = ""

    def __init__(self):
        self.valves = self.Valves()

    def pipe(self, body: dict, __user__: dict = None) -> str:
        user = __user__ or {}
        if str(user.get("id")) not in self.valves.approved_users.split(","):
            return "No tienes acceso a esta ruta."
        if body.get("files") or body.get("tool_ids"):
            return "Esta ruta solo admite texto, sin archivos ni herramientas."
        messages = body.get("messages") or []
        if not messages or messages[-1].get("role") != "user":
            return "No se encontró un mensaje de texto."
        prompt = messages[-1].get("content")
        if not isinstance(prompt, str) or not 1 <= len(prompt.encode("utf-8")) <= 6000:
            return "Introduce un mensaje de texto de hasta 6000 bytes, sin adjuntos."
        if not self.valves.router_token:
            return "La ruta gratuita todavía no está configurada."
        req = Request("http://ai-suite-cloud-models:8785/v1/chat/completions",
                      json.dumps({"model": "suite-cloud-text", "messages": [
                          {"role": "user", "content": prompt}]}).encode(),
                      {"Authorization": "Bearer " + self.valves.router_token,
                       "Content-Type": "application/json"})
        try:
            with build_opener(NoRedirect(), ProxyHandler({})).open(req, timeout=82) as response:
                reply = json.loads(response.read(262145))["choices"][0]["message"]["content"]
                source = response.headers.get("X-Suite-Model")
            if source and (source == "vps-qwen" or source.endswith(":free")):
                return reply + "\n\nModelo: " + source
        except (OSError, KeyError, ValueError, TypeError, IndexError):
            pass
        return "Ahora mismo no hay una ruta gratuita disponible. No se usó un modelo de pago."
