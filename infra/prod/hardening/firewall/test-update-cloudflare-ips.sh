#!/usr/bin/env bash
# Offline scenarios for update-cloudflare-ips.sh with stubbed curl and a stateful stubbed nft.
# Run: bash infra/prod/hardening/firewall/test-update-cloudflare-ips.sh   (prints PASS or exits 1)
set -euo pipefail

SCRIPT="$(cd "$(dirname "$0")" && pwd)/update-cloudflare-ips.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/bin" "$WORK/feeds"

cat >"$WORK/bin/curl" <<'EOF'
#!/usr/bin/env bash
f="$FEEDS/${!###*/}"
[ -f "$f" ] && cat "$f" || exit 22
EOF

# Stateful nft: $NFT_STATE/{chain,cloudflare_v4,cloudflare_v6} model the kernel.
# Flags: check-fail (nft -c fails), sticky (loads do not change the sets), applies (load count).
cat >"$WORK/bin/nft" <<'EOF'
#!/usr/bin/env bash
s="$NFT_STATE"
if [ "$1" = "-c" ]; then [ -e "$s/check-fail" ] && exit 1; exit 0; fi
if [ "$1" = "-f" ]; then
  echo x >>"$s/applies"
  [ -e "$s/sticky" ] && exit 0
  for set in cloudflare_v4 cloudflare_v6; do
    sed -n "s/^add element inet shipde_edge $set { \(.*\) }\$/\1/p" "$2" | tr ',' '\n' |
      sed 's/^ *//;/^$/d' >"$s/$set"
  done
  exit 0
fi
if [ "$1 $2" = "list chain" ]; then [ -f "$s/chain" ] && cat "$s/chain" && exit 0; exit 1; fi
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
chmod +x "$WORK/bin/curl" "$WORK/bin/nft"

CHAIN='table inet shipde_edge {
	chain input {
		type filter hook input priority filter; policy drop;
		ct state established,related accept
		ct state invalid drop
		iif "lo" accept
		icmp type { destination-unreachable, time-exceeded, echo-request } limit rate 10/second burst 5 packets accept
		icmpv6 type { destination-unreachable, packet-too-big, time-exceeded, parameter-problem, echo-request, nd-router-advert, nd-neighbor-solicit, nd-neighbor-advert } accept
		udp dport 51820 accept
		iifname "wg0" tcp dport 22 accept
		tcp dport 443 ip saddr @cloudflare_v4 accept
		tcp dport 443 ip6 saddr @cloudflare_v6 accept
		limit rate 5/second burst 5 packets log prefix "shipde-drop " level info
	}
}'

f="$WORK/feeds"
printf '173.245.48.0/20\n103.21.244.0/22\n141.101.64.0/18\n104.16.0.0/13\n172.64.0.0/13\n162.158.0.0/15\n' >"$f/good4"
printf '2400:cb00::/32\n2606:4700::/32\n2a06:98c0::/29\n' >"$f/good6"
printf '173.245.48.0/20\n103.21.244.0/22\n141.101.64.0/18\n104.16.0.0/13\n104.24.0.0/14\n104.24.0.0/14\n' >"$f/dup4"
printf '2400:CB00:0::/32\n2606:4700:0:0:0:0:0:0/32\n2a06:98c0::/29\n' >"$f/spelled6"
printf '173.245.48.0/20\n103.21.244.0/22\n141.101.64.0/18\n104.16.0.0/13\n1.0.0.0/1\n' >"$f/broad4"
printf '173.245.48.0/20\n104.16.0.0/12\n105.16.0.0/12\n106.16.0.0/12\n107.16.0.0/12\n' >"$f/space4"
printf '173.245.48.0/20\n103.21.244.0/22\n141.101.64.0/18\n104.16.0.1/13\n172.64.0.0/13\n' >"$f/hostbits4"
printf '2400:cb00::/32\n2606:4700::/32\n2a06::/16\n' >"$f/broad6"
printf '2400:cb00::/32\n2606:4700:1:2:3:4:5:6:7/32\n2a06:98c0::/29\n' >"$f/toomany6"
printf '2400:cb00::/32\n2606:47g0::/32\n2a06:98c0::/29\n' >"$f/badhex6"
printf '2400:cb00::/32\n2606::4700::/32\n2a06:98c0::/29\n' >"$f/twogaps6"

