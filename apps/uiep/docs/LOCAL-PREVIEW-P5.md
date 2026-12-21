# UIEP P5 — reproducible local preview candidate

The preview is a temporary operator test surface for the P4 restoration
candidate (`66a96026292f2f74d9bba2e1aee83c7e11d007ac`) plus the small P5
provider-status correction. It is not a production deployment or UIEP 2.0.
It does not require existing profiles, real secret keys or a browser login.

## Start on macOS

Use Node.js 22+ and the pinned pnpm 9.15.0. On this Mac the existing standalone
Node 22 is available at `$HOME/.local/node22/bin/node`; select it first if the
system Node is unavailable. From the extracted package root:

```sh
export PATH="$HOME/.local/node22/bin:$PATH" # optional, if this path exists
cd apps/uiep
pnpm install --offline --frozen-lockfile
pnpm --filter "uiep-backend..." build
pnpm --filter @uiep/web build
./scripts/local-preview/start-local-preview.sh
```

If the offline package cache is absent, `pnpm install --frozen-lockfile`
may download dependencies from the package registry; no model requests are
made. Use a reviewed Node/pnpm installation. To choose another Node path set
`NODE_BIN=/absolute/path/to/node`; to choose another port pass it as the
first argument (0 = automatic ephemeral port).

The terminal prints `UIEP_PREVIEW_READY` with the loopback URL and a random
one-time synthetic console password. Open that URL and enter the printed
password. Keep the terminal open while testing; Ctrl+C stops the preview.
No daemon or listener remains after stopping. The printed data directory is
new and private (0700), never the real project data. Use only synthetic inputs;
this temporary data can be discarded after testing.

The adapter mounts the real Express backend at `/_uiep` and serves the real
Vite frontend from one HTTP origin, **127.0.0.1 only**. Requests with another
Host or Origin are rejected. The startup environment strips provider,
connector, sandbox and private data configuration; runtime password/token are
random synthetic values. External application fetch is disabled; the preview
is not an OS-level containment sandbox. There is no Docker sandbox, real
inference provider, real external connector, or approval/effect execution.
Do not use the preview for production, real secrets or private documents.

## Smoke acceptance and images

Optional browser smoke requires existing Python 3.12+/Playwright with Chromium
installed; no browser downloads are required if it is already present.
From `apps/uiep`:

```sh
NODE_BIN="$HOME/.local/node22/bin/node" python3.12 \
  scripts/local-preview/smoke-preview.py --output /tmp/uiep-preview-screens
```

It starts a new ephemeral preview process, checks API health and access denial,
logs into the real UI with its generated temporary password, verifies that the
configured-but-unreachable model is correctly reported offline, checks 20
catalog types and inspects Dives without clicking the capture button. Chromium
uses a fresh context and blocks external requests. It saves login, Control
Center, catalog and Dives screenshots, closes the browser and stops the server.

The actual P5 run passed: HTTP 200 health, HTTP 401 unauthenticated overview,
HTTP 200 authenticated overview, providerOnline=false, catalogTypes=20, Dives
idle, no screenshot permissions granted, zero JavaScript errors and no external
requests. Two expected 401 auth-session probes appear before login. Provider
status correction targeted backend tests: 15/15 passed. P4 integrated suite
remains 305/305; the full P5 suite was not rerun in this small preview task.
