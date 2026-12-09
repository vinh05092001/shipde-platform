#!/usr/bin/env bash
# Refreshes the Cloudflare address sets used by nftables.conf (infra/prod/hardening/README.md).
#
# - Fetches https://www.cloudflare.com/ips-v4 and ips-v6 over HTTPS with a short timeout.
# - Parses every entry as an IPv4 or IPv6 CIDR (no host bits set). Rejects the lists if any entry
#   does not parse, a list has an odd size, a prefix is broader than Cloudflare publishes (IPv4 /12,
#   IPv6 /29), or the total address space is too large.
# - Builds a candidate file and checks it with `nft -c -f` (also with DRY_RUN=1) before anything
#   is replaced. The active include and the last good copy are only replaced by a file that nft
#   accepted; the last good copy only by one that was loaded AND verified live.
# - Live check: every rule in the input chain that can accept a packet must be one of the shipped
#   rules (exactly one rule each for Cloudflare v4/v6 on 443, no other 443 or jump/goto), the chain
#   policy must be drop, and the live set elements must equal the validated list exactly. Drift is
#   re-applied once; if it remains, the script exits 1.
# - On any failure it restores the last good list and exits 1 so the systemd unit shows as failed
#   and alerts; it never applies an empty set.
#
# Usage: update-cloudflare-ips.sh            refresh, apply, verify live
#        update-cloudflare-ips.sh --verify   only verify the live ruleset against the active include
#
# Environment (for testing): STATE_DIR, CF_IPS_V4_URL, CF_IPS_V6_URL, NFT (default nft),
# DRY_RUN=1 (check with nft -c and write the include, but do not load or verify live rules).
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

# Reads one CIDR per line and prints its canonical form (IPv4 dotted decimal; IPv6 as eight
# zero-padded lowercase groups), one per line. A bare address gets /32 or /128. Exits 1 if any
# line is not a valid CIDR of the family or has host bits set. POSIX awk only (Debian mawk).
canon() {
  awk -v family="$1" '
    function hexval(s,   i, d, v) {
      v = 0
      s = tolower(s)
      for (i = 1; i <= length(s); i++) {
        d = index("0123456789abcdef", substr(s, i, 1)) - 1
        if (d < 0) return -1
        v = v * 16 + d
      }
      return v
    }
    function c4(addr, len,   o, i, ip) {
      if (split(addr, o, ".") != 4) return ""
      ip = 0
      for (i = 1; i <= 4; i++) {
        if (o[i] !~ /^[0-9]+$/ || length(o[i]) > 3 || o[i] + 0 > 255) return ""
        ip = ip * 256 + o[i]
      }
      if (len + 0 > 32 || ip % (2 ^ (32 - len)) != 0) return ""
      return (o[1] + 0) "." (o[2] + 0) "." (o[3] + 0) "." (o[4] + 0) "/" (len + 0)
    }
    function c6(addr, len,   p, np, h, t, nh, nt, g, n, i, v, start, rem, out) {
      if (len + 0 > 128 || addr ~ /:::/) return ""
      np = split(addr, p, "::")
      if (np > 2) return ""
      if (np == 2) {
        nh = (p[1] == "") ? 0 : split(p[1], h, ":")
        nt = (p[2] == "") ? 0 : split(p[2], t, ":")
        if (nh + nt > 7) return ""
        n = 0
        for (i = 1; i <= nh; i++) g[++n] = h[i]
        for (i = 1; i <= 8 - nh - nt; i++) g[++n] = "0"
        for (i = 1; i <= nt; i++) g[++n] = t[i]
      } else {
        n = split(addr, g, ":")
        if (n != 8) return ""
      }
      out = ""
      for (i = 1; i <= 8; i++) {
        if (g[i] == "" || length(g[i]) > 4) return ""
        v = hexval(g[i])
        if (v < 0) return ""
        start = (i - 1) * 16
        if (start >= len && v != 0) return ""
        if (start < len && start + 16 > len) {
          rem = start + 16 - len
          if (v % (2 ^ rem) != 0) return ""
        }
        out = out (i > 1 ? ":" : "") sprintf("%04x", v)
      }
      return out "/" (len + 0)
    }
    {
      line = $0
      gsub(/^[ \t]+|[ \t]+$/, "", line)
      if (line == "") next
      n = split(line, a, "/")
      if (n > 2) { bad = 1; next }
      len = (n == 2) ? a[2] : (family == "v4" ? 32 : 128)
      if (len !~ /^[0-9]+$/ || length(len) > 3) { bad = 1; next }
      r = (family == "v4") ? c4(a[1], len) : c6(a[1], len)
      if (r == "") { bad = 1; next }
      print r
    }
    END { exit bad }
  '
}

