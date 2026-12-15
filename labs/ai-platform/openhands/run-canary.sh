#!/bin/sh
set -eu
[ "$#" -eq 1 ] || { echo "usage: run.sh /absolute/path/to/agent.env" >&2; exit 64; }
test -f "$1"
test "$(stat -c '%a' "$1")" = 600
net=ai-suite-openhands-private
test "$(docker network inspect -f '{{.Internal}}' "$net")" = true
docker network inspect -f '{{range .Containers}}{{println .Name}}{{end}}' "$net" | grep -Fxq ai-suite-openhands-provider
exec timeout 105 docker run --rm --name openhands-tool-canary --network "$net" --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m --cap-drop ALL --security-opt no-new-privileges --pids-limit 96 --memory 512m --cpus 1 --env-file "$1" --pull=never openhands-private-tool-canary:1.69.0
