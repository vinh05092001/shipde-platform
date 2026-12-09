#!/usr/bin/env bash
# Offline scenarios for update-cloudflare-ips.sh with stubbed curl, cp and a stateful stubbed nft.
# Run: bash infra/prod/hardening/firewall/test-update-cloudflare-ips.sh   (prints PASS or exits 1)
# The feeds below are Cloudflare's own published ranges; they reveal nothing about any origin.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/update-cloudflare-ips.sh"
SHIPPED_CONF="$HERE/nftables.conf"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/bin" "$WORK/feeds"
REAL_CP="$(command -v cp)"
export REAL_CP

cat >"$WORK/bin/curl" <<'EOF'
#!/usr/bin/env bash
f="$FEEDS/${!###*/}"
[ -f "$f" ] && cat "$f" || exit 22
EOF

# cp stub: with CP_FAIL=1 a write into a .publish temp file stops half way (disk full, power cut).
cat >"$WORK/bin/cp" <<'EOF'
#!/usr/bin/env bash
if [ "${CP_FAIL:-}" = 1 ] && [[ "${!#}" == *"/.publish."* ]]; then
  head -c 40 "$1" >"${!#}"
  exit 1
fi
exec "$REAL_CP" "$@"
EOF

# Stateful nft: $NFT_STATE/{chain,cloudflare_v4,cloudflare_v6} model the kernel.
# Flags: check-fail (nft -c fails), sticky (loads do not change the sets), dormant, notable,
# load-fail (nft -f fails), applies (load count). nft -c also rejects a file whose two
# `add element` lines are not both complete (a truncated include).
cat >"$WORK/bin/nft" <<'EOF'
#!/usr/bin/env bash
s="$NFT_STATE"
complete() {
  grep -q '^add element inet shipde_edge cloudflare_v4 { .* }$' "$1" &&
    grep -q '^add element inet shipde_edge cloudflare_v6 { .* }$' "$1"
}
if [ "$1" = "-c" ]; then
  [ -e "$s/check-fail" ] && exit 1
  complete "$3" || exit 1
  exit 0
fi
if [ "$1" = "-f" ]; then
  echo x >>"$s/applies"
  [ -e "$s/load-fail" ] && exit 1
  complete "$2" || exit 1
  [ -e "$s/sticky" ] && exit 0
  for set in cloudflare_v4 cloudflare_v6; do
    sed -n "s/^add element inet shipde_edge $set { \(.*\) }\$/\1/p" "$2" | tr ',' '\n' |
      sed 's/^ *//;/^$/d' >"$s/$set"
  done
  exit 0
fi
if [ "$1 $2" = "list table" ]; then
  [ -e "$s/notable" ] && exit 1
  printf 'table inet shipde_edge {\n'
  [ -e "$s/dormant" ] && printf '\tflags dormant\n'
  printf '\tset cloudflare_v4 {\n\t}\n'
  sed 's/^/\t/' "$s/chain"
  printf '}\n'
  exit 0
fi
if [ "$1 $2" = "list chain" ]; then
  [ -e "$s/notable" ] && exit 1
  [ -f "$s/chain" ] || exit 1
  printf 'table inet shipde_edge {\n'
  cat "$s/chain"
  printf '}\n'
  exit 0
fi
if [ "$1 $2" = "list set" ]; then
  f="$s/$5"; [ -f "$f" ] || exit 1
  printf 'table inet shipde_edge {\n\tset %s {\n\t\tflags interval\n' "$5"
  if [ -s "$f" ]; then
    printf '\t\telements = { %s }\n' "$(paste -sd, "$f" | sed 's/,/,\n\t\t\t     /g')"
  fi
  printf '\t}\n}\n'
  exit 0
fi
exit 2
EOF
chmod +x "$WORK/bin/curl" "$WORK/bin/cp" "$WORK/bin/nft"

# The shipped chain as nft 1.0 lists it: implied protocol matches dropped, default bursts shown,
# ICMP type sets in kernel order. The script must treat this as identical to nftables.conf.
CHAIN='	chain input {
		type filter hook input priority filter; policy drop;
		ct state established,related accept
		ct state invalid drop
		iif "lo" accept
		icmp type { destination-unreachable, echo-request, time-exceeded } limit rate 10/second burst 5 packets accept
		ip6 nexthdr ipv6-icmp icmpv6 type { destination-unreachable, packet-too-big, time-exceeded, parameter-problem, echo-request, nd-router-advert, nd-neighbor-solicit, nd-neighbor-advert } accept
		udp dport 51820 accept
		iifname "wg0" tcp dport 22 accept
		tcp dport 443 ip saddr @cloudflare_v4 accept
		tcp dport 443 ip6 saddr @cloudflare_v6 accept
		limit rate 5/second burst 5 packets log prefix "shipde-drop " level info
	}'

