#!/usr/bin/env bash
set -euo pipefail
# shellcheck source-path=SCRIPTDIR
source "$(dirname "$0")/lib/runtime.sh"
# shellcheck disable=SC1091
source "$KIT/lib/releases.sh"
# shellcheck disable=SC1091
source "$KIT/lib/migrations.sh"
host
lock_host
recover_pending_activation
target=$(release_link previous)
[[ -n $target ]] || die 'Chưa có bản phát hành trước để quay lại.'
head=$(migration_head) || die 'Không xác minh được migration hiện tại. Dừng quay lại bản cũ.'
rollback_compatible "$target" "$head" ||
  die 'Bản trước nằm ngoài phạm vi quay lại an toàn của schema hiện tại. Xem README.md.'
run_activation "$target"
printf 'Đã quay lại %s\n' "${target##*/}"
