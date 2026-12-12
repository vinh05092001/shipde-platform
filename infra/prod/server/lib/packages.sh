#!/usr/bin/env bash
packages() {
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install --no-install-recommends -y ca-certificates curl git unzip openssl \
    unattended-upgrades iproute2 openssh-server wireguard-tools python3 jq acl procps nftables fail2ban
}
account() {
  if ! id "$1" >/dev/null 2>&1; then
    useradd --system --user-group --home-dir "$2" --shell /usr/sbin/nologin "$1"
  fi
}
users() {
  account shipde "$BASE"
  local svc
  for svc in api worker web migrate; do
    account "shipde-$svc" /nonexistent
    usermod -aG shipde "shipde-$svc"
  done
  account shipde-edge /nonexistent
  account shipde-build /nonexistent
  install -d -m 0755 "$BASE" "$BASE/releases"
  install -d -m 0700 -o root -g root "$ETC"
}
environment() {
  python3 -B "$KIT/lib/environment.py" "$ETC"
  printf '%s\n' 'Sao lưu các khóa ngay theo infra/prod/recovery/KEY-CUSTODY.md.' |
    tee "$ETC/NHAC-SAO-LUU.txt"
}
download() {
  curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
    --retry 3 -o "$TMP/archive" "$1" || die "Không tải được gói đã ghim: ${1##*/}."
  printf '%s  %s\n' "$2" "$TMP/archive" | sha256sum --check --status || die "Sai SHA-256 của gói tải về: ${1##*/}."
}
bun_runtime() {
  local asset digest
  case $(dpkg --print-architecture) in
    amd64) asset=bun-linux-x64-baseline; digest=dcb23a18a1c2fff12d57bcef696dbbb42eb67fde29f43816ecb595459a24c463 ;;
    arm64) asset=bun-linux-aarch64; digest=18656a3bf0ea5641f5796ae4213b75255579a70a0fded2f337933785568cdf84 ;;
    *) die 'Bun cần amd64 hoặc arm64.' ;;
  esac
  download "https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/$asset.zip" "$digest"
  unzip -p "$TMP/archive" "$asset/bun" >"$TMP/bun"
  install_binary "$TMP/bun" bun
  [[ $(/usr/local/bin/bun --version) == 1.4.5 ]]
}
install_binary() {
  local target=/usr/local/bin/$2
  if [[ ! -f $target || -L $target || $(stat -c %u:%g:%a "$target") != 0:0:755 ]] ||
    ! cmp -s "$1" "$target"; then
    install -o root -g root -m 0755 "$1" "$target.new"
    mv -fT "$target.new" "$target"
  fi
}
caddy() {
  /usr/local/sbin/update-cloudflare-ips.sh --verify
  local arch digest
  arch=$(dpkg --print-architecture)
  case $arch in
    amd64) digest=5b8cb7faf8726a2028ad96a66e54e6e81e8f361bc6175e5d22bbd997cc5177fb ;;
    arm64) digest=5e377cff994fc9362a6fcf695c53f226cfca3a3ef85bd3a3687cf252d6310165 ;;
    *) die 'Caddy cần amd64 hoặc arm64.' ;;
  esac
  download "https://github.com/caddyserver/caddy/releases/download/v2.11.9/caddy_2.11.9_linux_$arch.tar.gz" "$digest"
  tar -xzOf "$TMP/archive" caddy >"$TMP/caddy"
  install_binary "$TMP/caddy" caddy
  install -D -m 0644 "$PROD/Caddyfile" /etc/caddy/Caddyfile
  install -m 0644 "$KIT/units/caddy.service" "$UNITS/"
  systemctl daemon-reload
  systemctl enable caddy
  systemctl restart caddy
}
