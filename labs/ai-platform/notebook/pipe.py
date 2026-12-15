"""
title: Notas privadas · Guardar y consultar
version: 1.0.0
description: Escribe notas en el VPS sin enviarlas a ningún proveedor de IA.
"""
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
import re
import sqlite3

DB = Path("/app/backend/data/central-ia-notes-v1.sqlite3")
HELP = "Escribe `guardar: Título | texto`, `mis notas` o `leer: ID`. Solo tú ves tus notas en el panel. No guardes contraseñas ni claves."


class Pipe:
    def pipe(self, body: dict, __user__: dict = None) -> str:
        user = __user__ or {}
        uid = user.get("id")
        if user.get("role") not in {"admin", "user"} or not isinstance(uid, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", uid):
            return "Necesitas una cuenta activa."
        if body.get("files") or body.get("tool_ids"):
            return "No se admiten adjuntos ni herramientas en esta entrada."
        messages = body.get("messages") or []
        if not messages or messages[-1].get("role") != "user":
            return HELP
        text = messages[-1].get("content")
        if not isinstance(text, str) or len(text.encode()) > 6600:
            return HELP
        command, sep, payload = text.strip().partition(":")
        command = command.casefold()
        if command not in {"guardar", "leer", "mis notas"}:
            return HELP
        if command == "guardar":
            title, delim, note = (x or "" for x in payload.strip().partition("|"))
            title, note = title.strip(), note.strip()
            if not sep or not delim or not 1 <= len(title) <= 100 or not 1 <= len(note.encode()) <= 6000 or "\n" in title:
                return HELP
        if command == "leer" and not re.fullmatch(r"[1-9][0-9]{0,15}", payload.strip()):
            return HELP
        try:
            # One independent database inside the panel's persistent volume.
            with closing(sqlite3.connect(DB, timeout=3)) as db, db:
                db.execute("CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, owner TEXT NOT NULL, title TEXT NOT NULL, note TEXT NOT NULL, created TEXT NOT NULL)")
                if command == "guardar":
                    db.execute("BEGIN IMMEDIATE")
                    if db.execute("SELECT COUNT(*) FROM notes WHERE owner=?", (uid,)).fetchone()[0] >= 100:
                        return "Alcanzaste el máximo de 100 notas."
                    cur = db.execute("INSERT INTO notes(owner,title,note,created) VALUES(?,?,?,?)",
                                     (uid, title, note, datetime.now(timezone.utc).isoformat(timespec="seconds")))
                    return f"Nota guardada. Para abrirla, escribe `leer: {cur.lastrowid}`."
                if command == "leer":
                    row = db.execute("SELECT title,note FROM notes WHERE owner=? AND id=?",
                                     (uid, int(payload))).fetchone()
                    if not row:
                        return "No se encontró esa nota en tu cuenta."
                    return self._plain(row[0] + "\n\n" + row[1])
                rows = db.execute("SELECT id,title FROM notes WHERE owner=? ORDER BY id DESC LIMIT 20", (uid,)).fetchall()
                return self._plain("\n".join(f"{i}. {t}" for i, t in rows)) if rows else "Todavía no tienes notas."
        except (sqlite3.Error, OSError):
            return "No se pudo acceder al cuaderno. No se confirmó el guardado."

    @staticmethod
    def _plain(text):
        # Indented code blocks show arbitrary text without activating Markdown links.
        return "\n".join("    " + line for line in text.split("\n"))
