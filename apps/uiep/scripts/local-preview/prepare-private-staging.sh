#!/usr/bin/env bash
# Execute ONLY in a new extracted copy of the source archive, not the live repo.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
node -e 'if (+process.versions.node.split(".")[0] < 22) process.exit(1)'
if [[ "$(pnpm --version)" != "9.15.0" ]]; then echo "Use pnpm 9.15.0 (workspace pinned)." >&2; exit 1; fi
if [[ -e .env || -e .env.local || -e backend/data ]]; then
  echo "This copy contains existing environment/data; use a fresh archive." >&2; exit 1
fi
# Retain package-cache location, not the caller's model/deployment environment.
env -i HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" CI=true pnpm install --offline --frozen-lockfile
env -i HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" CI=true pnpm --filter "uiep-backend..." build
env -i HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" CI=true pnpm --filter @uiep/web build
echo "Private staging prepared. Start: ./scripts/local-preview/start-private-staging.sh"
