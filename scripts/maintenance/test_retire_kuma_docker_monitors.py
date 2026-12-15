import sqlite3
import unittest

from retire_kuma_docker_monitors import plan, change


class RetirementTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.executescript("""
        create table docker_host (id integer primary key,docker_type text,docker_daemon text);
        insert into docker_host values(1,'socket','/var/run/docker.sock'),(2,'tcp','remote');
        create table monitor (
          id integer primary key,name text,type text,active integer,
          docker_container text,docker_host integer);
        insert into monitor values
          (7,'Old','docker',1,'old-app',1),
          (8,'Current','docker',1,'current-app',1),
          (9,'Website','http',1,null,null),
          (10,'Remote','docker',1,'remote-app',2);
        create table heartbeat(monitor_id integer);
        insert into heartbeat values (7),(8),(9),(10);
        """)

    def test_round_trip_does_not_remove_rows_or_history(self):
        rows = plan(self.db, [7], {"current-app"})
        change(self.db, rows, before=1, after=0)
        self.assertEqual(self.db.execute("select active from monitor where id=7").fetchone(), (0,))
        self.assertEqual(self.db.execute("select count(*) from heartbeat").fetchone(), (4,))
        change(self.db, rows, before=0, after=1)
        self.assertEqual(self.db.execute("select active from monitor where id=7").fetchone(), (1,))

    def test_rejects_live_remote_non_docker_and_unknown_ids(self):
        for id in (8, 9, 10, 99):
            with self.subTest(id=id), self.assertRaises(ValueError):
                plan(self.db, [7, id], {"current-app"})
        self.assertEqual(self.db.execute("select sum(active) from monitor").fetchone(), (4,))

    def test_refuses_stale_plan_and_rolls_back(self):
        rows = plan(self.db, [7], {"current-app"})
        self.db.execute("update monitor set name='Changed' where id=7")
        self.db.commit()
        with self.assertRaises(ValueError):
            change(self.db, rows, before=1, after=0)
        self.assertEqual(self.db.execute("select active from monitor where id=7").fetchone(), (1,))


if __name__ == "__main__":
    unittest.main()
