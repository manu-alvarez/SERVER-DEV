#!/usr/bin/env bash
# Add Google Gemini inference access to the already-isolated Manu instance only.
set -euo pipefail

name=ai-suite-openbot-manu
table=openbot_release_egress
host=generativelanguage.googleapis.com

pid=$(docker inspect -f '{{.State.Pid}}' "$name")
[[ "$pid" =~ ^[0-9]+$ && "$pid" -gt 1 ]] || { echo 'Manu instance is not running' >&2; exit 1; }
tenant_ns=$(sudo -n readlink "/proc/$pid/ns/net")
host_ns=$(sudo -n readlink /proc/1/ns/net)
[[ "$tenant_ns" != "$host_ns" ]]
[[ "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$name")" == ai-suite-openbot-manu-private ]]
nft_ns=(sudo -n nsenter -t "$pid" -n nft)
output_state=$("${nft_ns[@]}" list chain inet "$table" output)
grep -Fq 'policy drop;' <<<"$output_state" || { echo 'Missing default-deny tenant ACL' >&2; exit 1; }

addresses=$(getent ahostsv4 "$host" | awk '{print $1}' | sort -u)
list=$(python3 -c '
import ipaddress, sys
addresses = sorted(set(map(ipaddress.IPv4Address, sys.stdin.read().split())))
if not 1 <= len(addresses) <= 32 or not all(a.is_global for a in addresses):
    raise SystemExit("Unexpected Gemini DNS response")
print(", ".join(map(str, addresses)))
' <<<"$addresses")
[[ "$(docker inspect -f '{{.State.Pid}}' "$name")" == "$pid" ]]
if "${nft_ns[@]}" list set inet "$table" gemini4 >/dev/null 2>&1; then
    printf 'flush set inet %s gemini4\nadd element inet %s gemini4 { %s }\n' "$table" "$table" "$list" | "${nft_ns[@]}" -f -
else
    printf 'add set inet %s gemini4 { type ipv4_addr; }\nadd element inet %s gemini4 { %s }\ninsert rule inet %s output ip daddr @gemini4 tcp dport 443 accept\n' "$table" "$table" "$list" "$table" | "${nft_ns[@]}" -f -
fi
echo 'Manu-VPS Gemini allowlist refreshed; no host or Rubén rules modified'
