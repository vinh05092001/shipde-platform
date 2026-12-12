#!/usr/bin/env bash
data() {
  /usr/local/sbin/update-cloudflare-ips.sh --verify
  DEBIAN_FRONTEND=noninteractive apt-get install -y postgresql-16 postgresql-contrib pgbouncer \
    redis-server pgbackrest golang-go python3-psycopg2
  pg_conftool 16 main set listen_addresses 127.0.0.1
  systemctl enable postgresql redis-server
  systemctl restart postgresql@16-main
  # Use Redis' quoted-string syntax, without shell interpolation of the password.
  jq -r '"bind 127.0.0.1 -::1\nprotected-mode yes\nrename-command FLUSHALL \"\"\nrequirepass " + (.REDIS_PASSWORD | @json)' \
    "$ETC/secrets.json" >"$TMP/redis.conf"
  install -m 0640 -g redis "$TMP/redis.conf" /etc/redis/shipde.conf
  if ! grep -Fxq 'include /etc/redis/shipde.conf' /etc/redis/redis.conf; then
    printf '\ninclude /etc/redis/shipde.conf\n' >>/etc/redis/redis.conf
  fi
  systemctl restart redis-server
  minio
}
minio_server() (
  local tag=RELEASE.2025-10-15T17-29-55Z staging=/var/lib/shipde-build work receipt
  receipt="/usr/local/share/shipde/minio.isolated.$tag"
  if [[ -x /usr/local/bin/minio && -f $receipt ]] && sha256sum --status -c "$receipt"; then return; fi
  account minio-build /nonexistent
  install -d -m 0755 -o root -g root "$staging"
  work=$(mktemp -d "$staging/shipde-minio-build.XXXXXX")
  trap 'rm -rf --one-file-system -- "$work"' EXIT
  chmod 0711 "$work"
  install -d -m 0700 -o minio-build -g minio-build "$work/go"
  systemd-run --quiet --pipe --wait --collect --uid=minio-build --working-directory="$work/go" \
    -p Type=exec -p KillMode=control-group -p NoNewPrivileges=yes -p ProtectSystem=strict -p PrivateTmp=yes \
    -p "ReadWritePaths=$work/go" /usr/bin/env -i PATH=/usr/bin:/bin HOME="$work/go" \
    GOPATH="$work/go" GOTOOLCHAIN=auto /usr/bin/go install -p 2 "github.com/minio/minio@$tag"
  chmod 0700 "$work"
  [[ -f $work/go/bin/minio && $(realpath -e "$work/go/bin/minio") == "$work/go/bin/minio" ]] ||
    die 'Sản phẩm build MinIO không hợp lệ.'
  install_binary "$work/go/bin/minio" minio
  install -d -m 0755 /usr/local/share/shipde
  sha256sum /usr/local/bin/minio >"$receipt"
)
install_mc() {
  local arch digest tag=RELEASE.2025-08-13T08-35-41Z
  arch=$(dpkg --print-architecture)
  # Digests of the binary assets at github.com/minio/mc/releases/expanded_assets/RELEASE.2025-08-13T08-35-41Z.
  case $arch in
    amd64) digest=01f866e9c5f9b87c2b09116fa5d7c06695b106242d829a8bb32990c00312e891 ;;
    arm64) digest=14c8c9616cfce4636add161304353244e8de383b2e2752c0e9dad01d4c27c12c ;;
    *) die 'Không có SHA-256 đã xác minh cho mc trên kiến trúc này.' ;;
  esac
  if [[ -f /usr/local/bin/mc && ! -L /usr/local/bin/mc && $(stat -c %u:%g:%a /usr/local/bin/mc) == 0:0:755 ]] &&
    printf '%s  /usr/local/bin/mc\n' "$digest" | sha256sum --status -c; then return; fi
  download "https://github.com/minio/mc/releases/download/$tag/mc.linux-$arch.$tag" "$digest"
  install_binary "$TMP/archive" mc
}
mc() { runuser -u minio-provision -- /usr/local/bin/mc "$@"; }
minio() {
  install_mc
  minio_server
  account minio /srv/minio
  install -d -m 0700 -o minio -g minio /srv/minio
  install -m 0644 "$KIT/units/minio.service" "$UNITS/"
  systemctl daemon-reload
  systemctl enable minio
  systemctl restart minio
  local deadline=$((SECONDS + 60))
  until http_ok http://127.0.0.1:9000/minio/health/ready; do
    ((SECONDS < deadline)) || die 'MinIO chưa sẵn sàng.'
    sleep 1
  done
  account minio-provision /nonexistent
  # Pass MinIO passwords in the unprivileged client's environment or through stdin.
  (
    MC_HOST_localstore=$(jq -r '"http://" + (.MINIO_ROOT_USER|@uri) + ":" + (.MINIO_ROOT_PASSWORD|@uri) + "@127.0.0.1:9000"' "$ETC/secrets.json")
    MC_CONFIG_DIR=$(runuser -u minio-provision -- mktemp -d /tmp/shipde-mc.XXXXXX)
    export MC_HOST_localstore MC_CONFIG_DIR HOME="$MC_CONFIG_DIR"
    trap 'runuser -u minio-provision -- rm -rf -- "$MC_CONFIG_DIR"' EXIT
    mc mb --ignore-existing localstore/shipde
    mc admin policy create localstore shipde-objects /dev/stdin <"$KIT/units/bucket-policy.json"
    local user
    user=$(jq -r .S3_ACCESS_KEY "$ETC/secrets.json")
    mc admin user list --json localstore >"$TMP/minio-users"
    if ! jq -es --arg user "$user" 'any(.[]; .accessKey == $user)' "$TMP/minio-users" >/dev/null; then
      jq -r '.S3_ACCESS_KEY, .S3_SECRET_KEY' "$ETC/secrets.json" | mc admin user add localstore
    fi
    if ! mc admin user info --json localstore "$user" | jq -e '.policyName | split(",") | index("shipde-objects") != null' >/dev/null; then
      mc admin policy attach localstore shipde-objects --user "$user"
    fi
    MC_HOST_appstore=$(jq -r '"http://" + (.S3_ACCESS_KEY|@uri) + ":" + (.S3_SECRET_KEY|@uri) + "@127.0.0.1:9000"' "$ETC/secrets.json")
    export MC_HOST_appstore
    mc stat appstore/shipde
  ) >/dev/null 2>&1
}
roles() {
  install -Dm 0644 "$KIT/lib/roles.py" /usr/local/lib/shipde/roles.py
  jq '{api:.DB_API_PASSWORD,worker:.DB_WORKER_PASSWORD,migrate:.DB_MIGRATE_PASSWORD}' "$ETC/secrets.json" |
    runuser -u postgres -- python3 -I /usr/local/lib/shipde/roles.py
  runuser -u postgres -- psql -Xq -v ON_ERROR_STOP=1 -d shipde <"$HARD/postgres/roles-timeouts.sql"
  runuser -u postgres -- psql -XAt -d postgres -v ON_ERROR_STOP=1 \
    -c "SELECT format('\"%s\" \"%s\"',rolname,rolpassword) FROM pg_authid WHERE rolname IN ('shipde_api','shipde_worker')" \
    >"$TMP/userlist"
  install -m 0640 -g postgres "$TMP/userlist" /etc/pgbouncer/userlist.txt
  install -m 0640 -g postgres "$HARD/postgres/pgbouncer.ini" /etc/pgbouncer/pgbouncer.ini
  systemctl enable pgbouncer
  systemctl restart pgbouncer
}
