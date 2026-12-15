#!/bin/sh
# Bring up a private authentication relay without changing the guest runtime's networks.
set -eu
[ "$#" -eq 1 ] || exit 64
case "$1" in arantxa|jesus) ;; *) exit 64 ;; esac
guest="ai-suite-openbot-$1"
private="$guest-private"
relay="$guest-vendor"
network="$relay-egress"
script="$(cd "$(dirname "$0")" && pwd)/vendor_tls.py"
image="${VENDOR_RELAY_IMAGE:?Pin the verified local Python image ID}"
case "$image" in sha256:*) ;; *) exit 64 ;; esac
test "$(docker network inspect -f '{{.Internal}}' "$private")" = true
test "$(docker inspect -f '{{len .NetworkSettings.Networks}}' "$guest")" = 1
test "$(docker inspect -f '{{.State.Running}}' "$guest")" = true
docker image inspect "$image" >/dev/null
if docker container inspect "$relay" >/dev/null 2>&1 || docker network inspect "$network" >/dev/null 2>&1; then
  echo 'Relay already staged; not modifying it.' >&2
  exit 1
fi

set --
for domain in api.openbot.run signal.openbot.run; do
  ips="$(getent ahostsv4 "$domain" | awk '{print $1}' | sort -u)"
  test -n "$ips"
  for addr in $ips; do
    python3 -c 'import ipaddress,sys; assert ipaddress.IPv4Address(sys.argv[1]).is_global' "$addr"
    set -- "$@" --add-host "$domain:$addr"
  done
done
created_net=0
created_container=0
cleanup() {
  [ "$created_container" = 0 ] || docker rm -f "$relay" >/dev/null || true
  [ "$created_net" = 0 ] || docker network rm "$network" >/dev/null || true
}
trap cleanup EXIT
docker network create "$network" >/dev/null
created_net=1
docker create --name "$relay" --pull=never --restart unless-stopped --network "$network" \
  --user 10001:10001 --cap-drop ALL --security-opt no-new-privileges \
  --read-only --memory 80m --cpus .15 --pids-limit 32 \
  --mount "type=bind,source=$script,target=/relay.py,readonly" \
  "$@" "$image" python -B /relay.py >/dev/null
created_container=1
docker network connect --alias api.openbot.run --alias signal.openbot.run "$private" "$relay"
docker start "$relay" >/dev/null
# Wait for the process to bind; Docker's start does not imply readiness.
ready=0
for attempt in 1 2 3 4 5; do
  if docker exec "$relay" python -c 'import socket; socket.create_connection(("127.0.0.1",443), 1).close()' 2>/dev/null; then
    ready=1
    break
  fi
  sleep 1
done
if [ "$ready" != 1 ]; then
  docker logs --tail 8 "$relay" >&2
  exit 1
fi
# Prove validated TLS from the actual guest network; do not initiate authentication.
for domain in api.openbot.run signal.openbot.run; do
  code="$(docker exec "$guest" curl --noproxy '*' -sS -I --connect-timeout 4 --max-time 8 -o /dev/null -w '%{http_code}' "https://$domain/")"
  case "$code" in [1-5][0-9][0-9]) ;; *) exit 1 ;; esac
  printf '%s: TLS and HTTP %s\n' "$domain" "$code"
done
if docker exec "$guest" curl --noproxy '*' -fsS -I --connect-timeout 3 --max-time 5 \
  --connect-to example.invalid:443:api.openbot.run:443 https://example.invalid/ >/dev/null 2>&1; then
  echo 'Unexpected destination accepted' >&2
  exit 1
fi
trap - EXIT
printf 'Restricted TLS relay available: %s\n' "$guest"
