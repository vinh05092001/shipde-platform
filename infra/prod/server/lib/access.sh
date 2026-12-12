#!/usr/bin/env bash
wireguard_port() {
  local config=$1 live=$2 port
  port=$(awk '
    { sub(/#.*/, ""); sub(/^[[:space:]]+/, ""); sub(/[[:space:]]+$/, "") }
    /^\[/ { interface = ($0 == "[Interface]") }
    interface && /^ListenPort[[:space:]]*=/ {
      count++
      sub(/^ListenPort[[:space:]]*=[[:space:]]*/, "")
      port = $0
    }
    END { if (count != 1) exit 1; print port }
  ' "$config") || return 1
  [[ $port =~ ^[0-9]{1,5}$ ]] && ((10#$port > 0 && 10#$port <= 65535 && 10#$port != 443)) ||
    return 1
  [[ $((10#$port)) == "$live" ]] || return 1
  printf '%s\n' "$live"
}
verify_admin() {
  local session=${SSH_CONNECTION:-} pid=$PPID peer peer_port local_ip port route addr executable login_pid=
  [[ -n ${SUDO_USER:-} && $SUDO_USER != root ]] ||
    die 'Cần phiên sudo của quản trị viên đăng nhập bằng khóa SSH qua VPN. Giữ console mở.'
  id -nG "$SUDO_USER" | tr ' ' '\n' | grep -Fxq shipde-admins ||
    die 'Tài khoản đăng nhập phải thuộc nhóm shipde-admins.'
  case $ADMIN_IFACE in
    tailscale0) systemctl is-enabled --quiet tailscaled && systemctl is-active --quiet tailscaled ||
      die 'Cần bật Tailscale khi khởi động.' ;;
    *) [[ $ADMIN_IFACE =~ ^[a-zA-Z0-9_-]{1,15}$ ]] &&
      systemctl is-enabled --quiet "wg-quick@$ADMIN_IFACE" ||
        die 'Kiểm tra giao diện và dịch vụ wg-quick của WireGuard.'
      WG_PORT=$(wireguard_port "/etc/wireguard/$ADMIN_IFACE.conf" "$(wg show "$ADMIN_IFACE" listen-port)") ||
        die "Đặt ListenPort cố định trong /etc/wireguard/$ADMIN_IFACE.conf và dùng cùng cổng cho giao diện đang chạy." ;;
  esac
  while [[ $pid -gt 1 ]]; do
    executable=$(readlink "/proc/$pid/exe" || :)
    if [[ $executable == /usr/sbin/sshd || $executable == /usr/lib/openssh/sshd-session ]] &&
      [[ $(awk '/^Uid:/ {print $3}' "/proc/$pid/status") == 0 ]]; then
      login_pid=$pid
      break
    fi
    if [[ -z $session ]]; then
      session=$(tr '\0' '\n' <"/proc/$pid/environ" | sed -n 's/^SSH_CONNECTION=//p')
    fi
    pid=$(awk '/^PPid:/ {print $2}' "/proc/$pid/status")
  done
  read -r peer peer_port local_ip port <<<"$session"
  [[ -n $login_pid && $port == 22 && -n $peer && $peer_port =~ ^[0-9]+$ ]] ||
    die 'Kết nối lại bằng SSH cổng 22 qua VPN.'
  journalctl -b -q --no-pager -o cat "_PID=$login_pid" "_EXE=$executable" |
    grep -F "Accepted publickey for $SUDO_USER from $peer port $peer_port ssh2" >/dev/null ||
    die 'Không xác minh được khóa SSH của kết nối này trong nhật ký.'
  admin_start=$(sed 's/^.*) //' "/proc/$login_pid/stat" | awk '{print $20}')
  [[ $admin_start =~ ^[0-9]+$ ]] || die 'Không xác minh được thời điểm kết nối SSH.'
  route=$(ip route get "$peer")
  [[ " $route " == *" dev $ADMIN_IFACE "* ]] || die 'Đường SSH hiện tại không đi qua VPN.'
  addr=$(ip -o addr show dev "$ADMIN_IFACE" | awk '{print $4}' | cut -d/ -f1)
  grep -Fxq "$local_ip" <<<"$addr" || die 'Địa chỉ SSH không thuộc giao diện VPN.'
  admin_connection="user=$SUDO_USER,host=$peer,addr=$peer,laddr=$local_ip,lport=22"
  admin_peer=$peer
}
ssh_policy() {
  local effective
  sshd -t && effective=$(sshd -T -C "$admin_connection") &&
    grep -Fxq 'allowgroups shipde-admins' <<<"$effective" &&
    grep -Fxq 'pubkeyauthentication yes' <<<"$effective" &&
    grep -Fxq 'authenticationmethods publickey' <<<"$effective" ||
    die 'Cấu hình SSH chưa đạt yêu cầu. Hẹn giờ sẽ khôi phục cấu hình trước.'
}
verify_firewall() { /usr/local/sbin/update-cloudflare-ips.sh --verify; }
ssh_access() {
  install -m 0644 "$HARD/ssh/90-shipde-hardening.conf" "${access_files[0]}"
  ssh_policy
  systemctl reload ssh
  awk -v peer="$admin_peer" '/^ignoreip =/ {print $0, peer; next} {print}' \
    "$HARD/ssh/fail2ban-shipde.local" >"$TMP/jail"
  install -m 0644 "$TMP/jail" "${access_files[2]}"
  fail2ban-client -t
  systemctl restart fail2ban
  fail2ban-client status sshd
}
firewall() {
  local dir="$HARD/firewall" cfg=${access_files[1]} helper=/usr/local/sbin/update-cloudflare-ips.sh
  install -m 0755 "$dir/update-cloudflare-ips.sh" "$helper"
  DRY_RUN=1 "$helper"
  sed "s/^define ADMIN_IFACE = .*/define ADMIN_IFACE = \"$ADMIN_IFACE\"/" "$dir/nftables.conf" >"$TMP/nft"
  if [[ $ADMIN_IFACE == tailscale0 ]]; then
    sed -i '/^define WIREGUARD_PORT/d; /udp dport \$WIREGUARD_PORT accept/d' "$TMP/nft"
  else
    sed -i "s/^define WIREGUARD_PORT = .*/define WIREGUARD_PORT = $WG_PORT/" "$TMP/nft"
  fi
  nft -c -f "$TMP/nft"
  install -m 0644 "$TMP/nft" "$cfg.new"
  mv -fT "$cfg.new" "$cfg"
  systemctl reload-or-restart nftables
  verify_firewall
  install -m 0644 "$dir"/shipde-cloudflare-ips.{service,timer} "$UNITS/"
  systemctl daemon-reload
}
access() (
  ADMIN_IFACE=$(sed -n 's/^ADMIN_IFACE=//p' "$ETC/config.env")
  verify_admin
  DEBIAN_FRONTEND=noninteractive dpkg-reconfigure unattended-upgrades
  install -m 0644 "$HARD/apt/52shipde-unattended-upgrades" /etc/apt/apt.conf.d/
  install_control access-recover.sh access-guard.sh
  install_control access-control.sh access.sh
  install -m 0644 "$KIT/units/shipde-access-recover.service" "$UNITS/"
  systemctl daemon-reload
  systemctl enable shipde-access-recover.service
  run_access_operation harden
  printf '%s\n' 'Mở kết nối SSH mới bằng khóa qua VPN ngay, rồi chạy sudo ./install.sh --confirm-access trước khi hẹn giờ khôi phục 10 phút kết thúc.'
)
