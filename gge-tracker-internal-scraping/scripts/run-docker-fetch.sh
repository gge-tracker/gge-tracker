#/bin/sh
#                                   __                        __
#    ____   ____   ____           _/  |_____________    ____ |  | __ ___________
#   / ___\ / ___\_/ __ \   ______ \   __\_  __ \__  \ _/ ___\|  |/ // __ \_  __ \
#  / /_/  > /_/  >  ___/  /_____/  |  |  |  | \// __ \\  \___|    <\  ___/|  | \/
#  \___  /\___  / \___  >          |__|  |__|  (____  /\___  >__|_ \\___  >__|
# /_____//_____/      \/                            \/     \/     \/    \/
#
#  Copyrights (c) 2025 - gge-tracker.com & gge-tracker contributors
#

BASE_SCRIPT_DIR="$(cd "$(dirname "$0")/.."; pwd)"
SERVER="$1"

. "$BASE_SCRIPT_DIR/scripts/lib/servers.sh"
. "$BASE_SCRIPT_DIR/scripts/lib/scraper-env.sh"
. "$BASE_SCRIPT_DIR/scripts/lib/fill-pause.sh"

wait_while_fills_paused

load_server_config "$SERVER"
load_scraper_env
LOG_SUFFIX=$SERVER

docker run --rm --network backend $SCRAPER_ENV_ARGS \
    --name ic-fetch-$SERVER \
    -v "$SERVERS_CONFIG_DIR:/app/config:ro" \
    -e ID_SERVER=$ID_SERVER \
    -e PG_DB=$PG_DB \
    -e MYSQL_DB=$MYSQL_DB \
    -e CLICKHOUSE_DB=$CLICKHOUSE_DB \
    -e LOG_SUFFIX=$LOG_SUFFIX \
    -e CONNECTION_LIMIT=$CONNECTION_LIMIT \
    ${SCRAPER_CPUS:+--cpus=$SCRAPER_CPUS} \
    gge-tracker-internal-scraping dist/fetch-and-save.js
