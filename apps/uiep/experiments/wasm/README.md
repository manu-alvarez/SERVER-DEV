# UIEP P9 restricted WASI experiment
Standalone runner, not enabled by default. An optional owner-only BFF/UI candidate is documented in [WASM-OWNER-LAB.md](../../docs/WASM-OWNER-LAB.md); the standard staging launcher does not enable it. This is core WebAssembly / WASIp1, not Docker, a shell, or generic Python. Operator must provision a trusted, current runtime and verify the release digest. Verified on macOS x86_64 with Wasmtime 52.0.0 from the upstream immutable release (archive SHA256 e0f1caad879a4ea740b23a042ef4d9a83dc7a1f153039a80122508351de2afa6). Never accept the runtime path or CLI options from a user request. No preopens, socket grants, inherited network, env, or stdin. This bounds guest linear memory, not all host RAM; do not expose to untrusted multi-tenant traffic without defense-in-depth, concurrency/process caps, observability and runtime patch policy.

Run explicitly from this directory (Python 3.11+):

```sh
python3 runner.py --runtime /trusted/path/wasmtime module.wasm
UIEP_WASMTIME=/trusted/path/wasmtime python3 -m unittest -v
```

The extracted macOS x86_64 executable is additionally pinned by SHA256 in the runner. Acquire it only from the [official release](https://github.com/bytecodealliance/wasmtime/releases/tag/v52.0.0); the binary is not committed. Tests check functional execution, missing WASIp1 preopen/socket descriptors, fuel exhaustion, linear memory limit, and rejection of non-WASM input. No attempt is made to contact an external service. No setting, route, or service is changed.
