"""Operator-only handoff for a claim created by the guest in official OpenBot."""
import fcntl
import json
import re
import subprocess
import sys
import termios
from pathlib import Path

NAMES = {
    "arantxa": "Central IA Arantxa",
    "jesus": "Central IA Jesus",
    "ruben": "Central IA Ruben",
}
CLAIM = re.compile(rb"[A-Za-z0-9_-]{20,256}")


def account(status):
    return next(
        (line.removeprefix("Account: ").strip() for line in status.splitlines()
         if line.startswith("Account: ")), ""
    )


def run_openbot(tenant, *args, data=None):
    if tenant not in NAMES:
        raise ValueError("unknown guest")
    return subprocess.run(
        ["docker", "exec", "-i", f"ai-suite-openbot-{tenant}", "openbot", *args],
        input=data if data is not None else b"", capture_output=True, timeout=45,
        check=False,
    )


def read_claim():
    with open("/dev/tty", "rb+", buffering=0) as tty:
        state = termios.tcgetattr(tty)
        no_echo = state.copy()
        no_echo[3] &= ~termios.ECHO
        tty.write(b"Paste only the owner's one-time OpenBot server claim: ")
        try:
            termios.tcsetattr(tty, termios.TCSAFLUSH, no_echo)
            value = tty.readline(260).strip()
        finally:
            termios.tcsetattr(tty, termios.TCSAFLUSH, state)
            tty.write(b"\n")
    if CLAIM.fullmatch(value) is None:
        raise ValueError("invalid claim format")
    return value


def main():
    if len(sys.argv) != 2 or sys.argv[1] not in NAMES:
        print("Usage: redeem_guest_claim.py arantxa|jesus|ruben", file=sys.stderr)
        return 64
    tenant = sys.argv[1]
    config = Path.home() / ".config/central-ia-guest-tunnel/verifier/access.json"
    with config.open() as stream:
        email = json.load(stream)["hosts"][f"central-{tenant}.msbross.me"]["email"].casefold()
    lock = config.with_name(f"pair-{tenant}.lock")
    with lock.open("a") as guard:
        fcntl.flock(guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
        current = run_openbot(tenant, "status")
        if current.returncode or not account(current.stdout.decode(errors="replace")).startswith("signed out."):
            print("Not confirmed signed out. No claim redeemed.")
            return 1
        claim = read_claim()
        try:
            result = run_openbot(tenant, "login", "--claim", "--name", NAMES[tenant], data=claim + b"\n")
        finally:
            del claim
        if result.returncode:
            print("OpenBot did not confirm redemption. Check the owner app before retrying.")
            return 1
        observed = run_openbot(tenant, "status")
        actual = account(observed.stdout.decode(errors="replace")).casefold()
        if observed.returncode or actual != email:
            print("Ownership not confirmed. Do not share or advertise this instance.")
            return 1
        print("Expected account confirmed. Check the official app for online status and open the server.")
        return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, KeyError, OSError, subprocess.SubprocessError):
        print("Pairing could not be completed. No secret details printed.", file=sys.stderr)
        sys.exit(1)
