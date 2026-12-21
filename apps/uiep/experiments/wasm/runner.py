"""Experimental, core WASM/WASIp1 only, not a general execution backend."""
import hashlib
import os
import selectors
import subprocess
import tempfile
import time
from pathlib import Path

MAX_INPUT = 256 * 1024
MAX_OUTPUT = 32 * 1024
WASMTIME_DARWIN_X64_SHA256 = "6e635ed08805ec8efa7b7685d39cca446b5637ed8292d6bbe31b2b5289a01c8f"

def run_wasm(module: bytes, trusted_wasmtime: Path):
    # The binary path must be operator-provisioned and digest-verified.
    # Reject native code, precompiled cwasm, text WAT and components.
    if not isinstance(module, bytes) or len(module) > MAX_INPUT or not module.startswith(b'\0asm\1\0\0\0'):
        raise ValueError("Expected bounded core WebAssembly binary")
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
                str(file)]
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
                return code, bytes(buffer["stdout"]), bytes(buffer["stderr"])
            finally:
                if p.poll() is None:
                    p.kill()
                    p.wait()

def main():
    import argparse
    import sys
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--runtime", required=True, type=Path)
    p.add_argument("module", type=Path)
    args = p.parse_args()
    with args.module.open("rb") as f:
        module = f.read(MAX_INPUT + 1)
    code, stdout, stderr = run_wasm(module, args.runtime)
    sys.stdout.buffer.write(stdout)
    sys.stderr.buffer.write(stderr)
    return code


if __name__ == "__main__":
    raise SystemExit(main())