fails=0
# run NAME V4 V6 EXPECTED_EXIT [setup-fn] [args...]
run() {
  local name="$1" v4="$2" v6="$3" want="$4" setup="${5:-}"
  shift 5 || shift $#
  local d="$WORK/$name"
  mkdir -p "$d/state" "$d/nft"
  printf '%s\n' "$CHAIN" >"$d/nft/chain"
  [ -n "$setup" ] && "$setup" "$d"
  local got=0
  PATH="$WORK/bin:$PATH" FEEDS="$f" NFT_STATE="$d/nft" STATE_DIR="$d/state" \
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
expect() { # expect DESCRIPTION COMMAND...
  if ! eval "$2"; then
    echo "FAIL $LAST: $1"
    fails=$((fails + 1))
  fi
}
applies() { [ -f "$1/nft/applies" ] && wc -l <"$1/nft/applies" | tr -d ' ' || echo 0; }

# A previous verified run, reused as the starting state of later scenarios.
run baseline good4 good6 0
PREV="$LAST/state/cloudflare.nft"
expect "last good written after live verify" '[ -s "$LAST/state/cloudflare.nft.last-good" ]'
expect "live sets equal the feed" 'diff -q "$LAST/nft/cloudflare_v4" "$f/good4" >/dev/null'

seed() { # previous verified state on disk and live
  cp "$PREV" "$1/state/cloudflare.nft"
  cp "$PREV" "$1/state/cloudflare.nft.last-good"
  cp "$WORK/baseline/nft/cloudflare_v4" "$WORK/baseline/nft/cloudflare_v6" "$1/nft/"
}
extra443() { seed "$1"; sed -i 's/^\t\tlimit rate 5/\t\ttcp dport 443 accept\n&/' "$1/nft/chain"; }
jumprule() { seed "$1"; sed -i 's/^\t\tlimit rate 5/\t\tjump allow_all\n&/' "$1/nft/chain"; }
udp443() { seed "$1"; sed -i 's/^\t\tlimit rate 5/\t\tudp dport 443 accept\n&/' "$1/nft/chain"; }
dup443() { seed "$1"; sed -i 's/^\t\tlimit rate 5/\t\ttcp dport 443 ip saddr @cloudflare_v4 accept\n&/' "$1/nft/chain"; }
nopolicy() { seed "$1"; sed -i 's/policy drop/policy accept/' "$1/nft/chain"; }
stale() { seed "$1"; echo '198.51.100.0/24' >>"$1/nft/cloudflare_v4"; }
stalesticky() { stale "$1"; touch "$1/nft/sticky"; }
nochain() { seed "$1"; rm "$1/nft/chain"; }
checkfail() { seed "$1"; touch "$1/nft/check-fail"; }
fresh_checkfail() { touch "$1/nft/check-fail"; }
seeded() { seed "$1"; }

run unchanged_ok good4 good6 0 seeded
expect "no reload when live matches" '[ "$(applies "$LAST")" = 0 ]'
run extra_unrestricted_443_unchanged good4 good6 1 extra443
expect "re-applied once" '[ "$(applies "$LAST")" = 1 ]'
run extra_unrestricted_443_new_list dup4 good6 1 extra443
expect "last good kept on failed verify" 'cmp -s "$LAST/state/cloudflare.nft.last-good" "$PREV"'
expect "include restored to last good" 'cmp -s "$LAST/state/cloudflare.nft" "$PREV"'
run jump_rule good4 good6 1 jumprule
run udp_443 good4 good6 1 udp443
run duplicate_cf_rule good4 good6 1 dup443
run policy_accept good4 good6 1 nopolicy
run stale_cidr_reapplied good4 good6 0 stale
expect "stale CIDR triggered one re-apply" '[ "$(applies "$LAST")" = 1 ]'
expect "stale CIDR gone after re-apply" '! grep -q 198.51.100.0 "$LAST/nft/cloudflare_v4"'
run stale_cidr_persists good4 good6 1 stalesticky
run chain_not_loaded good4 good6 1 nochain
run equivalent_v6_spelling good4 spelled6 0 seeded

run malformed_v6_too_many_groups good4 toomany6 1 seeded
expect "last good intact" 'cmp -s "$LAST/state/cloudflare.nft.last-good" "$PREV"'
expect "include intact" 'cmp -s "$LAST/state/cloudflare.nft" "$PREV"'
expect "nothing loaded" '[ "$(applies "$LAST")" = 1 ]' # keep_last_good re-applies the last good list
run malformed_v6_bad_hex good4 badhex6 1 seeded
run malformed_v6_two_gaps good4 twogaps6 1 seeded
run v4_host_bits hostbits4 good6 1 seeded
run broad_v4 broad4 good6 1 seeded
run total_space_v4 space4 good6 1 seeded
run broad_v6 good4 broad6 1 seeded

run nft_check_fails dup4 good6 1 checkfail
expect "last good intact" 'cmp -s "$LAST/state/cloudflare.nft.last-good" "$PREV"'
expect "include intact" 'cmp -s "$LAST/state/cloudflare.nft" "$PREV"'
DRY_RUN=1 run dry_run_check_fails_first_install good4 good6 1 fresh_checkfail
expect "no include written" '[ ! -e "$LAST/state/cloudflare.nft" ]'
DRY_RUN=1 run dry_run_first_install good4 good6 0
expect "include written" '[ -s "$LAST/state/cloudflare.nft" ]'
expect "no last good before a live verify" '[ ! -e "$LAST/state/cloudflare.nft.last-good" ]'
expect "nothing loaded" '[ "$(applies "$LAST")" = 0 ]'
DRY_RUN=1 run dry_run_check_fails_rerun dup4 good6 1 checkfail
expect "include restored to last good" 'cmp -s "$LAST/state/cloudflare.nft" "$PREV"'
expect "last good intact" 'cmp -s "$LAST/state/cloudflare.nft.last-good" "$PREV"'

run verify_only_ok x x 0 seeded --verify
run verify_only_extra_443 x x 1 extra443 --verify
run verify_only_stale x x 1 stale --verify

if [ "$fails" -ne 0 ]; then
  echo "FAILED: $fails"
  exit 1
fi
echo "PASS: update-cloudflare-ips.sh offline scenarios"
