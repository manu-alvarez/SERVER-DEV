import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from pipe import Pipe


class TestNotebook(unittest.TestCase):
    def test_persistence_isolation_and_rejection(self):
        def query(text, uid="test-a", role="user", **extra):
            return Pipe().pipe({"messages": [{"role": "user", "content": text}], **extra}, {"id": uid, "role": role})
        with tempfile.TemporaryDirectory() as d, patch("pipe.DB", Path(d) / "notes.sqlite"):
            self.assertIn("guardada", query("guardar: Reunión | Revisar el documento"))
            self.assertIn("Reunión", query("mis notas"))
            self.assertIn("Revisar el documento", query("leer: 1"))
            self.assertIn("no tienes", query("mis notas", "test-b"))
            self.assertIn("No se encontró", query("leer: 1", "test-b"))
            self.assertIn("cuenta activa", query("mis notas", role="pending"))
            self.assertIn("adjuntos", query("guardar: Con fichero | texto", files=["id"]))
            self.assertIn("Escribe", query("guardar: Solo título"))
            self.assertIn("Escribe", query("borrar: 1"))
