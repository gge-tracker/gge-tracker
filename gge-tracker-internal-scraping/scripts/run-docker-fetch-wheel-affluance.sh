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

load_server_config "$SERVER"
load_scraper_env
LOG_SUFFIX=$SERVER

docker run --rm --network backend $SCRAPER_ENV_ARGS \
    --name ic-fetch-wheel-of-unimaginable-affluence-$SERVER \
    -e ID_SERVER=$ID_SERVER \
    -e PG_DB=$PG_DB \
    -e CLICKHOUSE_DB=$CLICKHOUSE_DB \
    -e LOG_SUFFIX=AFFLUENCE-WHEEL-$LOG_SUFFIX \
    -e CONNECTION_LIMIT=$CONNECTION_LIMIT \
    ${SCRAPER_CPUS:+--cpus=$SCRAPER_CPUS} \
    gge-tracker-internal-scraping dist/fetch-and-save-wheel-affluence.js