# Tailscale variant of the shipped file: ADMIN_IFACE tailscale0, no WireGuard define or rule.
TAILSCALE_CONF="$WORK/nftables-tailscale.conf"
sed -e 's/^define ADMIN_IFACE = "wg0"/define ADMIN_IFACE = "tailscale0"/' \
  -e '/^define WIREGUARD_PORT/d' -e '/udp dport \$WIREGUARD_PORT accept/d' \
  "$SHIPPED_CONF" >"$TAILSCALE_CONF"

f="$WORK/feeds"
printf '173.245.48.0/20\n103.21.244.0/22\n141.101.64.0/18\n104.16.0.0/13\n172.64.0.0/13\n162.158.0.0/15\n' >"$f/good4"
printf '2400:cb00::/32\n2606:4700::/32\n2a06:98c0::/29\n' >"$f/good6"
printf '173.245.48.0/20\n103.21.244.0/22\n141.101.64.0/18\n104.16.0.0/13\n104.24.0.0/14\n' >"$f/other4"
printf '2400:CB00:0::/32\n2606:4700:0:0:0:0:0:0/32\n2a06:98c0::/29\n' >"$f/spelled6"
printf '173.245.48.0/20\n103.21.244.0/22\n141.101.64.0/18\n104.16.0.0/13\n1.0.0.0/1\n' >"$f/broad4"
printf '173.245.48.0/20\n104.16.0.0/12\n105.16.0.0/12\n106.16.0.0/12\n107.16.0.0/12\n' >"$f/space4"
printf '173.245.48.0/20\n103.21.244.0/22\n141.101.64.0/18\n104.16.0.1/13\n172.64.0.0/13\n' >"$f/hostbits4"
printf '2400:cb00::/32\n2606:4700::/32\n2a06::/16\n' >"$f/broad6"
printf '2400:cb00::/32\n2606:4700:1:2:3:4:5:6:7/32\n2a06:98c0::/29\n' >"$f/toomany6"
printf '2400:cb00::/32\n2606:47g0::/32\n2a06:98c0::/29\n' >"$f/badhex6"
printf '2400:cb00::/32\n2606::4700::/32\n2a06:98c0::/29\n' >"$f/twogaps6"

fails=0

# The script's CHAIN_TEMPLATE must be the shipped nftables.conf input chain, rule for rule.
template="$(sed -n "/^CHAIN_TEMPLATE='/,/'\$/p" "$SCRIPT" | sed "s/^CHAIN_TEMPLATE='//;s/'\$//")"
shipped="$(sed -n '/^[[:space:]]*chain input {/,/^[[:space:]]*}/p' "$SHIPPED_CONF" |
  sed -e 's/#.*$//' -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' | grep -Ev '^(chain input \{|\}|$)')"
if [ "$template" != "$shipped" ]; then
  echo "FAIL CHAIN_TEMPLATE differs from nftables.conf"
  diff <(printf '%s\n' "$template") <(printf '%s\n' "$shipped") || true
  fails=$((fails + 1))
else
  echo "ok   template_matches_shipped_conf"
fi

# run NAME V4 V6 EXPECTED_EXIT [setup-fn] [args...]; CONF, DRY_RUN and CP_FAIL may be set.
run() {
  local name="$1" v4="$2" v6="$3" want="$4" setup="${5:-}"
  shift 5 || shift $#
  local d="$WORK/$name"
  mkdir -p "$d/state" "$d/nft"
  printf '%s\n' "$CHAIN" >"$d/nft/chain"
  [ -n "$setup" ] && "$setup" "$d"
  local got=0
  PATH="$WORK/bin:$PATH" FEEDS="$f" NFT_STATE="$d/nft" STATE_DIR="$d/state" \
    NFTABLES_CONF="${CONF:-$SHIPPED_CONF}" \
    CF_IPS_V4_URL="https://x/$v4" CF_IPS_V6_URL="https://x/$v6" \
    bash "$SCRIPT" "$@" 2>"$d/err" || got=$?
  if [ "$got" != "$want" ]; then
    echo "FAIL $name: exit $got, expected $want"
    sed 's/^/    /' "$d/err"
    fails=$((fails + 1))
  else
    echo "ok   $name (exit $got)"
  fi
  LAST="$d"
}
expect() { # expect DESCRIPTION COMMAND
  if ! eval "$2"; then
    echo "FAIL $(basename "$LAST"): $1"
    sed 's/^/    /' "$LAST/err"
    fails=$((fails + 1))
  fi
}
applies() { [ -f "$1/nft/applies" ] && wc -l <"$1/nft/applies" | tr -d ' ' || echo 0; }
said() { grep -q "$1" "$LAST/err"; }

