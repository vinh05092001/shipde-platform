#!/usr/bin/env bash
set -euo pipefail
# shellcheck source-path=SCRIPTDIR
source "$(dirname "$0")/lib/runtime.sh"
# shellcheck disable=SC1091
source "$KIT/lib/releases.sh"
host
umask 077
case ${1:-} in
  boot|live) recover_switch "$1" ;;
  activate) activate "$2" ;;
  *) exit 2 ;;
esac
