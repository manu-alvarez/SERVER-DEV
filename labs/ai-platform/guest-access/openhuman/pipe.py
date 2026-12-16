"""
title: OpenHuman · Texto local
version: 1.0.0
description: Inferencia de texto en el núcleo OpenHuman con Qwen local. Sin herramientas ni adjuntos.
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
        if isinstance(text, list):
            if not text or len(text) > 24 or any(
                not isinstance(part, dict) or part.get("type") not in {"text", "input_text"}
                or not isinstance(part.get("text"), str)
                for part in text
            ):
                return "OpenHuman local solo admite texto."
            text = "\n".join(part["text"] for part in text)
        if not isinstance(text, str) or not 1 <= len(text.encode()) <= 640:
            return "OpenHuman local admite hasta 640 bytes de texto por mensaje."
        req = Request("http://central-openhuman:8787/prompt", json.dumps({"text": text}).encode(),
                      {"Authorization": "Bearer " + self.valves.bridge_token,
                       "Content-Type": "application/json"})
        try:
            with build_opener(NoRedirect(), ProxyHandler({})).open(req, timeout=70) as response:
                return json.loads(response.read(65537))["text"] + "\n\nOpenHuman · Qwen local"
        except (OSError, KeyError, ValueError, TypeError):
            return "OpenHuman local está ocupado o no disponible. No se envió nada a la nube."
