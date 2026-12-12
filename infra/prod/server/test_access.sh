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
    show)
      case $2 in
        shipde-cloudflare-ips.timer) echo not-found ;;
        shipde-access-mutate.service) if [[ -e $ETC/hung ]]; then echo loaded; else echo not-found; fi ;;
        *) echo loaded ;;
      esac ;;
    stop)
      if [[ $2 == shipde-cloudflare-ips.timer ]]; then return 5; fi
      if [[ $2 == fail2ban && -e $ETC/stop-failed ]]; then return 1; fi
      if [[ $2 == shipde-access-mutate.service ]]; then rm -f "$ETC/hung"; fi ;;
  esac
}
systemd-run() { printf '%s\n' "$@" >>"$ETC/transient"; }
nft() {
  if [[ $1 == list ]]; then printf '%s\n' 'table inet original {}'; else
    grep -Fxq 'table inet original {}' "${@: -1}"
  fi
}
sshd() { [[ $1 == -t ]]; }
ssh_policy() { return 0; }
verify_firewall() { return 0; }
access_lock() { [[ ! -e $ETC/hung ]]; }

arm_access_restore
grep -Fxq -- '--on-active=10min' "$ETC/transient"
grep -Fxq -- "$CONTROL/access-recover.sh" "$ETC/transient"
grep -Fxq 'old-ssh' "$access_state/file-0"
printf '%s\n' hardened >"$ETC/sshd"
printf '%s\n' hardened >"$ETC/nftables"
printf '%s\n' hardened >"$ETC/fail2ban"
admin_start=99
if (confirm_access) 2>/dev/null; then exit 1; fi
printf '%s\n' 200 >"$access_state/ready"
ticks=220 admin_start=200
if (confirm_access) 2>/dev/null; then exit 1; fi
[[ -d $access_state ]]
if grep -Fq "stop $access_unit.timer" "$ETC/calls"; then exit 1; fi
touch "$ETC/stop-failed"
if recover_access live; then exit 1; fi
[[ -d $access_state ]]
rm "$ETC/stop-failed"
recover_access live
grep -Fxq old-ssh "$ETC/sshd"
grep -Fxq old-firewall "$ETC/nftables"
[[ ! -e $ETC/fail2ban && ! -d $access_state ]]
if grep -Fxq 'stop shipde-cloudflare-ips.timer' "$ETC/calls"; then exit 1; fi

# Simulate a stalled mutator holding the lock until systemd stops its whole cgroup.
HARD="$ETC/hardening"
admin_connection='user=admin' admin_peer=127.0.0.1
run_access_operation harden
grep -Fxq -- '--unit=shipde-access-mutate.service' "$ETC/transient"
grep -Fxq -- 'RuntimeMaxSec=2min' "$ETC/transient"
grep -Fxq -- 'KillMode=control-group' "$ETC/transient"
grep -Fxq -- 'KillSignal=SIGKILL' "$ETC/transient"
arm_access_restore
printf '%s\n' hardened >"$ETC/sshd"
touch "$ETC/hung"
recover_access live
grep -Fxq 'stop shipde-access-mutate.service' "$ETC/calls"
grep -Fxq old-ssh "$ETC/sshd"
[[ ! -d $access_state ]]

arm_access_restore
printf '%s\n' 240 >"$access_state/ready"
admin_start=245
ticks=$(cat "$access_state/deadline")
if (confirm_access) 2>/dev/null; then exit 1; fi
ticks=250
verify_firewall() { ticks=$(cat "$access_state/deadline"); }
if (confirm_access) 2>/dev/null; then exit 1; fi
[[ -d $access_state ]]
verify_firewall() { return 0; }
confirm_access
grep -Fxq "stop $access_unit.timer" "$ETC/calls"
[[ ! -d $access_state ]]

arm_access_restore
printf '%s\n' hardened-again >"$ETC/sshd"
printf '%s\n' hardened-again >"$ETC/nftables"
before=$(cat "$ETC/calls")
recover_access boot
grep -Fxq old-ssh "$ETC/sshd"
grep -Fxq old-firewall "$ETC/nftables"
[[ $(cat "$ETC/calls") == "$before"$'\nis-enabled --quiet fail2ban\nis-enabled --quiet shipde-cloudflare-ips.timer' ]]
grep -Fxq 'Before=ssh.service ssh.socket nftables.service network-pre.target' \
  "$KIT/units/shipde-access-recover.service"
echo 'PASS: access recovery with an absent timer or stalled hardening, and confirmation from a fresh session.'