# A previous verified run, reused as the starting state of later scenarios.
run baseline good4 good6 0
PREV="$LAST/state/cloudflare.nft"
expect "last good written after live verify" '[ -s "$LAST/state/cloudflare.nft.last-good" ]'
expect "live sets equal the feed" 'diff -q "$LAST/nft/cloudflare_v4" "$f/good4" >/dev/null'
expect "no temp files left" '[ -z "$(ls -A "$LAST/state" | grep -v "^cloudflare.nft")" ]'

seed() { # previous verified state on disk and live
  "$REAL_CP" "$PREV" "$1/state/cloudflare.nft"
  "$REAL_CP" "$PREV" "$1/state/cloudflare.nft.last-good"
  "$REAL_CP" "$WORK/baseline/nft/cloudflare_v4" "$WORK/baseline/nft/cloudflare_v6" "$1/nft/"
}
add_rule() { sed -i "s/^\t\tlimit rate 5/\t\t$2\n&/" "$1/nft/chain"; }
seeded() { seed "$1"; }
extra443() { seed "$1"; add_rule "$1" 'tcp dport 443 accept'; }
jumprule() { seed "$1"; add_rule "$1" 'jump allow_all'; }
udp443() { seed "$1"; add_rule "$1" 'udp dport 443 accept'; }
dup443() { seed "$1"; add_rule "$1" 'tcp dport 443 ip saddr @cloudflare_v4 accept'; }
public_ssh() { seed "$1"; add_rule "$1" 'iifname "eth0" tcp dport 22 accept'; }
no_vpn_rule() { seed "$1"; sed -i '/iifname "wg0" tcp dport 22 accept/d' "$1/nft/chain"; }
wrong_udp() { seed "$1"; sed -i 's/udp dport 51820 accept/udp dport 51821 accept/' "$1/nft/chain"; }
reordered() { seed "$1"; sed -i '/ct state invalid drop/d' "$1/nft/chain"; add_rule "$1" 'ct state invalid drop'; }
nopolicy() { seed "$1"; sed -i 's/policy drop/policy accept/' "$1/nft/chain"; }
dormant() { seed "$1"; touch "$1/nft/dormant"; }
notable() { seed "$1"; touch "$1/nft/notable"; }
stale() { seed "$1"; echo '198.51.100.0/24' >>"$1/nft/cloudflare_v4"; }
stalesticky() { stale "$1"; touch "$1/nft/sticky"; }
nochain() { seed "$1"; rm "$1/nft/chain"; }
checkfail() { seed "$1"; touch "$1/nft/check-fail"; }
fresh_checkfail() { touch "$1/nft/check-fail"; }
tailscale_live() { seed "$1"; sed -i -e '/udp dport 51820 accept/d' -e 's/iifname "wg0"/iifname "tailscale0"/' "$1/nft/chain"; }
truncated_good() { seed "$1"; head -c 200 "$PREV" >"$1/state/cloudflare.nft.last-good"; }
truncated_good_loadfail() { truncated_good "$1"; touch "$1/nft/load-fail"; }
# A valid last good copy that differs from the include, so any replacement of the include shows.
alt_good() { seed "$1"; sed -i '1s/.*/# older verified list/' "$1/state/cloudflare.nft.last-good"; }
good_load_fails() { alt_good "$1"; touch "$1/nft/load-fail"; }

run unchanged_ok good4 good6 0 seeded
expect "no reload when live matches" '[ "$(applies "$LAST")" = 0 ]'
run equivalent_v6_spelling good4 spelled6 0 seeded

