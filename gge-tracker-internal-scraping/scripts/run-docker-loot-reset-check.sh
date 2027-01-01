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

. "$BASE_SCRIPT_DIR/scripts/lib/servers.sh"
. "$BASE_SCRIPT_DIR/scripts/lib/scraper-env.sh"

load_scraper_env
docker rm -f ic-loot-reset-check >/dev/null 2>&1
docker run --network backend $SCRAPER_ENV_ARGS \
    --name ic-loot-reset-check \
    -v "$SERVERS_CONFIG_DIR:/app/config:ro" \
    -e LOOT_RESET_CHECK_DAYS="${LOOT_RESET_CHECK_DAYS:-15}" \
    ${SCRAPER_CPUS:+--cpus=$SCRAPER_CPUS} \
    gge-tracker-internal-scraping dist/loot-reset-check.js