# Prints the elements of set $2 written by `add element` lines in nft file $1, one per line.
file_elements() {
  sed -n "s/^add element $TABLE $2 { \(.*\) }\$/\1/p" "$1" | tr ',' '\n' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//;/^$/d'
}

# Prints the elements of live set $1, one per line (plain `nft list set` output).
live_elements() {
  "$NFT" list set $TABLE "$1" | tr '\n' ' ' | sed -n 's/.*elements = {\([^}]*\)}.*/\1/p' |
    tr ',' '\n' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//;/^$/d'
}

# Every rule of the live input chain that can let a packet through must be one of these shapes
# (the shipped nftables.conf, as nft lists it). Anything else that accepts, jumps or queues fails.
ALLOWED_ACCEPTS='^ct state (established,related|related,established) accept$
^iif "lo" accept$
^(ip protocol icmp )?icmp type \{ [a-z, -]+ \} limit rate 10/second( burst [0-9]+ packets)? accept$
^((ip6 nexthdr|meta l4proto) (ipv6-icmp|icmpv6) )?icmpv6 type \{ [a-z, -]+ \} accept$
^udp dport [0-9]+ accept$
^iifname "[^"]+" tcp dport 22 accept$
^tcp dport 443 ip saddr @cloudflare_v4 accept$
^tcp dport 443 ip6 saddr @cloudflare_v6 accept$'

# Fails unless the live firewall enforces exactly the shipped policy with the sets from file $1.
verify_live() {
  local file="$1" chain rules bad set fam expected live
  chain="$("$NFT" list chain $TABLE input 2>/dev/null)" || {
    log "live check: chain $TABLE input is not loaded"
    return 1
  }
  if ! grep -Eq 'hook input priority (filter|0); policy drop;' <<<"$chain"; then
    log "live check: input chain does not have policy drop"
    return 1
  fi
  # Rule lines only, whitespace collapsed, handles and counters' comments removed.
  rules="$(sed -e 's/#.*$//' -e 's/[[:space:]]\{1,\}/ /g' -e 's/^ //' -e 's/ $//' <<<"$chain" |
    grep -Ev '^(table |chain |type |\}|$)')" || true
  bad="$(grep -E '(^| )(accept|jump|goto|queue)( |$)' <<<"$rules" | grep -Ev "$ALLOWED_ACCEPTS")" || true
  if [ -n "$bad" ]; then
    log "live check: unexpected rule(s) that can admit traffic: $(tr '\n' ';' <<<"$bad")"
    return 1
  fi
  if grep -Eq '^udp dport 443 accept$' <<<"$rules"; then
    log "live check: UDP 443 is open"
    return 1
  fi
  if [ "$(grep -c '^tcp dport 443 ip saddr @cloudflare_v4 accept$' <<<"$rules")" != 1 ] ||
    [ "$(grep -c '^tcp dport 443 ip6 saddr @cloudflare_v6 accept$' <<<"$rules")" != 1 ]; then
    log "live check: expected exactly one Cloudflare-only 443 rule per family"
    return 1
  fi
  for set in cloudflare_v4 cloudflare_v6; do
    fam="${set#cloudflare_}"
    expected="$(file_elements "$file" "$set" | canon "$fam" | sort -u)" || {
      log "live check: $file has an invalid $set element"
      return 1
    }
    live="$(live_elements "$set" 2>/dev/null | canon "$fam" | sort -u)" || {
      log "live check: set $set is missing or has an element that is not a plain prefix"
      return 1
    }
    if [ -z "$expected" ] || [ "$expected" != "$live" ]; then
      log "live check: set $set differs from $file"
      return 1
    fi
  done
  log "live check: drop policy, shipped accept rules and Cloudflare sets match"
}

