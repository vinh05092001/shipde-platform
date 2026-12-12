#!/usr/bin/env bash
set -euo pipefail
set +x
# shellcheck source-path=SCRIPTDIR
source "$(dirname "$0")/lib/runtime.sh"
# shellcheck disable=SC1090,SC1091
for library in access-guard access; do source "$KIT/lib/$library.sh"; done
host
umask 077
HARD=$2
TMP=$RUNTIME_DIRECTORY
read -r ADMIN_IFACE admin_connection admin_peer WG_PORT admin_start
access_lock
case $1 in
  harden)
    arm_access_restore
    ssh_access
    firewall
    access_ticks >"$access_state/ready" ;;
  confirm) confirm_access ;;
  *) exit 2 ;;
esac
