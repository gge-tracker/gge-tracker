#!/bin/sh
#
# Grafana user provisioner
#
# Grafana OSS cannot provision users/permissions from config files, so this
# one-shot script creates the named community accounts via the HTTP API once
# Grafana is up. It is idempotent: safe to re-run on every container restart
#
set -eu

GF_URL="${GF_URL:-http://grafana:3000}"
AUTH="${GF_USERNAME}:${GF_PASSWORD}"
MAIN_ORG_ID=1
PARTNER_SEED_DIR="${PARTNER_SEED_DIR:-/partner-dashboards}"
PARTNER_FOLDER_UID="partner"
PERMISSION_VIEW=1
PERMISSION_EDIT=2

ORG_ID="$MAIN_ORG_ID"

api() {
  _method="$1"; _path="$2"; _body="${3:-}"
  if [ -n "$_body" ]; then
    printf '%s' "$_body" | curl -fsS -u "$AUTH" -X "$_method" -H "X-Grafana-Org-Id: ${ORG_ID}" \
      -H 'Content-Type: application/json' \
      --data-binary @- "${GF_URL}${_path}"
  else
    curl -fsS -u "$AUTH" -X "$_method" -H "X-Grafana-Org-Id: ${ORG_ID}" "${GF_URL}${_path}"
  fi
}

api_status() {
  curl -sS -o /dev/null -w '%{http_code}' -u "$AUTH" -H "X-Grafana-Org-Id: ${ORG_ID}" "${GF_URL}$1"
}

echo "[provision] waiting for Grafana at ${GF_URL} ..."
until curl -fsS "${GF_URL}/api/health" >/dev/null 2>&1; do
  sleep 2
done
echo "[provision] Grafana is up."

user_id() {
  api GET "/api/users/lookup?loginOrEmail=$1" 2>/dev/null | jq -r '.id // empty' || true
}

create_user() {
  _login="$1"; _password="$2"; _email="$3"; _org="$4"
  [ -n "$_email" ] || _email="${_login}@localhost"
  echo "[provision] creating user '${_login}'" >&2
  _payload=$(jq -n --arg n "$_login" --arg l "$_login" --arg e "$_email" --arg p "$_password" --argjson o "$_org" \
    '{name:$n, login:$l, email:$e, password:$p, OrgId:$o}')
  api POST "/api/admin/users" "$_payload" | jq -r '.id'
}

ensure_org_member() {
  _org="$1"; _login="$2"; _uid="$3"; _role="$4"
  _payload=$(jq -n --arg l "$_login" --arg r "$_role" '{loginOrEmail:$l, role:$r}')
  ORG_ID="$_org" api POST "/api/orgs/${_org}/users" "$_payload" >/dev/null 2>&1 || true
  ORG_ID="$_org" api PATCH "/api/orgs/${_org}/users/${_uid}" "$(jq -n --arg r "$_role" '{role:$r}')" >/dev/null
}

ensure_user() {
  _login="$1"; _password="$2"; _email="$3"
  _uid=$(user_id "$_login")
  if [ -z "$_uid" ]; then
    _uid=$(create_user "$_login" "$_password" "$_email" "$MAIN_ORG_ID")
  else
    echo "[provision] user '${_login}' already exists (id ${_uid})" >&2
  fi
  ensure_org_member "$MAIN_ORG_ID" "$_login" "$_uid" "Viewer"
  echo "$_uid"
}

folder_uid() {
  api GET "/api/folders" | jq -r --arg t "$1" '.[] | select(.title==$t) | .uid' | head -n1
}

viewers() {
  jq -n --argjson ids "$1" '{items: [$ids[] | {userId: ., permission: 1}]}'
}

ADMIN_VIEWER_ID=$(ensure_user "$GF_ADMIN_VIEWER_USER" "$GF_ADMIN_VIEWER_PASSWORD" "${GF_ADMIN_VIEWER_EMAIL:-}")
MOD_VIEWER_ID=$(ensure_user "$GF_MOD_VIEWER_USER" "$GF_MOD_VIEWER_PASSWORD" "${GF_MOD_VIEWER_EMAIL:-}")

