#!/usr/bin/env bash
access_state="$ETC/.access-pending"
access_unit=shipde-access-restore
access_files=(/etc/ssh/sshd_config.d/00-shipde-hardening.conf /etc/nftables.conf /etc/fail2ban/jail.d/shipde.local)
access_services=(nftables fail2ban shipde-cloudflare-ips.timer)

access_lock() {
  exec 8>/run/shipde-access.lock
  flock -x 8
}
access_ticks() {
  awk -v hz="$(getconf CLK_TCK)" '{printf "%.0f\n", int($1 * hz)}' /proc/uptime
}
arm_access_restore() {
  [[ ! -e $access_state ]] || die 'Đang chờ xác nhận SSH mới. Dùng install.sh --confirm-access hoặc chờ tự khôi phục.'
  local prep="$ETC/.access-prep" i svc
  rm -rf -- "$prep"
  (umask 077; mkdir "$prep")
  for i in "${!access_files[@]}"; do
    if [[ -e ${access_files[i]} || -L ${access_files[i]} ]]; then
      cp -a -- "${access_files[i]}" "$prep/file-$i"
    fi
  done
  for svc in "${access_services[@]}"; do
    if systemctl is-enabled --quiet "$svc"; then touch "$prep/$svc.enabled"; fi
    if systemctl is-active --quiet "$svc"; then touch "$prep/$svc.active"; fi
  done
  printf 'flush ruleset\n' >"$prep/live.nft"
  nft list ruleset >>"$prep/live.nft"
  nft -c -f "$prep/live.nft"
  printf '%s\n' "$ADMIN_IFACE" >"$prep/interface"
  printf '%s\n' "$(( $(access_ticks) + 600 * $(getconf CLK_TCK) ))" >"$prep/deadline"
  sync -f "$prep"
  systemd-run --quiet --collect --unit="$access_unit" --on-active=10min \
    --timer-property=AccuracySec=1s -p Type=exec -p Restart=on-failure -p RestartSec=10s \
    /bin/bash "$CONTROL/access-recover.sh" live
  mv -T "$prep" "$access_state"
  sync -f "$ETC"
}
clear_access_state() {
  rm -rf -- "$ETC/.access-done" || return 1
  mv -T "$access_state" "$ETC/.access-done" || return 1
  sync -f "$ETC" || return 1
  rm -rf -- "$ETC/.access-done"
}
restore_access() {
  local mode=$1 i path svc failed=0
  [[ -d $access_state ]] || return 0
  for i in "${!access_files[@]}"; do
    path=${access_files[i]}
    if [[ -e $access_state/file-$i || -L $access_state/file-$i ]]; then
      cp -aT --remove-destination "$access_state/file-$i" "$path" || failed=1
    else
      rm -f -- "$path" || failed=1
    fi
  done
  for svc in "${access_services[@]}"; do
    if [[ ! -e $access_state/$svc.enabled ]] && systemctl is-enabled --quiet "$svc"; then
      systemctl --no-reload disable "$svc" || failed=1
    fi
  done
  if [[ $mode == live ]]; then
    systemctl daemon-reload || failed=1
    for svc in "${access_services[@]}"; do
      if [[ ! -e $access_state/$svc.active ]]; then systemctl stop "$svc" || failed=1; fi
    done
    if [[ -e $access_state/fail2ban.active ]]; then systemctl restart fail2ban || failed=1; fi
    nft -f "$access_state/live.nft" || failed=1
    (sshd -t && systemctl reload ssh) || failed=1
  fi
  ((failed == 0)) || return 1
  clear_access_state
  printf '%s\n' 'Đã khôi phục cấu hình SSH và tường lửa trước khi cài.'
}
confirm_access() {
  [[ -s $access_state/ready && -s $access_state/deadline ]] ||
    die 'Chưa có lần cài SSH và tường lửa hoàn tất để xác nhận.'
  ADMIN_IFACE=$(cat "$access_state/interface")
  verify_admin
  local ready deadline
  ready=$(cat "$access_state/ready")
  deadline=$(cat "$access_state/deadline")
  [[ $admin_start -gt $ready && $(access_ticks) -lt $deadline ]] ||
    die 'Cần mở kết nối SSH mới qua VPN sau khi cài xong và trước khi hết 10 phút.'
  ssh_policy
  systemctl is-active --quiet nftables
  verify_firewall
  systemctl enable nftables fail2ban
  systemctl enable --now shipde-cloudflare-ips.timer
  clear_access_state
  systemctl stop "$access_unit.timer"
  printf '%s\n' 'Đã xác nhận phiên SSH mới qua VPN. Đã tắt hẹn giờ khôi phục.'
}
