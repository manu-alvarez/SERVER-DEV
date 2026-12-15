"""
title: Hermes · Nube gratuita
version: 1.0.0
description: Envía solo el mensaje actual al modelo gratuito de Hermes. Sin herramientas ni adjuntos.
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
        bridge_token: str = ""

    def __init__(self):
        self.valves = self.Valves()

    def pipe(self, body: dict, __user__: dict = None) -> str:
        if str((__user__ or {}).get("id")) not in self.valves.approved_users.split(","):
            return "No tienes acceso a esta ruta."
        messages = body.get("messages") or []
        if not messages or messages[-1].get("role") != "user" or body.get("files") or body.get("tool_ids"):
            return "Usa un mensaje breve de texto sin adjuntos ni herramientas."
        text = messages[-1].get("content")
        if not isinstance(text, str) or not 1 <= len(text.encode()) <= 4000:
            return "Hermes admite hasta 4000 bytes de texto por mensaje."
        req = Request("http://ai-suite-hermes-panel:8786/prompt", json.dumps({"text": text}).encode(),
                      {"Authorization": "Bearer " + self.valves.bridge_token,
                       "Content-Type": "application/json"})
        try:
            with build_opener(NoRedirect(), ProxyHandler({})).open(req, timeout=70) as response:
                return json.loads(response.read(65537))["text"] + "\n\nHermes · OpenRouter gratis"
        except (OSError, KeyError, ValueError, TypeError):
            return "Hermes está ocupado o la cuota gratuita no está disponible. No se usó ningún modelo de pago."
