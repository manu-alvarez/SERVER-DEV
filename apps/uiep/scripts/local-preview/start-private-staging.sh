#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
NODE_BIN="${NODE_BIN:-node}"
"$NODE_BIN" -e 'if (+process.versions.node.split(".")[0] < 22) process.exit(1)'
test -f backend/dist/app.js || { echo "Run prepare-private-staging.sh first" >&2; exit 1; }
test -f ../../www/app/uiep/index.html || { echo "Run prepare-private-staging.sh first" >&2; exit 1; }
# The process inherits no real provider tokens, session configuration or database path.
exec env -i HOME="${TMPDIR:-/tmp}" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" "$NODE_BIN" scripts/local-preview/preview-server.cjs "${1:-0}" --private-staging
