#!/usr/bin/env bash
##########################################################################################
#                     This file is part of the gge-tracker project.                      #
#        Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors                #
##########################################################################################
#
set -euo pipefail
cd "$(dirname "$0")"

ENV_FILE="${ENV_FILE:-../.env}"
CH_CONTAINER="${CH_CONTAINER:-clickhouse}"

[ -f "$ENV_FILE" ] || { echo "  [error] ${ENV_FILE} is missing" >&2; exit 1; }

env_value() {
  local line
  line="$(grep -m1 -E "^${1}=" "$ENV_FILE" || true)"
  line="${line#*=}"
  case "$line" in
    \"*\") line="${line#\"}"; line="${line%\"}" ;;
    \'*\') line="${line#\'}"; line="${line%\'}" ;;
  esac
  printf '%s' "$line"
}

CLICKHOUSE_USER="$(env_value CLICKHOUSE_USER)"
CLICKHOUSE_PASSWORD="$(env_value CLICKHOUSE_PASSWORD)"
ch_client() { docker exec -i "$CH_CONTAINER" clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" "$@"; }

# shellcheck source=migrations/apply-migrations.sh
source ./migrations/apply-migrations.sh

backfill_outer_realms
