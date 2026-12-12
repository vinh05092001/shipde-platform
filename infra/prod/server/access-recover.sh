#!/usr/bin/env bash
set -euo pipefail
# shellcheck source-path=SCRIPTDIR
source "$(dirname "$0")/lib/runtime.sh"
# shellcheck disable=SC1091
source "$KIT/lib/access-guard.sh"
host
[[ $# == 1 && ( $1 == boot || $1 == live ) ]] || exit 2
recover_access "$1"
