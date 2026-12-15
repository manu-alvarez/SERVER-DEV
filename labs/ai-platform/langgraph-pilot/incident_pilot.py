"""Offline-only LangGraph pilot; the SQLite outbox does not send anything."""
from contextlib import closing, contextmanager
from pathlib import Path
import sqlite3
from typing import TypedDict

from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import interrupt


class Incident(TypedDict, total=False):
    incident_id: str
    status_codes: list[int]
    decision: str


@contextmanager
def workflow(checkpoint: Path, outbox: Path):
    with closing(sqlite3.connect(outbox)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS decisions (id TEXT PRIMARY KEY, approved INTEGER NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, message TEXT NOT NULL)")

    def decide(state: Incident):
        ident = state['incident_id']
        codes = state['status_codes']
        if not ident.startswith('synthetic-') or len(codes) != 2 or any(c < 500 or c > 599 for c in codes):
            return {'decision': 'not_eligible'}
        with closing(sqlite3.connect(outbox)) as db, db:
            prior = db.execute("SELECT approved FROM decisions WHERE id = ?", (ident,)).fetchone()
        if prior is not None:
            return {'decision': 'queued' if prior[0] else 'declined'}

        approved = interrupt({'incident_id': ident, 'status_codes': codes, 'action': 'queue_test_notice'})
        if type(approved) is not bool:
            raise ValueError('Decision must be a boolean')
        with closing(sqlite3.connect(outbox)) as db, db:
            db.execute("INSERT OR IGNORE INTO decisions VALUES (?, ?)", (ident, int(approved)))
            accepted = db.execute("SELECT approved FROM decisions WHERE id = ?", (ident,)).fetchone()[0]
            if accepted:
                db.execute("INSERT OR IGNORE INTO outbox VALUES (?, ?)", (ident, 'Synthetic service incident'))
        return {'decision': 'queued' if accepted else 'declined'}

    builder = StateGraph(Incident)
    builder.add_node('decide', decide)
    builder.add_edge(START, 'decide')
    builder.add_edge('decide', END)
    with SqliteSaver.from_conn_string(str(checkpoint)) as saver:
        yield builder.compile(checkpointer=saver)
