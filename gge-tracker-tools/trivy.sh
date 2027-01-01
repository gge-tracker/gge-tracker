#!/usr/bin/env bash
# Runs the pinned Trivy, downloaded once and checked against its checksum: ./trivy.sh <trivy arguments>
set -euo pipefail

# renovate: datasource=github-release-attachments depName=aquasecurity/trivy
TRIVY_VERSION=v0.77.0
TRIVY_SHA256=c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6

if [[ "$(uname -s)-$(uname -m)" != "Linux-x86_64" ]]; then
  echo "trivy.sh only supports Linux x86_64 (WSL included)" >&2
  exit 1
fi

install_dir="${XDG_CACHE_HOME:-$HOME/.cache}/gge-tracker/trivy-${TRIVY_VERSION}-${TRIVY_SHA256:0:12}"
if [[ ! -x "$install_dir/trivy" ]]; then
  download_dir=$(mktemp -d)
  trap 'rm -rf "$download_dir"' EXIT
  curl -fsSL --proto '=https' --retry 3 -o "$download_dir/trivy.tar.gz" \
    "https://github.com/aquasecurity/trivy/releases/download/${TRIVY_VERSION}/trivy_${TRIVY_VERSION#v}_Linux-64bit.tar.gz"
  echo "$TRIVY_SHA256  $download_dir/trivy.tar.gz" | sha256sum --check --quiet
  tar -xzf "$download_dir/trivy.tar.gz" -C "$download_dir" trivy
  mkdir -p "$install_dir"
  mv "$download_dir/trivy" "$install_dir/trivy"
  rm -rf "$download_dir"
  trap - EXIT
fi

exec "$install_dir/trivy" "$@"
