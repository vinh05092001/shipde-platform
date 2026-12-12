#!/usr/bin/env bash
# Shared paths. A prefixed filesystem is for offline previews only.
KIT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
PROD=$(cd "$KIT/.." && pwd -P)
HARD="$PROD/hardening"
REC="$PROD/recovery"
ETC="${ROOT_PREFIX:-}/etc/shipde"
BASE="${ROOT_PREFIX:-}/opt/shipde"
UNITS=/etc/systemd/system
CONTROL=/usr/local/lib/shipde-server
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
install_control() {
  local entry=$1
  shift
  install -d -m 0755 "$CONTROL/lib"
  install -m 0644 "$KIT/$entry" "$CONTROL/"
  install -m 0644 "$KIT/lib/runtime.sh" "$CONTROL/lib/"
  for entry in "$@"; do
    install -m 0644 "$KIT/lib/$entry" "$CONTROL/lib/"
  done
}
http_ok() {
  local status
  status=$(curl --noproxy '*' --max-time 3 -s -o /dev/null -w '%{http_code}' "$1") && [[ $status == 200 ]]
}
