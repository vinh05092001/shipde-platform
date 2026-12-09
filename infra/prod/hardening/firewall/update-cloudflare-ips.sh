#!/usr/bin/env bash
# Refreshes the Cloudflare address sets used by nftables.conf (infra/prod/hardening/README.md).
#
# - Fetches https://www.cloudflare.com/ips-v4 and ips-v6 over HTTPS with a short timeout.
# - Accepts the new lists only if every line is a valid CIDR, each list has a sane size, no prefix is
#   broader than Cloudflare publishes (IPv4 /12, IPv6 /29) and the total address space stays bounded.
# - Writes /var/lib/shipde-firewall/cloudflare.nft, checks it with `nft -c`, then applies it in one
#   atomic transaction. The previous file is kept as the last good list.
# - On any fetch or validation failure it keeps (and re-applies) the last good list and exits 1 so
#   the systemd unit shows as failed and alerts; it never applies an empty set.
# - After every run (changed or not) it checks the LIVE ruleset: the input chain must have the drop
#   policy and the Cloudflare-only 443 rules, and both sets must hold elements. Otherwise it re-applies
#   the file once and, if the live rules are still missing, exits 1.
#
# Usage: update-cloudflare-ips.sh            refresh, apply, verify live
#        update-cloudflare-ips.sh --verify   only verify the live ruleset (run after loading nftables)
#
# Environment (for testing): STATE_DIR, CF_IPS_V4_URL, CF_IPS_V6_URL, NFT (default nft),
# DRY_RUN=1 (write the file but do not call nft; skips the live check).
set -euo pipefail

STATE_DIR="${STATE_DIR:-/var/lib/shipde-firewall}"
CF_IPS_V4_URL="${CF_IPS_V4_URL:-https://www.cloudflare.com/ips-v4}"
CF_IPS_V6_URL="${CF_IPS_V6_URL:-https://www.cloudflare.com/ips-v6}"
NFT="${NFT:-nft}"
DRY_RUN="${DRY_RUN:-0}"
TABLE="inet shipde_edge"
MIN_V4=5
MIN_V6=3
MAX_ENTRIES=200
# Cloudflare's broadest published ranges are an IPv4 /13 and an IPv6 /29 (2026). Anything broader
# means a corrupted or hostile feed.
MIN_PREFIX_V4=12
MIN_PREFIX_V6=29
# Total address space caps: Cloudflare publishes about 1.5 M IPv4 addresses and fourteen IPv6 /32s.
MAX_ADDRESSES_V4=4194304 # 2^22
MAX_SLASH32_V6=64        # IPv6 space counted in /32 units

OUT="$STATE_DIR/cloudflare.nft"
GOOD="$STATE_DIR/cloudflare.nft.last-good"

log() { printf 'update-cloudflare-ips: %s\n' "$*" >&2; }

apply() {
  if [ "$DRY_RUN" = "1" ]; then
    log "dry run: not applying $1"
    return 0
  fi
  "$NFT" -c -f "$1" && "$NFT" -f "$1"
}

# Fails unless the live ruleset enforces the drop policy and the Cloudflare-only 443 rules.
verify_live() {
  local chain set
  chain="$("$NFT" list chain $TABLE input 2>/dev/null)" || {
    log "live check: chain $TABLE input is not loaded"
    return 1
  }
  if ! grep -Eq 'hook input priority (filter|0); policy drop;' <<<"$chain"; then
    log "live check: input chain does not have policy drop"
    return 1
  fi
  if ! grep -Eq 'tcp dport 443 ip saddr @cloudflare_v4 accept' <<<"$chain" ||
    ! grep -Eq 'tcp dport 443 ip6 saddr @cloudflare_v6 accept' <<<"$chain"; then
    log "live check: the Cloudflare-only 443 rules are missing"
    return 1
  fi
  for set in cloudflare_v4 cloudflare_v6; do
    if ! "$NFT" list set $TABLE "$set" 2>/dev/null | grep -q 'elements = {'; then
      log "live check: set $set is empty or missing"
      return 1
    fi
  done
  log "live check: drop policy and Cloudflare-only 443 rules are loaded"
}

# Verifies the live rules; re-applies $1 once if they are missing. Exits 1 when still missing.
verify_or_fail() {
  [ "$DRY_RUN" = "1" ] && return 0
  verify_live && return 0
  if [ -s "$1" ]; then
    log "re-applying $1"
    apply "$1" && verify_live && return 0
  fi
  log "the live firewall does not enforce the Cloudflare-only policy: load /etc/nftables.conf"
  exit 1
}

keep_last_good() {
  log "$1; keeping the last good list"
  if [ -s "$GOOD" ]; then
    cp "$GOOD" "$OUT"
    apply "$OUT" || log "re-applying the last good list failed"
  else
    log "no last good list exists yet: port 443 stays closed until a fetch succeeds"
  fi
  exit 1
}

