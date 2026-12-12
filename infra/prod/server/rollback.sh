#!/usr/bin/env bash
set -euo pipefail
# shellcheck source-path=SCRIPTDIR
source "$(dirname "$0")/lib/runtime.sh"
# shellcheck disable=SC1091
source "$KIT/lib/releases.sh"
host
lock_host
recover_switch
target=$(release_link previous)
[[ -n $target ]] || die 'Chưa có bản phát hành trước để quay lại.'
activate "$target"
printf 'Đã quay lại %s\n' "${target##*/}"