OVERVIEW_FOLDER=""
SCRAPING_FOLDER=""
PLATFORM_FOLDER=""
_tries=0
while [ "$_tries" -lt 30 ]; do
  OVERVIEW_FOLDER=$(folder_uid "Overview")
  SCRAPING_FOLDER=$(folder_uid "Scraping")
  PLATFORM_FOLDER=$(folder_uid "Platform")
  [ -n "$OVERVIEW_FOLDER" ] && [ -n "$SCRAPING_FOLDER" ] && [ -n "$PLATFORM_FOLDER" ] && break
  _tries=$((_tries + 1))
  sleep 2
done

if [ -z "$OVERVIEW_FOLDER" ] || [ -z "$SCRAPING_FOLDER" ] || [ -z "$PLATFORM_FOLDER" ]; then
  echo "[provision] ERROR: could not resolve the dashboard folder uids (Overview='${OVERVIEW_FOLDER}' Scraping='${SCRAPING_FOLDER}' Platform='${PLATFORM_FOLDER}')" >&2
  exit 1
fi

echo "[provision] Overview=${OVERVIEW_FOLDER}  Scraping=${SCRAPING_FOLDER}  Platform=${PLATFORM_FOLDER}"

# Platform carries the host, the containers, the CDN and the raw request log, so it stays admin-only
PLATFORM_IDS="[${ADMIN_VIEWER_ID}]"
SHARED_IDS="[${ADMIN_VIEWER_ID},${MOD_VIEWER_ID}]"

api POST "/api/folders/${PLATFORM_FOLDER}/permissions" "$(viewers "$PLATFORM_IDS")" >/dev/null
echo "[provision] Platform folder permissions set (admin viewer)."
api POST "/api/folders/${OVERVIEW_FOLDER}/permissions" "$(viewers "$SHARED_IDS")" >/dev/null
echo "[provision] Overview folder permissions set (admin viewer + mod viewer)."
api POST "/api/folders/${SCRAPING_FOLDER}/permissions" "$(viewers "$SHARED_IDS")" >/dev/null
echo "[provision] Scraping folder permissions set (admin viewer + mod viewer)."

# partner folder of the main org
LEGACY_PARTNER_FOLDER=$(folder_uid "Partner")
if [ -n "$LEGACY_PARTNER_FOLDER" ]; then
  if [ "$(api GET "/api/search?folderUIDs=${LEGACY_PARTNER_FOLDER}" | jq 'length')" = "0" ]; then
    api DELETE "/api/folders/${LEGACY_PARTNER_FOLDER}" >/dev/null
    echo "[provision] removed the empty Partner folder of the main org."
  else
    echo "[provision] WARNING: the main org still has a non-empty Partner folder, left in place" >&2
  fi
fi

if [ -z "${GF_PARTNER_VIEWER_USER:-}" ]; then
  echo "[provision] GF_PARTNER_VIEWER_USER is not set, skipping the partner organization" >&2
  echo "[provision] done."
  exit 0
fi

: "${GF_PARTNER_VIEWER_PASSWORD:?GF_PARTNER_VIEWER_PASSWORD is required when GF_PARTNER_VIEWER_USER is set}"
: "${GRAFANA_PARTNER_CLICKHOUSE_USER:?GRAFANA_PARTNER_CLICKHOUSE_USER is required when GF_PARTNER_VIEWER_USER is set}"
: "${GRAFANA_PARTNER_CLICKHOUSE_PASSWORD:?GRAFANA_PARTNER_CLICKHOUSE_PASSWORD is required when GF_PARTNER_VIEWER_USER is set}"
: "${CLICKHOUSE_HOST:?CLICKHOUSE_HOST is required when GF_PARTNER_VIEWER_USER is set}"
PARTNER_ORG_NAME="${GF_PARTNER_ORG_NAME:-Partner}"

ensure_partner_org() {
  _id=$(api GET "/api/orgs/name/$(printf '%s' "$PARTNER_ORG_NAME" | jq -sRr @uri)" 2>/dev/null | jq -r '.id // empty' || true)
  if [ -z "$_id" ]; then
    echo "[provision] creating organization '${PARTNER_ORG_NAME}'" >&2
    _id=$(api POST "/api/orgs" "$(jq -n --arg n "$PARTNER_ORG_NAME" '{name:$n}')" | jq -r '.orgId')
  fi
  echo "$_id"
}

