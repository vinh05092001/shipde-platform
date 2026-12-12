#!/usr/bin/env bash
set -euo pipefail
set +x
# shellcheck source-path=SCRIPTDIR
source "$(dirname "$0")/lib/runtime.sh"
host
failed=0
check() {
  local label=$1
  shift
  if "$@"; then printf 'OK    %s\n' "$label"; else printf 'LỖI   %s\n' "$label"; failed=1; fi
}
for svc in ssh fail2ban nftables postgresql@16-main pgbouncer redis-server minio nginx caddy \
  shipde-release-recover shipde-worker shipde-api shipde-web minio-offsite-mirror shipde-cloudflare-ips.timer \
  pgbackrest-full.timer pgbackrest-diff.timer pgbackrest-check.timer pg-restore-drill.timer \
  minio-offsite-verify.timer backup-alert.timer; do
  check "$svc" systemctl is-active --quiet "$svc"
done
check 'Đã xác nhận kết nối SSH mới' test ! -e "$ETC/.access-pending"
check 'Luật nftables và danh sách Cloudflare đang hoạt động' /usr/local/sbin/update-cloudflare-ips.sh --verify
listeners() {
  local sockets wg_port= proto addr peer proc port ip
  if [[ -s $ETC/host.env ]]; then
    # shellcheck disable=SC1091
    source "$ETC/host.env"
    if [[ $ADMIN_IFACE != tailscale0 ]]; then wg_port=$(wg show "$ADMIN_IFACE" listen-port) || return 1; fi
  fi
  sockets=$(ss -H -lntup) || return 1
  local bad=0
  while read -r proto _ _ _ addr peer proc; do
    [[ -n $peer ]] || continue
    port=${addr##*:}
    ip=${addr%:*}
    case $ip in 127.*|'[::1]') continue ;; esac
    case "$proto:$port" in
      tcp:443) [[ $proc != *'"nginx"'* ]] || continue ;;
      tcp:22) [[ $proc != *'"sshd"'* && $proc != *'"systemd"'* ]] || continue ;;
      udp:*) [[ -z $wg_port || $wg_port != "$port" ]] || continue
        if [[ ${ADMIN_IFACE:-} == tailscale0 && $proc == *'"tailscaled"'* ]]; then continue; fi ;;
    esac
    printf '  Cổng cần kiểm tra: %s %s\n' "$proto" "$addr"
    bad=1
  done <<<"$sockets"
  return "$bad"
}
check 'Các cổng nghe ngoài loopback (SSH chỉ được phép qua VPN theo nftables)' listeners
check 'API /health/ready' http_ok http://127.0.0.1:3001/health/ready
check 'Worker /health/ready' http_ok http://127.0.0.1:3002/health/ready
check 'Web HTTP 200' http_ok http://127.0.0.1:3000/
backup_age() {
  runuser -u postgres -- /usr/local/sbin/pgbackrest-env --stanza=shipde --output=json info |
    python3 -I -B -c '
import json, sys, time
sys.path.insert(0, sys.argv[1])
from backup_alert import evaluate_backups, FAIL
checks = evaluate_backups(json.load(sys.stdin), time.time(), [1, 2], 26, "shipde")
for check in checks:
    print(" ", check.detail)
sys.exit(any(check.status == FAIL for check in checks))
' "$REC/alerting"
}
check 'Bản sao PostgreSQL gần nhất trên từng kho' backup_age
mirror_success() {
  local entry
  entry=$(journalctl --quiet --no-pager --since '30 hours ago' -n 1 -o short-iso \
    MESSAGE_ID=39f53479d3a045ac8e11786248231fbf UNIT=minio-offsite-verify.service) || return 1
  [[ -n $entry ]] || return 1
  printf '  %s\n' "$entry"
}
check 'Lần đối chiếu MinIO ngoài máy thành công gần nhất (30 giờ)' mirror_success
for unit in pgbackrest-full pgbackrest-diff pgbackrest-check minio-offsite-verify pg-restore-drill backup-alert; do
  result=$(systemctl show "$unit.service" -p Result --value) || result=unknown
  check "Kết quả $unit" test "$result" = success
done
disk() {
  df -P / /opt/shipde /var/lib/postgresql /var/lib/pgbackrest /srv/minio |
    awk 'NR>1 {print " ", $6, $5; if ($5+0 >= 80) bad=1} END {exit bad}'
}
check 'Dung lượng đĩa dưới 80%' disk
exit "$failed"
