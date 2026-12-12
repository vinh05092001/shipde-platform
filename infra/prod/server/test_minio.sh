#!/usr/bin/env bash
set -euo pipefail
KIT=$(cd "$(dirname "$0")" && pwd)
TMP=$(mktemp -d)
trap 'rm -rf -- "$TMP"' EXIT
# shellcheck disable=SC1091
source "$KIT/lib/packages.sh"
# shellcheck disable=SC1091
source "$KIT/lib/data.sh"
die() { echo "$*" >&2; exit 1; }
curl() { printf '%s\n' 'different bytes' >"$TMP/archive"; }
dpkg() { echo "$test_arch"; }
install_binary() { printf '%s\n' "$@" >"$TMP/installed"; }

# The actual downloader must reject a mismatch before publishing any binary.
test_arch=amd64
if (install_mc) 2>"$TMP/error"; then exit 1; fi
grep -Fq 'Sai SHA-256' "$TMP/error"
[[ ! -e $TMP/installed ]]

download() { printf '%s\n' "$@" >"$TMP/pin"; }
for test_arch in amd64 arm64; do
  install_mc 2>/dev/null
  grep -Fxq -- "https://github.com/minio/mc/releases/download/RELEASE.2025-08-13T08-35-41Z/mc.linux-$test_arch.RELEASE.2025-08-13T08-35-41Z" "$TMP/pin"
  case $test_arch in
    amd64) grep -Fxq '01f866e9c5f9b87c2b09116fa5d7c06695b106242d829a8bb32990c00312e891' "$TMP/pin" ;;
    arm64) grep -Fxq '14c8c9616cfce4636add161304353244e8de383b2e2752c0e9dad01d4c27c12c' "$TMP/pin" ;;
  esac
  grep -Fxq -- "$TMP/archive" "$TMP/installed"
done
test_arch=other
if (install_mc) 2>/dev/null; then exit 1; fi
runuser() { printf '%s\n' "$*" >"$TMP/identity"; }
mc stat appstore/shipde
grep -Fxq -- '-u minio-provision -- /usr/local/bin/mc stat appstore/shipde' "$TMP/identity"
account() { :; }
install() { :; }
mktemp() {
  printf '%s\n' "$*" >"$TMP/staging"
  command mktemp -d "$TMP/build.XXXXXX"
}
systemd-run() { printf '%s\n' "$@" >"$TMP/builder"; return 1; }
if minio_server 2>"$TMP/error"; then exit 1; fi
grep -Fxq -- '-d /var/lib/shipde-build/shipde-minio-build.XXXXXX' "$TMP/staging"
grep -Fxq 'PrivateTmp=yes' "$TMP/builder"
echo 'PASS: MinIO digest, provisioning UID and staging visible to the private-tmp builder.'
