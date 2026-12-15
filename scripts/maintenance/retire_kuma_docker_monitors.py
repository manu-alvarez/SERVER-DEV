"""Back up, pause, or restore explicitly selected stale local Docker monitors."""
import argparse
import json
import os
from pathlib import Path
import sqlite3
import subprocess

LOCAL_SOCKETS = {"/var/run/docker.sock", "unix:///var/run/docker.sock"}


def plan(db, ids, containers):
    if not ids or len(set(ids)) != len(ids):
        raise ValueError("Monitor IDs must be nonempty and unique")
    result = []
    for id_ in ids:
        row = db.execute(
            """select m.id,m.name,m.docker_container,m.docker_host,d.docker_type,d.docker_daemon
            from monitor m join docker_host d on d.id=m.docker_host
            where m.id=? and m.type='docker' and m.active=1""", (id_,)
        ).fetchone()
        if not row or row[4] != "socket" or row[5] not in LOCAL_SOCKETS:
            raise ValueError(f"{id_}: not an active local Docker monitor")
        target = row[2]
        if not target or target in containers or any(c.startswith(target) for c in containers):
            raise ValueError(f"{id_}: target exists or cannot be identified safely")
        result.append(list(row[:4]))
    return result


def change(db, rows, before, after):
    with db:
        db.execute("begin immediate")
        for id_, name, target, host_id in rows:
            changed = db.execute(
                """update monitor set active=?
                where id=? and name=? and docker_container=? and docker_host=?
                and type='docker' and active=?
                and docker_host in (select id from docker_host where docker_type='socket'
                   and docker_daemon in ('/var/run/docker.sock','unix:///var/run/docker.sock'))""",
                (after, id_, name, target, host_id, before),
            ).rowcount
            if changed != 1:
                raise ValueError(f"{id_}: current state does not match the saved plan")


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True, timeout=15).strip()


def connect(path, mode):
    return sqlite3.connect(Path(path).resolve().as_uri() + "?mode=" + mode, uri=True, timeout=10)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("preview", "pause", "resume"))
    parser.add_argument("--db", required=True, type=Path)
    parser.add_argument("--rollback", type=Path)
    parser.add_argument("--id", action="append", type=int, default=[])
    args = parser.parse_args()
    if args.action != "preview":
        if not args.rollback:
            parser.error("--rollback is required for changes")
        if docker("inspect", "-f", "{{.State.Status}}", "uptime-kuma") != "exited":
            parser.error("Stop only the uptime-kuma container before writing")
        os.umask(0o077)
        if args.rollback.parent.stat().st_mode & 0o077:
            parser.error("The rollback directory must not be accessible to group or others")
    with connect(args.db, "ro" if args.action == "preview" else "rw") as db:
        if args.action == "resume":
            rows = json.loads(args.rollback.read_text())
            if not rows:
                parser.error("Empty rollback")
            change(db, rows, before=0, after=1)
        else:
            containers = set(docker("ps", "-a", "--no-trunc", "--format", "{{.Names}} {{.ID}}").split())
            rows = plan(db, args.id, containers)
            if args.action == "pause":
                with args.rollback.open("x") as f:
                    json.dump(rows, f, indent=2)
                    f.flush()
                    os.fsync(f.fileno())
                change(db, rows, before=1, after=0)
        print(f"{args.action}: {len(rows)} monitors")


if __name__ == "__main__":
    main()
