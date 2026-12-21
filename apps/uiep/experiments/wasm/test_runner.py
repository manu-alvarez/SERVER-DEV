"""Smoke tests against the locally provisioned official runtime."""
import os
import unittest
from pathlib import Path
from runner import run_wasm

def seq(*v):
    return bytes(v)

def leb(n):
    b = bytearray()
    while n > 127:
        b.append((n & 127) | 128)
        n >>= 7
    return bytes(b) + seq(n)

def vec(*items):
    return leb(len(items)) + b"".join(items)

def name(s):
    v = s.encode()
    return leb(len(v)) + v

def sec(t, b):
    return seq(t) + leb(len(b)) + b

def typ(params, output):
    return seq(0x60) + vec(*[seq(0x7f)] * params) + vec(*[seq(0x7f)] * output)

def fixture(code, imports=(), pages=1):
    types = sec(1, vec(typ(0,0), *(typ(n,1) for _,n in imports)))
    defs = sec(2, vec(*[name("wasi_snapshot_preview1")+name(x)+seq(0,i) for i,(x,_) in enumerate(imports,1)])) if imports else b""
    fn = sec(3, vec(seq(0)))
    mem = sec(5, vec(seq(0)+leb(pages)))
    exp = sec(7, vec(name("memory")+seq(2,0),name("_start")+seq(0,len(imports))))
    body = b"\0"+code+b"\x0b"
    return b"\0asm\1\0\0\0" + types + defs + fn + mem + exp + sec(10,vec(leb(len(body))+body))

class RunnerTests(unittest.TestCase):
    def run_guest(self, code, imports=(), pages=1):
        return run_wasm(fixture(code,imports,pages), Path(os.environ["UIEP_WASMTIME"]))

    def test_guest_runs_and_computes(self):
        # If 20+22 differs from 42, intentionally trap.
        rc,out,err = self.run_guest(bytes.fromhex("411441166a412a470440000b"))
        self.assertEqual((rc,out,err),(0,b"",b""))

    def test_no_preopen_and_no_socket_descriptor(self):
        # Both fd 3 operations must return WASI EBADF (8); otherwise trap.
        code=bytes.fromhex("4103410010004108470440000b41034100411010014108470440000b")
        rc,out,err = self.run_guest(code,(("fd_prestat_get",2),("sock_accept",3)))
        self.assertEqual((rc,out,err),(0,b"",b""))

    def test_fuel(self):
        rc,_,err=self.run_guest(bytes.fromhex("03400c000b"))
        self.assertNotEqual(rc,0)
        self.assertIn(b"all fuel consumed",err)

    def test_memory_bound(self):
        rc,_,err=self.run_guest(b"",pages=2000)
        self.assertNotEqual(rc,0)
        self.assertIn(b"exceeds memory limits",err)

    def test_explicit_export_args(self):
        module = bytes.fromhex("0061736d0100000001070160027f7f017f030201000707010361646400000a09010700200020016a0b")
        runtime = Path(os.environ["UIEP_WASMTIME"])
        for args in [(20,22),(-1,43)]:
            rc,out,_ = run_wasm(module,runtime,"add",args)
            self.assertEqual((rc,out),(0,b"42\n"))
        for entry,args in [("--help",()),("_start",(1,)),("add",(2**31,)),("add",(True,)),("add",tuple(range(9)))]:
            with self.assertRaises(ValueError):
                run_wasm(module,runtime,entry,args)

    def test_no_environment_or_stdin(self):
        # environ_sizes_get(0,4): require zero env count and byte count.
        # fd_read(stdin, iov at 0, count 1, nread at 8): must return EOF or EBADF;
        # an inherited host stream returning any bytes traps.
        code = bytes.fromhex("4100410410000440000b41002802000440000b41042802000440000b4100411036020041044101360200410041004101410810011a41082802000440000b")
        rc,out,err=self.run_guest(code,(("environ_sizes_get",2),("fd_read",4)))
        self.assertEqual((rc,out,err),(0,b"",b""))

    def test_output_bound(self):
        # WASIp1 fd_write stdout requests 40kB from zero-filled guest memory.
        code = bytes.fromhex("41004110360200410441c0b802360200410141004101410810001a")
        with self.assertRaisesRegex(ValueError,"combined output limit"):
            self.run_guest(code,(("fd_write",4),))

    def test_runner_timeout_classification(self):
        import base64, io, json
        from contextlib import redirect_stdout
        from unittest.mock import patch
        from runner import bridge_main
        data={"module":base64.b64encode(fixture(b"")).decode(),"export":"_start","args":[]}
        stdin=io.TextIOWrapper(io.BytesIO(json.dumps(data).encode())); output=io.StringIO()
        with patch("sys.stdin",stdin),patch("runner.run_wasm",side_effect=TimeoutError),redirect_stdout(output):
            self.assertEqual(bridge_main(Path(os.environ["UIEP_WASMTIME"])),0)
        self.assertEqual(json.loads(output.getvalue())["status"],"timeout")

    def test_non_binary_denied(self):
        with self.assertRaises(ValueError):
            run_wasm(b"(module)", Path(os.environ["UIEP_WASMTIME"]))

if __name__ == "__main__":
    unittest.main()
