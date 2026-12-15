#!/bin/sh
# Stage a new OpenBot personal runtime without pairing or Internet access.
set -eu
[ "$#" -eq 1 ] || { echo "usage: stage_openbot_guest.sh TENANT_SLUG"; exit 64; }
case "$1" in ''|*[!a-z0-9-]*|-*|*-) exit 64 ;; esac
[ "${#1}" -le 24 ] || exit 64
name="ai-suite-openbot-$1"
net="$name-private"
vol="$name-state"
img=sha256:d73f88f60b1aa16cd50760ccd540f6849c46c843bcc16c523d9a85df29a012fc
sec="${OPENBOT_SECCOMP_PROFILE:?Use the verified OpenBot v0.89.0 seccomp profile}"
[ -f "$sec" ] || exit 1
docker image inspect "$img" >/dev/null
if docker container inspect "$name" >/dev/null 2>&1; then
  echo "Instance already staged; not modifying it." >&2
  exit 1
fi
docker network inspect "$net" >/dev/null 2>&1 || docker network create --internal "$net" >/dev/null
[ "$(docker network inspect -f '{{.Internal}}' "$net")" = true ]
docker volume inspect "$vol" >/dev/null 2>&1 || docker volume create "$vol" >/dev/null
docker run -d --name "$name" --pull=never --restart unless-stopped --network "$net" \
  --user 1000:1000 --cap-drop ALL --cap-add SYS_CHROOT --security-opt "seccomp=$sec" \
  --security-opt no-new-privileges --shm-size 1g --stop-timeout 60 --pids-limit 256 \
  --memory 1400m --cpus .8 --mount "type=volume,source=$vol,target=/data" "$img" >/dev/null
docker inspect -f 'running={{.State.Running}} privileged={{.HostConfig.Privileged}} published={{json .HostConfig.PortBindings}}' "$name"
docker exec "$name" openbot version
