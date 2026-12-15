#!/bin/sh
set -eu
[ "$#" -eq 1 ] || { echo "usage: run-on-vps.sh /absolute/path/to/readonly-setup-dir" >&2; exit 64; }
dir=$(realpath "$1")
key="$HOME/.config/ai-suite/openrouter.key"
test -f "$key"
test "$(stat -c '%a' "$key")" = 600
net=ai-suite-openhands-docs-private
relay=ai-suite-openhands-docs-relay
task=ai-suite-openhands-docs-review
egress=ai-suite-cloud-egress
runner=openhands-private-tool-canary:1.69.0
docker image inspect "$runner" python:3.12-alpine >/dev/null
docker network inspect "$egress" >/dev/null
secrets=$(mktemp -d)
cleanup() {
  docker rm -f "$task" "$relay" >/dev/null 2>&1 || true
  docker network rm "$net" >/dev/null 2>&1 || true
  rm -f "$secrets/worker.env" "$secrets/relay.env"
  rmdir "$secrets"
}
if ! docker network create --internal "$net" >/dev/null; then
  rmdir "$secrets"
  exit 1
fi
if docker container inspect "$task" >/dev/null 2>&1 || docker container inspect "$relay" >/dev/null 2>&1; then
  docker network rm "$net" >/dev/null
  rmdir "$secrets"
  exit 1
fi
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
umask 077
token=$(openssl rand -hex 32)
printf 'OPENAI_API_KEY=%s\n' "$token" > "$secrets/worker.env"
{ cat "$secrets/worker.env"; printf 'OPENROUTER_SUITE_KEY=%s\n' "$(cat "$key")"; } > "$secrets/relay.env"
unset token
docker run -d --name "$relay" --network "$net" --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=8m \
  --user 10001:10001 --security-opt no-new-privileges --cap-drop ALL --memory 96m --pids-limit 32 --cpus .3 \
  --env-file "$secrets/relay.env" --mount "type=bind,src=$dir,dst=/review,readonly" \
  --pull=never python:3.12-alpine python -B /review/relay.py >/dev/null
docker network connect "$egress" "$relay"
if ! timeout 165 docker run --rm --name "$task" --network "$net" --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m --user 10001:10001 --cap-drop ALL \
  --security-opt no-new-privileges --pids-limit 96 --memory 512m --cpus 1.5 \
  --env-file "$secrets/worker.env" --mount "type=bind,src=$dir,dst=/review,readonly" \
  --entrypoint python --pull=never "$runner" -B /review/runner.py; then
  docker logs --tail 8 "$relay" >&2
  exit 1
fi
