#!/bin/sh
#                                   __                        __
#    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
#   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
#  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
#  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
# /_____//_____/      \/                            \/     \/     \/    \/
#
#  Copyrights (c) 2026 - gge-tracker.com & gge-tracker contributors
#
# Hands a scraper container the variables it reads

SCRAPER_ENV_NAMES="ENVIRONMENT LOG_LEVEL SQL_HOST SQL_USER SQL_PASSWORD PG_HOST LOOT_BACKFILL_PG_HOST \
CLICKHOUSE_URL CLICKHOUSE_USER CLICKHOUSE_PASSWORD REDIS_URL GGE_TRACKER_API_URL DIVISION_ROUND_BRIDGE_HOST \
ALERT_AFTER_FAILED_RUNS DUNGEON_SINGLE_TILE_SCAN WEBHOOK_URL DISCORD_OR_API_URL DISCORD_OR_CHANNEL_ID \
DISCORD_EP_OR_EVENTS_CHANNEL_ID DISCORD_EP_OR_BTH_RESULTS_CHANNEL_ID \
DISCORD_E4K_OR_EVENTS_CHANNEL_ID DISCORD_E4K_OR_BTH_RESULTS_CHANNEL_ID \
DISCORD_EP_TOURNAMENT_EVENTS_CHANNEL_ID DISCORD_EP_TOURNAMENT_RESULTS_CHANNEL_ID \
DISCORD_E4K_TOURNAMENT_EVENTS_CHANNEL_ID DISCORD_E4K_TOURNAMENT_RESULTS_CHANNEL_ID"

load_scraper_env() {
    _env_file="${GGE_ENV_FILE:-$BASE_SCRIPT_DIR/.env}"
    if [ ! -r "$_env_file" ]; then
        echo "Cannot read $_env_file. Set GGE_ENV_FILE to the .env to use." >&2
        exit 1
    fi
    SCRAPER_ENV_ARGS=""
    while IFS= read -r _line || [ -n "$_line" ]; do
        _name="${_line%%=*}"
        [ "$_name" != "$_line" ] || continue
        case " $SCRAPER_ENV_NAMES " in
            *" $_name "*) ;;
            *) continue ;;
        esac
        export "$_line"
        SCRAPER_ENV_ARGS="$SCRAPER_ENV_ARGS -e $_name"
    done < "$_env_file"
    unset _env_file _line _name
}
