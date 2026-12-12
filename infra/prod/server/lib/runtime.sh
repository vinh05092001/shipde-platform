#!/usr/bin/env bash
# Shared paths. A prefixed filesystem is for offline previews only.
KIT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
PROD=$(cd "$KIT/.." && pwd -P)
HARD="$PROD/hardening"
REC="$PROD/recovery"
ETC="${ROOT_PREFIX:-}/etc/shipde"
BASE="${ROOT_PREFIX:-}/opt/shipde"
UNITS=/etc/systemd/system
die() { printf 'Lỗi: %s\n' "$*" >&2; exit 1; }
host() {
  [[ $EUID == 0 ]] || die 'Hãy chạy bằng sudo.'
  [[ -z ${ROOT_PREFIX:-} ]] || die 'ROOT_PREFIX chỉ dành cho chạy thử.'
  # shellcheck disable=SC1091
  . /etc/os-release
  [[ $ID == ubuntu && $VERSION_ID == 24.04 ]] || die 'Cần Ubuntu 24.04.'
}
lock_host() {
  exec 9>/run/lock/shipde-server.lock
  flock -n 9 || die 'Đang có lệnh cài đặt/triển khai khác.'
}
http_ok() {
  local status
  status=$(curl --noproxy '*' --max-time 3 -s -o /dev/null -w '%{http_code}' "$1") && [[ $status == 200 ]]
}