ensure_partner_datasource() {
  _payload=$(jq -n --arg h "$CLICKHOUSE_HOST" --arg u "$GRAFANA_PARTNER_CLICKHOUSE_USER" --arg p "$GRAFANA_PARTNER_CLICKHOUSE_PASSWORD" \
    '{name:"ClickHouse", uid:"clickhouse", type:"grafana-clickhouse-datasource", access:"proxy", isDefault:true,
      jsonData:{host:$h, port:8123, username:$u, protocol:"http", queryTimeout:"30"}, secureJsonData:{password:$p}}')
  if [ "$(api_status /api/datasources/uid/clickhouse)" = "200" ]; then
    api PUT "/api/datasources/uid/clickhouse" "$_payload" >/dev/null
  else
    api POST "/api/datasources" "$_payload" >/dev/null
  fi
}

ensure_partner_folder() {
  if [ "$(api_status "/api/folders/${PARTNER_FOLDER_UID}")" != "200" ]; then
    api POST "/api/folders" "$(jq -n --arg u "$PARTNER_FOLDER_UID" --arg t "$PARTNER_ORG_NAME" '{uid:$u, title:$t}')" >/dev/null
  fi
}

# Seeds only the dashboards the org does not have yet
seed_partner_dashboards() {
  [ -d "$PARTNER_SEED_DIR" ] || return 0
  for _file in "$PARTNER_SEED_DIR"/*.json; do
    [ -f "$_file" ] || continue
    _uid=$(jq -r '.uid // empty' "$_file")
    [ -n "$_uid" ] || { echo "[provision] WARNING: ${_file} has no uid, not seeded" >&2; continue; }
    [ "$(api_status "/api/dashboards/uid/${_uid}")" = "200" ] && continue
    _payload=$(jq --arg f "$PARTNER_FOLDER_UID" '{dashboard: (del(.id)), folderUid:$f, overwrite:false, message:"seeded by the provisioner"}' "$_file")
    api POST "/api/dashboards/db" "$_payload" >/dev/null
    echo "[provision] seeded dashboard ${_uid} into the partner org."
  done
}

PARTNER_ORG_ID=$(ensure_partner_org)
ORG_ID="$PARTNER_ORG_ID"

ensure_partner_datasource
echo "[provision] partner org ${PARTNER_ORG_ID}: ClickHouse datasource set (user ${GRAFANA_PARTNER_CLICKHOUSE_USER})."

PARTNER_VIEWER_ID=$(user_id "$GF_PARTNER_VIEWER_USER")
if [ -z "$PARTNER_VIEWER_ID" ]; then
  PARTNER_VIEWER_ID=$(create_user "$GF_PARTNER_VIEWER_USER" "$GF_PARTNER_VIEWER_PASSWORD" "${GF_PARTNER_VIEWER_EMAIL:-}" "$PARTNER_ORG_ID")
fi
ensure_org_member "$PARTNER_ORG_ID" "$GF_PARTNER_VIEWER_USER" "$PARTNER_VIEWER_ID" "Viewer"
ensure_org_member "$PARTNER_ORG_ID" "$GF_ADMIN_VIEWER_USER" "$ADMIN_VIEWER_ID" "Viewer"
api POST "/api/users/${PARTNER_VIEWER_ID}/using/${PARTNER_ORG_ID}" >/dev/null
ORG_ID="$MAIN_ORG_ID" api DELETE "/api/orgs/${MAIN_ORG_ID}/users/${PARTNER_VIEWER_ID}" >/dev/null 2>&1 || true
echo "[provision] partner viewer belongs to the partner org only."

ensure_partner_folder
api POST "/api/folders/${PARTNER_FOLDER_UID}/permissions" "$(jq -n --argjson p "$PARTNER_VIEWER_ID" --argjson a "$ADMIN_VIEWER_ID" \
  --argjson e "$PERMISSION_EDIT" --argjson v "$PERMISSION_VIEW" \
  '{items: [{userId:$p, permission:$e}, {userId:$a, permission:$v}]}')" >/dev/null
echo "[provision] partner folder permissions set (partner edits, admin viewer reads)."

seed_partner_dashboards

echo "[provision] done."
