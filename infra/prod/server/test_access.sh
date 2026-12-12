#!/usr/bin/env bash
set -euo pipefail
KIT=$(cd "$(dirname "$0")" && pwd)
ETC=$(mktemp -d)
trap 'rm -rf -- "$ETC"' EXIT
CONTROL=/usr/local/lib/shipde-server
# shellcheck disable=SC1091
source "$KIT/lib/access-guard.sh"
# shellcheck disable=SC1091
source "$KIT/lib/access.sh"
die() { echo "$*" >&2; exit 1; }

config="$ETC/wg0.conf"
printf '[Interface]\nListenPort = 51820 # fixed\n[Peer]\n' >"$config"
[[ $(wireguard_port "$config" 51820) == 51820 ]]
if wireguard_port "$config" 51821; then exit 1; fi
for value in '' 'ListenPort = 0' 'ListenPort = 65536' 'ListenPort = 443' $'ListenPort=51820\nListenPort=51820'; do
  printf '[Interface]\n%s\n[Peer]\nListenPort = 51820\n' "$value" >"$config"
  if wireguard_port "$config" 51820; then exit 1; fi
done

access_files=("$ETC/sshd" "$ETC/nftables" "$ETC/fail2ban")
printf '%s\n' old-ssh >"$ETC/sshd"
printf '%s\n' old-firewall >"$ETC/nftables"
ADMIN_IFACE=tailscale0
ticks=100
access_ticks() { printf '%s\n' "$ticks"; }
systemctl() {
  printf '%s\n' "$*" >>"$ETC/calls"
  case $1 in
    is-enabled|is-active) [[ $3 == nftables ]] ;;
  esac
}
systemd-run() { printf '%s\n' "$@" >>"$ETC/timer"; }
nft() {
  if [[ $1 == list ]]; then printf '%s\n' 'table inet original {}'; else
    grep -Fxq 'table inet original {}' "${@: -1}"
  fi
}
sshd() { [[ $1 == -t ]]; }
verify_admin() { [[ $ADMIN_IFACE == tailscale0 ]]; admin_start=$login_ticks; }
ssh_policy() { return 0; }
verify_firewall() { return 0; }

arm_access_restore
grep -Fxq -- '--on-active=10min' "$ETC/timer"
grep -Fxq -- "$CONTROL/access-recover.sh" "$ETC/timer"
grep -Fxq 'old-ssh' "$access_state/file-0"
printf '%s\n' hardened >"$ETC/sshd"
printf '%s\n' hardened >"$ETC/nftables"
printf '%s\n' hardened >"$ETC/fail2ban"
login_ticks=99
if (confirm_access) 2>/dev/null; then exit 1; fi
printf '%s\n' 200 >"$access_state/ready"
ticks=220 login_ticks=200
if (confirm_access) 2>/dev/null; then exit 1; fi
[[ -d $access_state ]]
if grep -Fq "stop $access_unit.timer" "$ETC/calls"; then exit 1; fi
restore_access live
grep -Fxq old-ssh "$ETC/sshd"
grep -Fxq old-firewall "$ETC/nftables"
[[ ! -e $ETC/fail2ban && ! -d $access_state ]]

arm_access_restore
printf '%s\n' 240 >"$access_state/ready"
login_ticks=245
ticks=$(cat "$access_state/deadline")
if (confirm_access) 2>/dev/null; then exit 1; fi
ticks=250
confirm_access
grep -Fxq "stop $access_unit.timer" "$ETC/calls"
[[ ! -d $access_state ]]

arm_access_restore
printf '%s\n' hardened-again >"$ETC/sshd"
printf '%s\n' hardened-again >"$ETC/nftables"
before=$(cat "$ETC/calls")
restore_access boot
grep -Fxq old-ssh "$ETC/sshd"
grep -Fxq old-firewall "$ETC/nftables"
[[ $(cat "$ETC/calls") == "$before"$'\nis-enabled --quiet fail2ban\nis-enabled --quiet shipde-cloudflare-ips.timer' ]]
grep -Fxq 'Before=ssh.service ssh.socket nftables.service network-pre.target' \
  "$KIT/units/shipde-access-recover.service"
echo 'PASS: fixed WireGuard ListenPort, recovery snapshot, and confirmation only from a fresh session.'
