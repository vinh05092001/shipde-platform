#!/usr/bin/env bash
set -euo pipefail
set +x
# shellcheck source-path=SCRIPTDIR
source "$(dirname "$0")/lib/runtime.sh"
# shellcheck disable=SC1090,SC1091
for library in packages access-guard access data services; do source "$KIT/lib/$library.sh"; done

if [[ $# == 1 && $1 == --confirm-access ]]; then
  host
  [[ -s $access_state/ready && -s $access_state/interface ]] ||
    die 'Chưa có lần cài SSH và tường lửa hoàn tất để xác nhận.'
  ADMIN_IFACE=$(cat "$access_state/interface")
  verify_admin
  run_access_operation confirm
  exit
fi

only= dry=0
while (($#)); do
  case $1 in
    --dry-run) dry=1; shift ;;
    --only) [[ $# -ge 2 && -n $2 ]] || die 'Thiếu tên bước.'; only=$2; shift 2 ;;
    *) die 'Cách dùng: install.sh [--dry-run] [--only tên-bước] hoặc install.sh --confirm-access' ;;
  esac
done

phase() {
  local name=$1 message=$2
  if [[ -z $only || $only == "$name" ]]; then
    printf '[%s] %s\n' "$name" "$message"
    if ((dry == 0)); then
      trap 'printf "Bước %s thất bại. Kiểm tra cấu hình và chạy lại bước này.\n" "$name" >&2' ERR
      case $name in
        ingress|backup)
          [[ -r $ETC/host.env ]] || die 'Hãy chạy bước environment trước.'
          # shellcheck source=/dev/null
          source "$ETC/host.env" ;;
      esac
      "$name"
      trap - ERR
    fi
  fi
}
case $only in
  ssh_access|firewall) only=access ;;
  ''|packages|users|environment|access|bun_runtime|data|roles|units|caddy|ingress|backup) ;;
  *) die 'Tên bước không hợp lệ. Xem install.sh --dry-run.' ;;
esac
if ((dry == 0)); then
  host
  lock_host
  if [[ -z $only || $only == access ]]; then
    [[ ! -e $access_state ]] || die 'Đang chờ xác nhận SSH mới. Dùng install.sh --confirm-access hoặc chờ tự khôi phục.'
  fi
  [[ -f $ETC/config.env && ! -L $ETC/config.env && $(stat -c %u:%a "$ETC/config.env") == 0:600 ]] ||
    die 'Cần /etc/shipde/config.env của root với quyền 0600. Xem README.md.'
  umask 077
  TMP=$(mktemp -d)
  trap 'rm -rf -- "$TMP"' EXIT
fi
phase packages 'Cài công cụ cơ bản và gói cập nhật bảo mật.'
phase users "Tạo tài khoản dịch vụ và thư mục $BASE/releases."
phase environment "Tạo các file môi trường trong $ETC, giữ khóa hiện có."
phase access 'Áp dụng SSH, fail2ban và nftables với hẹn giờ khôi phục. Xác nhận từ phiên SSH mới qua VPN.'
phase bun_runtime 'Kiểm tra SHA-256 và cài Bun 1.4.5.'
phase data 'Cài PostgreSQL 16, PgBouncer, Redis và MinIO trên loopback.'
phase roles 'Cấp tài khoản DB riêng, áp dụng giới hạn thời gian và cấu hình PgBouncer.'
phase units 'Cài các dịch vụ API, worker, web và nạp lại cấu hình systemd.'
phase caddy 'Kiểm tra SHA-256 và bật Caddy 2.11.9 trên loopback.'
phase ingress 'Kiểm tra chứng chỉ và bật nginx HTTPS với xác thực Cloudflare.'
phase backup 'Cài các dịch vụ sao lưu. Bật lịch đã có cấu hình tương ứng.'
