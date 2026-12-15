#!/bin/sh
set -eu
[ "$#" -eq 1 ] || exit 64
case "$1" in jesus|ruben|arantxa) who=$1 ;; *) exit 64 ;; esac
image=sha256:a1f53f3eef2c36ea9881940691eeed6a99fea48288485b78a8d3eba860814a1e
name=central-ia-guest-$who
net=$name-private
vol=$name-data
docker image inspect "$image" >/dev/null
if docker container inspect "$name" >/dev/null 2>&1; then
  echo "Instance already staged; refusing to replace it."
  exit 1
fi
docker network inspect "$net" >/dev/null 2>&1 || docker network create --internal "$net" >/dev/null
test "$(docker network inspect --format '{{.Internal}}' "$net")" = true
docker volume create "$vol" >/dev/null
docker run -d --name "$name" --pull=never --network "$net" --mount "type=volume,source=$vol,target=/app/backend/data" \
  --security-opt no-new-privileges --cap-drop ALL --memory 1200m --cpus .8 --pids-limit 128 \
  --env WEBUI_AUTH=true --env ENABLE_SIGNUP=false --env ENABLE_OLLAMA_API=false --env ENABLE_OPENAI_API=false \
  --env ENABLE_PERSISTENT_CONFIG=false --env OFFLINE_MODE=true --env HF_HUB_OFFLINE=1 \
  --env ENABLE_RAG_WEB_SEARCH=false --env ENABLE_API_KEY=false --env SCARF_NO_ANALYTICS=true \
  "$image" >/dev/null
docker inspect "$name" --format '{{.Name}} running={{.State.Running}} privileged={{.HostConfig.Privileged}} ports={{json .HostConfig.PortBindings}}'
