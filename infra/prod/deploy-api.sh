#!/usr/bin/env bash
# Start an already staged systemd slot. Never change the release link of the live slot.
set -Eeuo pipefail

fail() { printf '%s\n' "$*" >&2; exit 1; }

ready_count=${READY_SUCCESSES:-3}
ready_attempts=${READY_ATTEMPTS:-30}
probe_interval=${PROBE_INTERVAL_SECONDS:-2}
[[ $ready_count =~ ^[1-9][0-9]?$ && $ready_attempts =~ ^[1-9][0-9]?$ ]] ||
  fail 'Số lần kiểm tra phải từ 1 đến 99.'
[[ $probe_interval =~ ^(0|[1-9][0-9]?)$ ]] ||
  fail 'Khoảng chờ phải từ 0 đến 99 giây.'
(( ready_attempts >= ready_count )) || fail 'Số lượt thử ít hơn số kết quả đạt cần thiết.'

# Ignore curlrc and proxy env. Never follow redirects or send credentials.
request() {
  local url=$1
  shift
  curl -q --silent --show-error --noproxy '*' --proto '=http' \
    --connect-timeout 1 --max-time 2 --max-filesize 16384 \
    --output "$body" --write-out '%{http_code}' "$@" "$url"
}

health() {
  local code
  code=$(request "$1" 2>/dev/null) &&
    [[ $code == 200 ]] &&
    jq -e '.status == "ok" and .service == "api"' "$body" >/dev/null 2>&1
}

require_readiness() {
  local origin=$1 streak=0 attempt
  for (( attempt=1; attempt<=ready_attempts; attempt++ )); do
    if health "$origin/health/ready"; then
      streak=$((streak + 1))
      if (( streak >= ready_count )); then
        health "$origin/health/live" || fail 'Kiểm tra đọc /health/live không đạt.'
        return
      fi
    else
      streak=0
    fi
    if (( attempt < ready_attempts )); then sleep "$probe_interval"; fi
  done
  fail 'Không đủ số lần /health/ready đạt liên tiếp.'
}

edge_health() {
  local code
  code=$(request "http://127.0.0.1:$EDGE_PORT/api/v1/__shipde_deploy_probe_missing" \
    --header "Host: $API_HOST") &&
    [[ $code == 404 ]] &&
    jq -e '.error.code == "NOT_FOUND"' "$body" >/dev/null 2>&1
}

body=$(mktemp)
candidate_file= previous_file=
started=0 selected=0 committed=0

