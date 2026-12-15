#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
project=ai-platform-lab
minimum_free_mib=14336
minimum_available_mib=4096
test "$(df -Pm . | awk 'NR==2 {print $4}')" -ge "$minimum_free_mib" || { echo 'Not enough free disk for an isolated install'; exit 1; }
test "$(awk '/^MemAvailable:/ {print int($2/1024)}' /proc/meminfo)" -ge "$minimum_available_mib" || { echo 'Not enough available RAM for the lab'; exit 1; }
if [ ! -e .env ]; then
  images=(
    'LAB_PYTHON_IMAGE=python:3.12-alpine'
    'LAB_POSTGRES_IMAGE=postgres:16-alpine'
    'LAB_N8N_IMAGE=docker.n8n.io/n8nio/n8n:3.5.8'
    'LAB_WEBUI_IMAGE=ghcr.io/open-webui/open-webui:v0.14.0-slim'
  )
  draft=$(mktemp .env.stage.XXXXXX)
  for image in "${images[@]}"; do
    key=${image%%=*}
    tag=${image#*=}
    docker pull "$tag"
    pinned=$(docker image inspect --format '{{index .RepoDigests 0}}' "$tag")
    case "$pinned" in *@sha256:*) ;; *) echo "Missing digest: $key"; exit 1 ;; esac
    printf '%s=%s\n' "$key" "$pinned" >> "$draft"
  done
  for key in LAB_CHAT_TOKEN LAB_FLOW_TOKEN LAB_DB_PASSWORD LAB_N8N_KEY LAB_WEBUI_KEY LAB_WEBUI_ADMIN_PASSWORD; do
    value=$(openssl rand -hex 32)
    printf '%s=%s\n' "$key" "$value" >> "$draft"
  done
  mv -n "$draft" .env
fi
docker compose -p "$project" config --quiet
docker compose -p "$project" up -d --wait --wait-timeout 240
docker compose -p "$project" ps
docker compose -p "$project" exec -T gateway python -B - < smoke.py