# Table and chain must be active and exactly the shipped rules.
run dormant_table good4 good6 1 dormant
expect "reported dormant" 'said dormant'
run table_missing good4 good6 1 notable
run extra_unrestricted_443_unchanged good4 good6 1 extra443
expect "re-applied once" '[ "$(applies "$LAST")" = 1 ]'
run extra_unrestricted_443_new_list other4 good6 1 extra443
expect "last good kept on failed verify" 'cmp -s "$LAST/state/cloudflare.nft.last-good" "$PREV"'
expect "include restored to last good" 'cmp -s "$LAST/state/cloudflare.nft" "$PREV"'
run ssh_on_public_interface good4 good6 1 public_ssh
run vpn_ssh_rule_missing good4 good6 1 no_vpn_rule
run wrong_wireguard_port good4 good6 1 wrong_udp
run rules_reordered good4 good6 1 reordered
run jump_rule good4 good6 1 jumprule
run udp_443 good4 good6 1 udp443
run duplicate_cf_rule good4 good6 1 dup443
run policy_accept good4 good6 1 nopolicy
run chain_not_loaded good4 good6 1 nochain
CONF="$TAILSCALE_CONF" run tailscale_conf_ok good4 good6 0 tailscale_live
CONF="$TAILSCALE_CONF" run tailscale_conf_with_wireguard_rule good4 good6 1 seeded

# Live sets must equal the validated list.
run stale_cidr_reapplied good4 good6 0 stale
expect "stale CIDR triggered one re-apply" '[ "$(applies "$LAST")" = 1 ]'
expect "stale CIDR gone after re-apply" '! grep -q 198.51.100.0 "$LAST/nft/cloudflare_v4"'
run stale_cidr_persists good4 good6 1 stalesticky

# Feed parsing.
run malformed_v6_too_many_groups good4 toomany6 1 seeded
expect "last good intact" 'cmp -s "$LAST/state/cloudflare.nft.last-good" "$PREV"'
expect "include intact" 'cmp -s "$LAST/state/cloudflare.nft" "$PREV"'
run malformed_v6_bad_hex good4 badhex6 1 seeded
run malformed_v6_two_gaps good4 twogaps6 1 seeded
run v4_host_bits hostbits4 good6 1 seeded
run broad_v4 broad4 good6 1 seeded
run total_space_v4 space4 good6 1 seeded
run broad_v6 good4 broad6 1 seeded

# Candidate, recovery and write safety.
run nft_check_fails other4 good6 1 checkfail
expect "last good intact" 'cmp -s "$LAST/state/cloudflare.nft.last-good" "$PREV"'
expect "include intact" 'cmp -s "$LAST/state/cloudflare.nft" "$PREV"'
run truncated_last_good_rejected good4 badhex6 1 truncated_good
expect "include untouched" 'cmp -s "$LAST/state/cloudflare.nft" "$PREV"'
expect "reported rejected last good" 'said "rejected by nft -c"'
expect "nothing loaded" '[ "$(applies "$LAST")" = 0 ]'
run restore_replaces_include good4 badhex6 1 alt_good
expect "include replaced by the checked last good copy" 'cmp -s "$LAST/state/cloudflare.nft" "$LAST/state/cloudflare.nft.last-good"'
run last_good_load_fails good4 badhex6 1 good_load_fails
expect "include untouched after rejected load" 'cmp -s "$LAST/state/cloudflare.nft" "$PREV"'
CP_FAIL=1 run interrupted_last_good_write other4 good6 1 seeded
expect "old last good intact" 'cmp -s "$LAST/state/cloudflare.nft.last-good" "$PREV"'
expect "no partial temp file left" '[ -z "$(ls -A "$LAST/state" | grep publish)" ]'
CP_FAIL=1 run interrupted_restore_write good4 badhex6 1 alt_good
expect "include intact" 'cmp -s "$LAST/state/cloudflare.nft" "$PREV"'
DRY_RUN=1 run dry_run_check_fails_first_install good4 good6 1 fresh_checkfail
expect "no include written" '[ ! -e "$LAST/state/cloudflare.nft" ]'
DRY_RUN=1 run dry_run_first_install good4 good6 0
expect "include written" '[ -s "$LAST/state/cloudflare.nft" ]'
expect "no last good before a live verify" '[ ! -e "$LAST/state/cloudflare.nft.last-good" ]'
expect "nothing loaded" '[ "$(applies "$LAST")" = 0 ]'
DRY_RUN=1 run dry_run_check_fails_rerun other4 good6 1 checkfail
expect "include intact" 'cmp -s "$LAST/state/cloudflare.nft" "$PREV"'
expect "last good intact" 'cmp -s "$LAST/state/cloudflare.nft.last-good" "$PREV"'

run verify_only_ok x x 0 seeded --verify
run verify_only_dormant x x 1 dormant --verify
run verify_only_public_ssh x x 1 public_ssh --verify
run verify_only_stale x x 1 stale --verify

if [ "$fails" -ne 0 ]; then
  echo "FAILED: $fails"
  exit 1
fi
echo "PASS: update-cloudflare-ips.sh offline scenarios"
