#!/usr/bin/env bash
# Usage: apply-config-changes.sh <old-rev> <new-rev>
set -u

old_rev=$1
new_rev=$2
repo_root=$(git rev-parse --show-toplevel)
cd "$repo_root" || exit 0

changed=$(git diff --name-only "$old_rev" "$new_rev" 2>/dev/null) || exit 0
[ -n "$changed" ] || exit 0

service_for_path() {
  case "$1" in
    monitoring/alloy/*|monitoring/alloy-config.alloy) echo alloy ;;
    monitoring/loki/*|monitoring/loki-config.yml) echo loki ;;
    monitoring/tempo/*|monitoring/tempo.yaml) echo tempo ;;
    monitoring/prometheus/*|monitoring/prometheus.yml) echo prometheus ;;
    monitoring/falco/*) echo falco ;;
  esac
}

services=$(while read -r path; do service_for_path "$path"; done <<<"$changed" | sort -u)
running=""
for service in $services; do
  if docker inspect "$service" >/dev/null 2>&1; then
    running="$running $service"
  fi
done

if [ -n "$running" ]; then
  echo "[config] recreating$running: their config changed"
  docker compose up -d --no-deps --force-recreate $running
fi

if grep -q '^database/conf/clickhouse' <<<"$changed"; then
  echo "[config] ClickHouse config changed: it is not restarted automatically, run 'docker restart clickhouse' when ready" >&2
fi
if grep -qE '^(docker/docker-compose|docker-compose)' <<<"$changed"; then
  echo "[config] compose files changed: recreate the services concerned with 'docker compose up -d --no-deps <service>'" >&2
fi
exit 0
