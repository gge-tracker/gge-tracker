#!/usr/bin/env bash
##########################################################################################
#                     This file is part of the gge-tracker project.                      #
#        Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors                #
##########################################################################################
#
MIGRATIONS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

apply_postgres_migrations() {  # <database>
  local migration
  for migration in "$MIGRATIONS_DIR"/*.postgres.sql; do
    [[ -e "$migration" ]] || continue
    psql_as -d "$1" -q -v ON_ERROR_STOP=1 -f - < "$migration"
  done
}

ch_migration() {  # <file> [clickhouse-client args...]
  local file="$MIGRATIONS_DIR/$1"; shift
  [[ -f "$file" ]] || return 0
  ch_client --multiquery "$@" < "$file"
}

ch_has_column() {  # <database> <table> <column>
  [[ "$(ch_client --query "SELECT count() FROM system.columns WHERE database = '$1' AND table = '$2' AND name = '$3'")" != 0 ]]
}

outer_realms_months() {  # <source table> <until>
  ch_client --query "SELECT DISTINCT toYYYYMM(fetch_date) AS month FROM ggetracker_global.$1 WHERE fetch_date < '$2' ORDER BY month"
}

# Copies one month of an old ranking table and fails when a reading is missing after it
backfill_outer_realms_month() {  # <game> <source table> <month> <until>
  local readings="FROM ggetracker_global.$2 WHERE toYYYYMM(fetch_date) = $3 AND fetch_date < '$4'"
  local limits="SETTINGS max_threads = 2, max_insert_threads = 1"
  local columns="player_id, fetch_date, player_name, server, score, rank, level, legendary_level, might, castle_position_x, castle_position_y"
  local expected copied
  ch_client --query "INSERT INTO ggetracker_global.outer_realms_history (game, $columns) SELECT '$1', $columns $readings $limits" < /dev/null || return 1
  ch_client --receive_timeout 3600 --query "OPTIMIZE TABLE ggetracker_global.outer_realms_history PARTITION $3 FINAL" < /dev/null || return 1
  expected="$(ch_client --query "SELECT count(), sum(score), sum(rank), sum(might) FROM (SELECT player_id, fetch_date, score, rank, might $readings) $limits" < /dev/null)" || return 1
  copied="$(ch_client --query "SELECT count(), sum(score), sum(rank), sum(might) FROM ggetracker_global.outer_realms_history FINAL WHERE game = '$1' AND toYYYYMM(fetch_date) = $3 AND fetch_date < '$4' $limits" < /dev/null)" || return 1
  if [[ "$expected" != "$copied" ]]; then
    echo "  [error] outer realms $1 $3: expected [$expected], copied [$copied] (rows, score, rank, might)" >&2
    return 1
  fi
  ch_client --query "INSERT INTO ggetracker_global.outer_realms_snapshots (game, fetch_date, players) SELECT '$1', fetch_date, count() $readings GROUP BY fetch_date $limits" < /dev/null || return 1
  echo "  outer realms $1 $3: ${copied%%$'\t'*} readings copied"
}

backfill_outer_realms() {
  local until game table month months
  until="$(ch_client --query "SELECT now()" < /dev/null)" || return 1
  for game in ep e4k; do
    table=outer_realms_ranking
    [[ "$game" == e4k ]] && table=outer_realms_ranking_e4k
    months="$(outer_realms_months "$table" "$until" < /dev/null)" || return 1
    for month in $months; do
      backfill_outer_realms_month "$game" "$table" "$month" "$until" || return 1
    done
  done
}

apply_clickhouse_migrations() {  # <database>
  local db="$1"
  case "$db" in
    ggetracker_global)
      ch_migration rift-raid.clickhouse.sql --database ggetracker_global
      ch_migration rift-raid-division-rounds.clickhouse.sql
      ch_migration kingdoms-league.clickhouse.sql
      ch_migration store-offer-history.clickhouse.sql
      # Not rerunnable by itself: it rebuilds the table around a game column, so it runs only while that column is missing
      ch_has_column ggetracker_global store_offer_history game || ch_migration store-offer-history-game.clickhouse.sql
      ch_migration store-offer-snapshots.clickhouse.sql
      ch_migration year-chronicle.clickhouse.sql
      ch_migration outer-realms-e4k.clickhouse.sql
      ch_migration outer-realms-lighten.clickhouse.sql
      ch_migration outer-realms-storage.clickhouse.sql
      backfill_outer_realms
      ch_migration live-loot.clickhouse.sql
      ;;
    logs)
      ch_migration api-keys-logs-partner.clickhouse.sql
      ch_migration logs-request-context.clickhouse.sql
      ch_migration logs-rate-limit.clickhouse.sql
      ch_migration logs-retention.clickhouse.sql
      ;;
    *)
      ch_migration player-glory-history.clickhouse.sql --database "$db"
      ;;
  esac
}