# Restores the last good list (on disk and, unless DRY_RUN, live) and exits 1.
keep_last_good() {
  log "$1; keeping the last good list"
  if [ -s "$GOOD" ]; then
    cp "$GOOD" "$OUT"
    if [ "$DRY_RUN" != "1" ]; then
      "$NFT" -f "$OUT" || log "re-applying the last good list failed"
    fi
  elif [ -s "$OUT" ]; then
    log "no verified last good list yet: the current include is left unchanged"
  else
    log "no last good list exists yet: port 443 stays closed until a fetch succeeds"
  fi
  exit 1
}

fetch() {
  curl --fail --silent --show-error --proto '=https' --tlsv1.2 \
    --connect-timeout 5 --max-time 20 --retry 2 --retry-delay 3 "$1"
}

# Prints the entries of one list (as published), or fails.
validate() {
  local family="$1" min="$2" body="$3" count min_prefix max_space canonical
  if [ "$family" = "v4" ]; then
    min_prefix="$MIN_PREFIX_V4" max_space="$MAX_ADDRESSES_V4"
  else
    min_prefix="$MIN_PREFIX_V6" max_space="$MAX_SLASH32_V6"
  fi
  body="$(tr -d '\r' <<<"$body" | sed '/^[[:space:]]*$/d')"
  count="$(grep -c . <<<"$body" || true)"
  if [ "$count" -lt "$min" ] || [ "$count" -gt "$MAX_ENTRIES" ]; then
    log "$family list has $count entries (expected $min..$MAX_ENTRIES)"
    return 1
  fi
  if grep -vq '/' <<<"$body"; then
    log "$family list has an entry without a prefix length"
    return 1
  fi
  canonical="$(canon "$family" <<<"$body")" || {
    log "$family list has an entry that is not a valid $family CIDR"
    return 1
  }
  # Prefix bound and total space, as 2^(32-p): IPv4 addresses, or IPv6 /32 units.
  if ! awk -F/ -v min="$min_prefix" -v max="$max_space" '
    $2 + 0 < min { bad = 1 }
    { total += 2 ^ (32 - $2) }
    END { exit (bad || total > max) }' <<<"$canonical"; then
    log "$family list has a prefix broader than /$min_prefix or covers more than $max_space units"
    return 1
  fi
  printf '%s\n' "$body"
}

if [ "${1:-}" = "--verify" ]; then
  verify_live "$OUT"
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
  printf 'add element %s cloudflare_v4 { %s }\n' "$TABLE" "$(paste -sd, - <<<"$v4" | sed 's/,/, /g')"
  printf 'flush set %s cloudflare_v6\n' "$TABLE"
  printf 'add element %s cloudflare_v6 { %s }\n' "$TABLE" "$(paste -sd, - <<<"$v6" | sed 's/,/, /g')"
} >"$tmp"
chmod 0640 "$tmp"

counts="$(grep -c . <<<"$v4") v4 and $(grep -c . <<<"$v6") v6 ranges"

if [ -s "$OUT" ] && cmp -s <(tail -n +2 "$OUT") <(tail -n +2 "$tmp"); then
  log "unchanged ($counts)"
  [ "$DRY_RUN" = "1" ] && exit 0
  # Same list on disk proves nothing about the kernel: compare with what is actually loaded.
  if ! verify_live "$OUT"; then
    log "live rules drifted from $OUT: re-applying once"
    if ! "$NFT" -f "$OUT" || ! verify_live "$OUT"; then
      log "the live firewall still does not match: load /etc/nftables.conf and check the rules"
      exit 1
    fi
  fi
  cp "$OUT" "$GOOD"
  exit 0
fi

# Real nft syntax check of the candidate before anything on disk or live is replaced.
"$NFT" -c -f "$tmp" || keep_last_good "nft -c rejected the new list"

if [ "$DRY_RUN" = "1" ]; then
  # Loadable but not loaded: update the include for the first nftables load, keep last good.
  mv "$tmp" "$OUT"
  trap - EXIT
  log "dry run: wrote $OUT ($counts); live rules not touched"
  exit 0
fi

"$NFT" -f "$tmp" || keep_last_good "nft failed to load the new list"
verify_live "$tmp" || keep_last_good "the new list did not verify live"
mv "$tmp" "$OUT"
trap - EXIT
cp "$OUT" "$GOOD"
log "applied $counts"
