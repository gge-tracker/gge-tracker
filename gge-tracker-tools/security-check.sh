#!/usr/bin/env bash
# Usage: security-check.sh [source|images [service...]|third-party|all]   (default: source)
#   source        npm audit, lockfiles, Dockerfiles and secrets
#   images        builds the production images and scans them
#   third-party   lists what the published images of the compose files carry, never fails
set -euo pipefail
cd "$(dirname "$0")/.."

TRIVY=gge-tracker-tools/trivy.sh
SERVICES=(empire-api gge-tracker-backend-api gge-tracker-frontend gge-tracker-internal-scraping sitemap-generator)
FIXABLE=(--severity "HIGH,CRITICAL" --ignore-unfixed --quiet)
failures=()

title() { printf '\n\033[1m▶ %s\033[0m\n' "$*"; }
check() {
  local name=$1
  shift
  "$@" || failures+=("$name")
}

audit_packages() {
  local lockfile folder
  while read -r lockfile; do
    folder=$(dirname "$lockfile")
    title "npm audit: $folder"
    check "npm audit $folder" npm --prefix "$folder" audit --audit-level=high
  done < <(git ls-files '*package-lock.json')
}

scan_source() {
  audit_packages
  title "Lockfiles, Dockerfiles and secrets"
  source_copy=$(mktemp -d)
  trap 'rm -rf "$source_copy"' EXIT
  git ls-files -z --cached --others --exclude-standard |
    tar --null --ignore-failed-read -cf - -T - 2>/dev/null | tar -xf - -C "$source_copy"
  check "source scan" "$TRIVY" fs --scanners vuln,misconfig,secret --include-dev-deps --table-mode detailed \
    "${FIXABLE[@]}" --exit-code 1 "$source_copy"
}

dockerfile_of() {
  if [[ -f "$1/Dockerfile.prod" ]]; then echo "$1/Dockerfile.prod"; else echo "$1/Dockerfile"; fi
}

scan_images() {
  local service image
  for service in "$@"; do
    [[ -f "$(dockerfile_of "$service")" ]] || { echo "unknown service: $service" >&2; exit 64; }
    image="security-check/$service:local"
    title "Image: $service"
    if docker build --pull --quiet -t "$image" -f "$(dockerfile_of "$service")" "$service"; then
      check "image $service" "$TRIVY" image --image-src docker --scanners vuln --table-mode detailed \
        "${FIXABLE[@]}" --exit-code 1 "$image"
    else
      failures+=("build $service")
    fi
  done
}

scan_third_party() {
  local image
  while read -r image; do
    title "Published image: $image"
    "$TRIVY" image --image-src remote --scanners vuln --table-mode summary "${FIXABLE[@]}" "$image" ||
      echo "could not scan $image"
  done < <(grep -hoP '^\s*image:\s*\K\S+' docker/*.yml | grep -vE ':(local|latest|dev|mocked)$' | sort -u)
}

mode=${1:-source}
[[ "$#" -eq 0 ]] || shift
case "$mode" in
  source) scan_source ;;
  images) if [[ "$#" -gt 0 ]]; then scan_images "$@"; else scan_images "${SERVICES[@]}"; fi ;;
  third-party) scan_third_party ;;
  all) scan_source; scan_images "${SERVICES[@]}"; scan_third_party ;;
  *) sed -n '2,5s/^# //p' "$0" >&2; exit 64 ;;
esac

if [[ "${#failures[@]}" -gt 0 ]]; then
  printf '\n\033[31m✗ %s\033[0m\n' "${failures[@]}"
  exit 1
fi
printf '\n\033[32m✓ security check passed\033[0m\n'
