#!/usr/bin/env bash
set -euo pipefail
kit=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export ROOT_PREFIX="$tmp/root"
mkdir -p "$ROOT_PREFIX/etc/shipde"
sentinel=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
printf 'AUTH_TOKEN_SECRET=%s\n' "$sentinel" >"$ROOT_PREFIX/etc/shipde/config.env"
snapshot() {
  (cd "$ROOT_PREFIX" && find . -print && find . -type f -exec sha256sum {} +)
}
before=$(snapshot)
for entry in install deploy; do
  first=$(bash "$kit/$entry.sh" --dry-run 2>&1) || { echo "$entry preview failed" >&2; exit 1; }
  second=$(bash "$kit/$entry.sh" --dry-run 2>&1)
  [[ -n $first && $first == "$second" && $first != *"$sentinel"* ]]
  [[ $(snapshot) == "$before" ]]
done
phase=$(bash "$kit/install.sh" --only firewall --dry-run)
[[ $phase == *nftables* && $phase != *PgBouncer* ]]
if bash "$kit/install.sh" --dry-run --only typo >/dev/null 2>&1; then exit 1; fi
if (
  # shellcheck disable=SC1091
  source "$kit/lib/runtime.sh"
  # shellcheck disable=SC1091
  source "$kit/lib/access.sh"
  VPN_SSH_CONFIRMED=no
  firewall
) >"$tmp/access" 2>&1; then exit 1; fi
grep -Fq 'SSH qua VPN' "$tmp/access"
echo 'PASS: previews repeat without writing files or displaying secrets.'
