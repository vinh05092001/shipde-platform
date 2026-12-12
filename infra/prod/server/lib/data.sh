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
minio() {
  local tool tag
  for tool in minio mc; do
    case $tool in
      minio) tag=RELEASE.2025-10-15T17-29-55Z ;;
      mc) tag=RELEASE.2025-08-13T08-35-41Z ;;
    esac
    if [[ ! -x /usr/local/bin/$tool || ! -f /usr/local/share/shipde/$tool.$tag ]] ||
      ! sha256sum --status -c "/usr/local/share/shipde/$tool.$tag"; then
      (cd /var/cache/shipde-build && runuser -u shipde-build -- env HOME=/var/cache/shipde-build \
        GOTOOLCHAIN=auto go install -p 2 "github.com/minio/$tool@$tag")
      install_binary "/var/cache/shipde-build/go/bin/$tool" "$tool"
      install -d -m 0755 /usr/local/share/shipde
      sha256sum "/usr/local/bin/$tool" >"/usr/local/share/shipde/$tool.$tag"
    fi
  done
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
  # This subshell must retain errexit for every provisioning operation.
  (
    MC_HOST_localstore=$(jq -r '"http://" + (.MINIO_ROOT_USER|@uri) + ":" + (.MINIO_ROOT_PASSWORD|@uri) + "@127.0.0.1:9000"' "$ETC/secrets.json")
    export MC_HOST_localstore MC_CONFIG_DIR="$TMP/mc"
    mc mb --ignore-existing localstore/shipde
    mc admin policy create localstore shipde-objects "$KIT/units/bucket-policy.json"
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
