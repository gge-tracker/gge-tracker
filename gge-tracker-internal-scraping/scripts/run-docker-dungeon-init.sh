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

if [ -z "$SERVER" ]; then
    echo "Usage: $(basename "$0") <server> [auto] [zone=<10-200>]" >&2
    echo "  auto       start the next kingdom after the 1-minute cooldown without asking" >&2
    echo "  zone=<n>   side of the scanned square, 101 by default" >&2
    exit 2
fi
shift

. "$BASE_SCRIPT_DIR/scripts/lib/servers.sh"
. "$BASE_SCRIPT_DIR/scripts/lib/scraper-env.sh"

load_server_config "$SERVER"
load_scraper_env
LOG_SUFFIX=$SERVER

docker run -it --rm --network backend $SCRAPER_ENV_ARGS \
    --name ic-dungeon-init-$SERVER \
    -e ID_SERVER=$ID_SERVER \
    -e PG_DB=$PG_DB \
    -e LOG_SUFFIX=$LOG_SUFFIX \
    -e CONNECTION_LIMIT=$CONNECTION_LIMIT \
    gge-tracker-internal-scraping dist/dungeon-init.js "$@"
