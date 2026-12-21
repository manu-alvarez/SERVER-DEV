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

    def test_non_binary_denied(self):
        with self.assertRaises(ValueError):
            run_wasm(b"(module)", Path(os.environ["UIEP_WASMTIME"]))

if __name__ == "__main__":
    unittest.main()
