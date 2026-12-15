"""Generate two self-contained panel pipes with explicit local note commands."""
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
ANCHOR = '            return "No tienes acceso a esta ruta."\n'
FILES = {
    "hermes": HERE.parent / "hermes" / "panel_pipe.py",
    "openhuman": HERE.parent / "openhuman" / "panel" / "pipe.py",
}


def build(agent_source: str) -> str:
    if agent_source.count(ANCHOR) != 1 or "class PrivateNotebook:" in agent_source:
        raise ValueError("unexpected upstream pipe")
    notes = (HERE / "pipe.py").read_text().split('"""', 2)[2].replace("class Pipe:", "class PrivateNotebook:", 1)
    before, after = agent_source.split("class Pipe:", 1)
    after = after.replace(ANCHOR, ANCHOR + '''        last = (body.get("messages") or [{}])[-1]
        text = last.get("content") if last.get("role") == "user" else None
        if isinstance(text, str) and (
            text.strip().casefold() == "mis notas" or
            text.strip().split(":", 1)[0].casefold() in {"guardar", "leer"}
        ):
            return PrivateNotebook().pipe(body, __user__)
''', 1)
    return before + notes + "\n\nclass Pipe:" + after


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] not in FILES:
        raise SystemExit("usage: build_agent_pipes.py hermes|openhuman OUTPUT")
    Path(sys.argv[2]).write_text(build(FILES[sys.argv[1]].read_text()))