cleanup() {
  local rc=$?
  trap - EXIT HUP INT TERM
  if (( ! committed && selected )); then
    printf '%s\n' 'Khôi phục đích API trước khi dừng slot mới.' >&2
    if ! mv -f -- "$previous_file" "$selector" || ! caddy reload "${reload_args[@]}" ||
      ! health "http://127.0.0.1:$current_port/health/ready" || ! edge_health; then
      printf '%s\n' 'Không xác nhận được rollback; giữ cả hai slot và báo trực vận hành.' >&2
      rm -f -- "$body"
      return 1
    fi
  fi
  if (( ! committed && started )); then
    systemctl stop "$unit" || printf '%s\n' 'Không dừng được slot thử; kiểm tra systemd.' >&2
  fi
  if [[ -n $candidate_file ]]; then rm -f -- "$candidate_file"; fi
  if [[ -n $previous_file ]]; then rm -f -- "$previous_file"; fi
  rm -f -- "$body"
  return "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM

if [[ ${1:-} == --check-only ]]; then
  [[ $# == 2 && $2 =~ ^http://127\.0\.0\.1:[1-9][0-9]{0,4}$ ]] ||
    fail 'Cách dùng: deploy-api.sh --check-only http://127.0.0.1:PORT'
  (( ${2##*:} <= 65535 )) || fail 'Cổng không hợp lệ.'
  require_readiness "$2"
  printf '%s\n' 'Kiểm tra đạt. Không đổi systemd hoặc Caddy.'
  exit 0
fi

[[ $# == 1 && ( $1 == 3001 || $1 == 3002 ) ]] || fail 'Cách dùng: deploy-api.sh 3001|3002'
(( EUID == 0 )) || fail 'Chạy rollout bằng tài khoản quản trị trên máy đích.'
target=$1
unit="shipde-api-slot@$target.service"
selector=/etc/shipde/caddy-api-target.caddy
config=/etc/caddy/Caddyfile
admin=unix//run/caddy/shipde-admin.sock
[[ ${EDGE_API_TARGET:-} == "$selector" && ${EDGE_ADMIN:-} == "$admin" ]] ||
  fail 'Thiếu cấu hình quản trị Caddy qua socket hoặc tệp đích API.'
[[ ${API_HOST:-} =~ ^[a-zA-Z0-9.-]+$ && ${EDGE_PORT:-} =~ ^[1-9][0-9]{0,4}$ ]] ||
  fail 'API_HOST hoặc EDGE_PORT không hợp lệ.'
(( EDGE_PORT <= 65535 )) || fail 'EDGE_PORT không hợp lệ.'
[[ -S /run/caddy/shipde-admin.sock && -f $config && -f $selector && ! -L $selector ]] ||
  fail 'Chưa cài socket, Caddyfile hoặc tệp đích API.'

exec 9>/run/lock/shipde-api-rollout.lock
flock -n 9 || fail 'Một rollout khác đang chạy.'
current=$(<"$selector")
case "$current" in
  'to 127.0.0.1:3001') current_port=3001 ;;
  'to 127.0.0.1:3002') current_port=3002 ;;
  *) fail 'Tệp đích API không hợp lệ.' ;;
esac
[[ $target != "$current_port" ]] || fail 'Không được khởi động lại slot đang phục vụ.'
systemctl is-active --quiet "shipde-api-slot@$current_port.service" ||
  fail 'Slot đang phục vụ không chạy; xử lý sự cố trước.'
health "http://127.0.0.1:$current_port/health/ready" ||
  fail 'Slot trước chưa sẵn sàng làm đích rollback.'
case "$(systemctl show -p ActiveState --value "$unit")" in
  inactive|failed) ;;
  *) fail 'Slot đích còn chạy hoặc đang chuyển trạng thái; kiểm tra quá trình rút lưu lượng trước.' ;;
esac
[[ -L /opt/shipde/api-slots/$target && -r /opt/shipde/api-slots/$target/apps/api/dist/main.js ]] ||
  fail 'Chưa chuẩn bị bản phát hành tại slot đích.'

candidate_file=$(mktemp /etc/shipde/.caddy-api-candidate.XXXXXX)
previous_file=$(mktemp /etc/shipde/.caddy-api-previous.XXXXXX)
printf '%s\n' "$current" >"$previous_file"
printf 'to 127.0.0.1:%s\n' "$target" >"$candidate_file"
chmod 0644 "$previous_file" "$candidate_file"

# This command renders the candidate without changing the live selector or Caddy.
EDGE_API_TARGET="$candidate_file" caddy validate --config "$config" --adapter caddyfile
reload_args=(--config "$config" --adapter caddyfile --address "$admin")

started=1
systemctl start "$unit"
origin="http://127.0.0.1:$target"
require_readiness "$origin"

# Atomic selector replacement; roll back both the file and live config on failure.
selected=1
mv -f -- "$candidate_file" "$selector"
caddy reload "${reload_args[@]}"
health "$origin/health/ready" || fail 'Slot mới mất trạng thái sẵn sàng sau khi chuyển.'
edge_health || fail 'Edge không trả phản hồi kiểm tra của API.'

committed=1
printf 'Slot %s đã nhận lưu lượng. Giữ slot %s để rút lưu lượng và rollback.\n' \
  "$target" "$current_port"
