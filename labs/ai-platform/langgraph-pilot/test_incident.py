import sqlite3
from contextlib import closing
import tempfile
import unittest
from pathlib import Path
from langgraph.types import Command
from incident_pilot import workflow

class IncidentTest(unittest.TestCase):
    def run_case(self, approved, count):
        with tempfile.TemporaryDirectory() as d:
            ck, out = Path(d)/'state.db', Path(d)/'outbox.db'
            cfg = {'configurable': {'thread_id': 'synthetic-1'}}
            with workflow(ck, out) as g:
                result = g.invoke({'incident_id': 'synthetic-1', 'status_codes': [503, 503]}, cfg)
                self.assertIn('__interrupt__', result)
            with closing(sqlite3.connect(out)) as db:
                self.assertEqual(db.execute("SELECT count(*) FROM outbox").fetchone()[0], 0)
            with workflow(ck, out) as g:
                result = g.invoke(Command(resume=approved), cfg)
                self.assertEqual(result['decision'], 'queued' if approved else 'declined')
                g.invoke({'incident_id': 'synthetic-1', 'status_codes': [503, 503]}, cfg)
            with closing(sqlite3.connect(out)) as db:
                self.assertEqual(db.execute('SELECT count(*) FROM outbox').fetchone()[0], count)

    def test_approval_survives_reopen_and_replay_is_idempotent(self):
        self.run_case(True, 1)

    def test_rejection_queues_nothing(self):
        self.run_case(False, 0)
