"""Generate loopback-only reverse proxy for the three staged private spaces."""
from ipaddress import ip_address
import json
import sys

TENANTS = ("arantxa", "jesus", "ruben")


def enrollment_location(host):
    return f"""
    location = /vincular-openbot {{
      auth_request /__central_access;
      client_max_body_size 512;
      client_body_timeout 5s;
      client_body_buffer_size 1k;
      proxy_pass_request_headers off;
      proxy_set_header Host {host};
      proxy_set_header Cf-Access-Jwt-Assertion $http_cf_access_jwt_assertion;
      proxy_set_header Content-Type $http_content_type;
      proxy_set_header Content-Length $content_length;
      proxy_set_header Origin $http_origin;
      proxy_connect_timeout 3s;
      proxy_read_timeout 60s;
      proxy_pass http://127.0.0.1:18094;
    }}"""


def render(addresses, enrollment=False):
    if set(addresses) != set(TENANTS):
        raise ValueError("Expected the three configured tenants")
    ips = {name: ip_address(raw) for name, raw in addresses.items()}
    if len(set(ips.values())) != len(TENANTS) or any(
        ip.version != 4 or not ip.is_private or ip.is_loopback or ip.is_link_local
        for ip in ips.values()
    ):
        raise ValueError("Expected distinct private upstreams")
    head = """worker_processes 1;
pid /run/central-ia-guest-ingress/nginx.pid;
error_log stderr warn;
events { worker_connections 128; }
http {
  access_log off;
  client_body_temp_path /run/central-ia-guest-ingress/client_body;
  proxy_temp_path /run/central-ia-guest-ingress/proxy;
  fastcgi_temp_path /run/central-ia-guest-ingress/fastcgi;
  uwsgi_temp_path /run/central-ia-guest-ingress/uwsgi;
  scgi_temp_path /run/central-ia-guest-ingress/scgi;
  map $http_upgrade $central_upgrade { default upgrade; '' close; }
  server { listen 127.0.0.1:18092 default_server; server_name _; return 421; }
"""
    for name in TENANTS:
        host = f"central-{name}.msbross.me"
        head += f"""
  server {{
    listen 127.0.0.1:18092;
    server_name {host};
    client_max_body_size 10m;
    location = /__central_access {{
      internal;
      proxy_pass http://127.0.0.1:18091/check;
      proxy_pass_request_headers off;
      proxy_pass_request_body off;
      proxy_set_header Content-Length "";
      proxy_set_header X-Central-Route {host};
      proxy_set_header Cf-Access-Jwt-Assertion $http_cf_access_jwt_assertion;
      proxy_connect_timeout 2s;
      proxy_read_timeout 6s;
    }}{enrollment_location(host) if enrollment else ""}
    location / {{
      auth_request /__central_access;
      auth_request_set $central_verified $upstream_http_x_central_verified_email;
      proxy_set_header X-Central-Verified-Email $central_verified;
      proxy_set_header Cf-Access-Jwt-Assertion "";
      proxy_set_header Cf-Access-Authenticated-User-Email "";
      proxy_set_header X-Forwarded-User "";
      proxy_set_header X-Forwarded-Email "";
      proxy_set_header X-Forwarded-Host {host};
      proxy_set_header X-Forwarded-Proto https;
      proxy_set_header Host {host};
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection $central_upgrade;
      proxy_http_version 1.1;
      proxy_buffering off;
      proxy_read_timeout 95s;
      proxy_pass http://{ips[name]}:8080;
    }}
  }}
"""
    return head + "}\n"


if __name__ == "__main__":
    print(render(json.load(sys.stdin), enrollment=sys.argv[1:] == ["--openbot-enroll"]), end="")
