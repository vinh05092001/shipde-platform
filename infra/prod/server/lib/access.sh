#!/usr/bin/env bash
# Ubuntu sudo may filter SSH_CONNECTION. Recover it from the invoking login shell.
verify_admin() {
  local session= pid=$PPID peer local_ip port route addr
  [[ ${VPN_SSH_CONFIRMED:-} == yes && -n ${SUDO_USER:-} && $SUDO_USER != root ]] ||
    die 'Cần phiên sudo của quản trị viên đã thử đăng nhập bằng khóa SSH qua VPN. Giữ console mở.'
  id -nG "$SUDO_USER" | tr ' ' '\n' | grep -Fxq shipde-admins ||
    die 'Tài khoản đăng nhập phải thuộc nhóm shipde-admins.'
  case $ADMIN_IFACE in
    tailscale0) systemctl is-enabled --quiet tailscaled && systemctl is-active --quiet tailscaled ||
      die 'Cần bật Tailscale khi khởi động.' ;;
    *) [[ $ADMIN_IFACE =~ ^[a-zA-Z0-9_-]{1,15}$ ]] &&
      WG_PORT=$(wg show "$ADMIN_IFACE" listen-port) &&
      [[ $WG_PORT =~ ^[0-9]+$ && $WG_PORT -gt 0 && $WG_PORT -ne 443 ]] &&
      systemctl is-enabled --quiet "wg-quick@$ADMIN_IFACE" ||
        die 'Kiểm tra giao diện và dịch vụ wg-quick của WireGuard.' ;;
  esac
  session=${SSH_CONNECTION:-}
  while [[ -z $session && $pid -gt 1 ]]; do
    session=$(tr '\0' '\n' <"/proc/$pid/environ" | sed -n 's/^SSH_CONNECTION=//p')
    pid=$(awk '/^PPid:/ {print $2}' "/proc/$pid/status")
  done
  read -r peer _ local_ip port <<<"$session"
  [[ $port == 22 && -n $peer ]] || die 'Kết nối lại bằng SSH cổng 22 qua VPN.'
  route=$(ip route get "$peer")
  [[ " $route " == *" dev $ADMIN_IFACE "* ]] || die 'Đường SSH hiện tại không đi qua VPN.'
  addr=$(ip -o addr show dev "$ADMIN_IFACE" | awk '{print $4}' | cut -d/ -f1)
  grep -Fxq "$local_ip" <<<"$addr" || die 'Địa chỉ SSH không thuộc giao diện VPN.'
  admin_connection="user=$SUDO_USER,host=$peer,addr=$peer,laddr=$local_ip,lport=22"
  admin_peer=$peer
}
ssh_access() {
  verify_admin
  DEBIAN_FRONTEND=noninteractive apt-get install -y nftables fail2ban
  local dest=/etc/ssh/sshd_config.d/00-shipde-hardening.conf
  if [[ -e $dest ]]; then cp -p "$dest" "$TMP/old-sshd"; fi
  install -m 0644 "$HARD/ssh/90-shipde-hardening.conf" "$dest"
  if ! sshd -t || ! sshd -T -C "$admin_connection" >"$TMP/sshd-effective" ||
     ! grep -Fxq 'allowgroups shipde-admins' "$TMP/sshd-effective" ||
     ! grep -Fxq 'pubkeyauthentication yes' "$TMP/sshd-effective" ||
     ! grep -Fxq 'authenticationmethods publickey' "$TMP/sshd-effective" ||
     ! systemctl reload ssh; then
    if [[ -e $TMP/old-sshd ]]; then cp -p "$TMP/old-sshd" "$dest"; else rm -f "$dest"; fi
    die 'Lỗi cấu hình SSH. Đã khôi phục file cũ. Giữ phiên hiện tại.'
  fi
  awk -v peer="$admin_peer" '/^ignoreip =/ {print $0, peer; next} {print}' \
    "$HARD/ssh/fail2ban-shipde.local" >"$TMP/jail"
  install -m 0644 "$TMP/jail" /etc/fail2ban/jail.d/shipde.local
  fail2ban-client -t
  systemctl enable fail2ban
  systemctl restart fail2ban
  fail2ban-client status sshd
  DEBIAN_FRONTEND=noninteractive dpkg-reconfigure unattended-upgrades
  install -m 0644 "$HARD/apt/52shipde-unattended-upgrades" /etc/apt/apt.conf.d/
}
firewall() {
  verify_admin
  DEBIAN_FRONTEND=noninteractive apt-get install -y nftables
  local dir="$HARD/firewall" cfg=/etc/nftables.conf helper=/usr/local/sbin/update-cloudflare-ips.sh
  install -m 0755 "$dir/update-cloudflare-ips.sh" "$helper"
  DRY_RUN=1 "$helper"
  sed "s/^define ADMIN_IFACE = .*/define ADMIN_IFACE = \"$ADMIN_IFACE\"/" "$dir/nftables.conf" >"$TMP/nft"
  if [[ $ADMIN_IFACE == tailscale0 ]]; then
    sed -i '/^define WIREGUARD_PORT/d; /udp dport \$WIREGUARD_PORT accept/d' "$TMP/nft"
  else
    sed -i "s/^define WIREGUARD_PORT = .*/define WIREGUARD_PORT = $WG_PORT/" "$TMP/nft"
  fi
  nft -c -f "$TMP/nft"
  cp -p "$cfg" "$TMP/prior-nft"
  if [[ ! -e $cfg.pre-shipde ]]; then cp -p "$cfg" "$cfg.pre-shipde"; fi
  nft list table inet shipde_edge >"$TMP/prior-table" 2>/dev/null || :
  install -m 0644 "$TMP/nft" "$cfg.new"
  mv -fT "$cfg.new" "$cfg"
  if ! systemctl reload-or-restart nftables || ! "$helper" --verify; then
    cp -p "$TMP/prior-nft" "$cfg"
    { echo 'table inet shipde_edge'; echo 'delete table inet shipde_edge'; cat "$TMP/prior-table"; } | nft -f -
    die 'Chưa kích hoạt được tường lửa; đã phục hồi cấu hình trước.'
  fi
  install -m 0644 "$dir"/shipde-cloudflare-ips.{service,timer} "$UNITS/"
  systemctl daemon-reload
  systemctl enable nftables
  systemctl enable --now shipde-cloudflare-ips.timer
}
