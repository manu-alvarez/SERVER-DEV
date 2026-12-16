#!/bin/sh
# Install the private mobile page, maintaining the existing guest ingress unchanged except for its exact route.
set -eu
umask 077
here="$(cd "$(dirname "$0")" && pwd)"
cfg="$HOME/.config/central-ia-guest-tunnel/verifier/nginx.conf"
unit=central-ia-guest-openbot-enroll.service
service="$here/$unit"
dest="/etc/systemd/system/$unit"
nginx=central-ia-guest-ingress.service
[ -f "$cfg" ] && [ -f "$service" ] && [ ! -e "$dest" ]
systemctl is-active --quiet "$nginx"
systemctl is-active --quiet central-ia-guest-verifier.service
stage="$(mktemp -d "$HOME/.config/central-ia-guest-tunnel/enroll-release.XXXXXX")"
save="$stage/nginx.before.conf"
cp "$cfg" "$save"
python3 - "$here" "$cfg" "$stage/nginx.after.conf" <<'PY'
import importlib.util
import pathlib
import sys
here, source, dest = map(pathlib.Path,sys.argv[1:])
spec = importlib.util.spec_from_file_location("ingress", here / "render_ingress.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
conf = source.read_text()
assert "/vincular-openbot" not in conf
for slug in m.TENANTS:
    host = f"central-{slug}.msbross.me"
    anchor = f"    server_name {host};"
    assert conf.count(anchor) == 1
    conf = conf.replace(anchor, anchor + m.enrollment_location(host), 1)
dest.write_text(conf)
PY
/usr/sbin/nginx -t -c "$stage/nginx.after.conf"
installed=0
changed=0
rollback() {
  if [ "$changed" = 1 ]; then
    cp "$save" "$cfg.rollback"
    mv "$cfg.rollback" "$cfg"
    sudo -n systemctl kill -s HUP --kill-whom=main "$nginx" || true
  fi
  if [ "$installed" = 1 ]; then
    sudo -n systemctl disable --now "$unit" >/dev/null 2>&1 || true
    sudo -n rm -f "$dest"
    sudo -n systemctl daemon-reload
  fi
}
trap rollback EXIT
sudo -n install -m 0644 "$service" "$dest"
installed=1
sudo -n systemctl daemon-reload
sudo -n systemctl start "$unit"
for i in 1 2 3 4 5; do
  code="$(curl -s -m 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:18094/vincular-openbot || true)"
  [ "$code" != 403 ] || break
  sleep 1
done
[ "$code" = 403 ]
cp "$stage/nginx.after.conf" "$cfg.next"
mv "$cfg.next" "$cfg"
changed=1
sudo -n systemctl kill -s HUP --kill-whom=main "$nginx"
for slug in arantxa jesus ruben; do
  host="central-$slug.msbross.me"
  code="$(curl -sS -m 4 -o /dev/null -w '%{http_code}' -H "Host: $host" http://127.0.0.1:18092/vincular-openbot)"
  [ "$code" = 403 ]
  code="$(curl -sS -m 7 -o /dev/null -w '%{http_code}' "https://$host/vincular-openbot")"
  [ "$code" = 302 ]
  echo "$slug: loopback rejects unauthenticated requests; public route requires Access"
done
sudo -n systemctl enable "$unit" >/dev/null
trap - EXIT
