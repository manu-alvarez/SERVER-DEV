#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
NODE_BIN="${NODE_BIN:-node}"
if ! command -v "$NODE_BIN" >/dev/null 2>&1; then echo 'Node.js 22+ is required.' >&2; exit 1; fi
"$NODE_BIN" -e 'if (+process.versions.node.split(".")[0] < 22) process.exit(1)' || { echo 'Node 22+ required.' >&2; exit 1; }
# Minimal environment; no provider credentials or real deployment variables.
exec env -i HOME="${TMPDIR:-/tmp}" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" "$NODE_BIN" scripts/local-preview/preview-server.cjs "${1:-41730}"