fetch() {
  curl --fail --silent --show-error --proto '=https' --tlsv1.2 \
    --connect-timeout 5 --max-time 20 --retry 2 --retry-delay 3 "$1"
}

# Prints the valid entries of one list, or fails.
validate() {
  local family="$1" min="$2" body="$3" pattern count
  local min_prefix max_space
  if [ "$family" = "v4" ]; then
    pattern='^([0-9]{1,3}\.){3}[0-9]{1,3}/([0-9]|[12][0-9]|3[0-2])$'
    min_prefix="$MIN_PREFIX_V4" max_space="$MAX_ADDRESSES_V4"
  else
    pattern='^[0-9a-fA-F:]+:[0-9a-fA-F:]*/([0-9]|[1-9][0-9]|1[01][0-9]|12[0-8])$'
    min_prefix="$MIN_PREFIX_V6" max_space="$MAX_SLASH32_V6"
  fi
  body="$(printf '%s\n' "$body" | tr -d '\r' | sed '/^[[:space:]]*$/d')"
  count="$(printf '%s\n' "$body" | grep -c . || true)"
  if [ "$count" -lt "$min" ] || [ "$count" -gt "$MAX_ENTRIES" ]; then
    log "$family list has $count entries (expected $min..$MAX_ENTRIES)"
    return 1
  fi
  if printf '%s\n' "$body" | grep -Evq "$pattern"; then
    log "$family list has a line that is not a CIDR"
    return 1
  fi
  if [ "$family" = "v4" ] && printf '%s\n' "$body" | tr './' '  ' |
    awk '{ for (i = 1; i <= 4; i++) if ($i > 255) bad = 1 } END { exit !bad }'; then
    log "v4 list has an octet above 255"
    return 1
  fi
  # Prefix bound and total space, as 2^(32-p): IPv4 addresses, or IPv6 /32 units.
  if ! awk -F/ -v min="$min_prefix" -v max="$max_space" '
    $2 + 0 < min { bad = 1 }
    { total += 2 ^ (32 - $2) }
    END { exit (bad || total > max) }' <<<"$body"; then
    log "$family list has a prefix broader than /$min_prefix or covers more than $max_space units"
    return 1
  fi
  printf '%s\n' "$body"
}

if [ "${1:-}" = "--verify" ]; then
  verify_live
  exit
fi

mkdir -p "$STATE_DIR"
chmod 0750 "$STATE_DIR"

v4_raw="$(fetch "$CF_IPS_V4_URL")" || keep_last_good "fetching $CF_IPS_V4_URL failed"
v6_raw="$(fetch "$CF_IPS_V6_URL")" || keep_last_good "fetching $CF_IPS_V6_URL failed"
v4="$(validate v4 "$MIN_V4" "$v4_raw")" || keep_last_good "the IPv4 list was rejected"
v6="$(validate v6 "$MIN_V6" "$v6_raw")" || keep_last_good "the IPv6 list was rejected"

tmp="$(mktemp "$STATE_DIR/cloudflare.nft.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
{
  printf '# Generated by update-cloudflare-ips.sh on %s. Do not edit.\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  # Declaring the table and sets is idempotent, so this file also applies on its own.
  printf 'table %s {\n  set cloudflare_v4 { type ipv4_addr; flags interval; }\n' "$TABLE"
  printf '  set cloudflare_v6 { type ipv6_addr; flags interval; }\n}\n'
  printf 'flush set %s cloudflare_v4\n' "$TABLE"
  printf 'add element %s cloudflare_v4 { %s }\n' "$TABLE" "$(printf '%s\n' "$v4" | paste -sd, - | sed 's/,/, /g')"
  printf 'flush set %s cloudflare_v6\n' "$TABLE"
  printf 'add element %s cloudflare_v6 { %s }\n' "$TABLE" "$(printf '%s\n' "$v6" | paste -sd, - | sed 's/,/, /g')"
} >"$tmp"
chmod 0640 "$tmp"

if [ -s "$OUT" ] && cmp -s <(tail -n +2 "$OUT") <(tail -n +2 "$tmp"); then
  log "unchanged ($(printf '%s\n' "$v4" | wc -l | tr -d ' ') v4, $(printf '%s\n' "$v6" | wc -l | tr -d ' ') v6)"
  cp "$OUT" "$GOOD"
  # Same list on disk proves nothing about the kernel: check what is actually loaded.
  verify_or_fail "$OUT"
  exit 0
fi

if ! apply "$tmp"; then
  keep_last_good "nft rejected the new list"
fi
mv "$tmp" "$OUT"
trap - EXIT
cp "$OUT" "$GOOD"
verify_or_fail "$OUT"
log "applied $(printf '%s\n' "$v4" | wc -l | tr -d ' ') v4 and $(printf '%s\n' "$v6" | wc -l | tr -d ' ') v6 ranges"
