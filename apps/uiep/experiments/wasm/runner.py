"""Experimental, core WASM/WASIp1 only, not a general execution backend."""
import hashlib
import base64
import json
import os
import selectors
import subprocess
import tempfile
import time
from pathlib import Path

MAX_INPUT = 256 * 1024
MAX_OUTPUT = 32 * 1024
MAX_BRIDGE_INPUT = 360 * 1024
ALLOWED_EXPORTS = ("_start", "run", "add", "calculate")
MAX_ARGS = 8

WASMTIME_DARWIN_X64_SHA256 = "6e635ed08805ec8efa7b7685d39cca446b5637ed8292d6bbe31b2b5289a01c8f"

def run_wasm(module: bytes, trusted_wasmtime: Path, export: str = "_start", guest_args: tuple[int, ...] = ()):
    # The binary path must be operator-provisioned and digest-verified.
    # Reject native code, precompiled cwasm, text WAT and components.
    if not isinstance(module, bytes) or len(module) > MAX_INPUT or not module.startswith(b'\0asm\1\0\0\0'):
        raise ValueError("Expected bounded core WebAssembly binary")
    if export not in ALLOWED_EXPORTS or len(guest_args) > MAX_ARGS or (export == "_start" and guest_args) or any(type(a) is not int or not -(2**31) <= a < 2**31 for a in guest_args):
        raise ValueError("Invalid export or integer arguments")
    runtime = str(trusted_wasmtime.resolve(strict=True))
    with open(runtime, "rb") as f:
        actual = hashlib.file_digest(f, "sha256").hexdigest()
    if actual != WASMTIME_DARWIN_X64_SHA256:
        raise ValueError("Unapproved Wasmtime binary digest")
    with tempfile.TemporaryDirectory(prefix="uiep-wasi-") as temp:
        file = Path(temp, "guest.wasm")
        file.write_bytes(module)
        args = [runtime, "run", "-C", "cache=n",
                "-W", "fuel=1000000,max-memory-size=67108864,max-memories=1,max-tables=4,max-table-elements=10000,timeout=500ms,threads=n",
                "-S", "http=n,tls=n,nn=n,threads=n,inherit-network=n,allow-ip-name-lookup=n,tcp=n,udp=n,inherit-env=n,inherit-stdin=n",
                ]
        if export != "_start":
            args += ["--invoke", export]
        args += ["--", str(file), *(str(a) for a in guest_args)]
        with subprocess.Popen(args, cwd=temp, env={}, stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE) as p, selectors.DefaultSelector() as selector:
            buffer = {"stdout": bytearray(), "stderr": bytearray()}
            deadline = time.monotonic() + 2.0
            try:
                for key in buffer:
                    selector.register(getattr(p, key), selectors.EVENT_READ, key)
                while selector.get_map():
                    left = deadline - time.monotonic()
                    if left <= 0 or not (events := selector.select(left)):
                        raise TimeoutError("WASM runner deadline exceeded")
                    for key, _ in events:
                        chunk = os.read(key.fd, 4096)
                        if not chunk:
                            selector.unregister(key.fileobj)
                            continue
                        buffer[key.data].extend(chunk)
                        if sum(map(len, buffer.values())) > MAX_OUTPUT:
                            raise ValueError("WASM combined output limit exceeded")
                code = p.wait(timeout=max(0.001, deadline - time.monotonic()))
                return code, bytes(buffer["stdout"]).replace(str(file).encode(), b"[guest]"), bytes(buffer["stderr"]).replace(str(file).encode(), b"[guest]")
            finally:
                if p.poll() is None:
                    p.kill()
                    p.wait()

def bridge_main(runtime: Path):
    """Private BFF protocol, bounded JSON over stdin. Not guest stdin."""
    import sys
    start = time.monotonic()
    result = {}
    try:
        raw = sys.stdin.buffer.read(MAX_BRIDGE_INPUT + 1)
        if len(raw) > MAX_BRIDGE_INPUT:
            raise ValueError("input limit")
        data = json.loads(raw)
        if type(data) is not dict or set(data) != {"module", "export", "args"} or type(data["module"]) is not str or type(data["export"]) is not str or type(data["args"]) is not list:
            raise ValueError("protocol")
        encoded = data["module"]
        if len(encoded) > ((MAX_INPUT + 2) // 3) * 4:
            raise ValueError("input limit")
        module = base64.b64decode(encoded, validate=True)
        code, stdout, stderr = run_wasm(module, runtime, data["export"], tuple(data["args"]))
        status = "completed" if code == 0 else "fuel_exhausted" if b"all fuel consumed" in stderr else "memory_limit" if b"exceeds memory limits" in stderr else "timeout" if b"epoch deadline" in stderr or b"interrupt" in stderr else "guest_trap"
        result = {"status": status, "exitCode": code, "stdout": stdout.decode("utf-8", "replace"), "stderr": stderr.decode("utf-8", "replace")}
    except TimeoutError:
        result = {"status": "timeout"}
    except ValueError as exc:
        result = {"status": "output_limit" if str(exc) == "WASM combined output limit exceeded" else "rejected"}
    except (OSError, subprocess.SubprocessError):
        result = {"status": "runtime_error"}
    result["durationMs"] = round((time.monotonic() - start) * 1000)
    print(json.dumps(result, ensure_ascii=True))
    return 0


def main():
    import argparse
    import sys
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--runtime", required=True, type=Path)
    p.add_argument("--bridge", action="store_true", help="private JSON protocol on stdin")
    p.add_argument("module", type=Path, nargs="?")
    args = p.parse_args()
    if args.bridge:
        if args.module is not None:
            p.error("bridge does not accept a module path")
        return bridge_main(args.runtime)
    if args.module is None:
        p.error("module required")
    with args.module.open("rb") as f:
        module = f.read(MAX_INPUT + 1)
    code, stdout, stderr = run_wasm(module, args.runtime)
    sys.stdout.buffer.write(stdout)
    sys.stderr.buffer.write(stderr)
    return code


if __name__ == "__main__":
    raise SystemExit(main())
