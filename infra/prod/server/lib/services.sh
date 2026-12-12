#!/usr/bin/env bash
ingress() {
  /usr/local/sbin/update-cloudflare-ips.sh --verify
  DEBIAN_FRONTEND=noninteractive apt-get install -y nginx
  # shellcheck disable=SC1091
  . "$ETC/edge.env"
  install -d -m 0700 "$ETC/tls"
  local source target
  for target in origin.pem origin.key aop-ca.pem; do
    case $target in
      origin.pem) source=$ORIGIN_CERT_PATH ;;
      origin.key) source=$ORIGIN_KEY_PATH ;;
      aop-ca.pem) source=$AOP_CA_PATH ;;
    esac
    [[ $source == /* && -s $source ]] || die "Thiếu file chứng chỉ $target trong config.env."
    if [[ ! $source -ef $ETC/tls/$target ]]; then
      install -m 0600 "$source" "$ETC/tls/$target"
    fi
  done
  # Ubuntu 24.04 ships nginx 1.24; render the corresponding HTTP/2 listen syntax.
  python3 - "$HARD/ingress/nginx-ingress.conf" "$WEB_HOST" "$API_HOST" >"$TMP/ingress.conf" <<'PY'
import re, sys
from pathlib import Path
template = Path(sys.argv[1]).read_text()
hosts = dict(zip(("app.example.vn", "api.example.vn"), sys.argv[2:]))
hosts.update({re.escape(old): re.escape(new) for old, new in hosts.items()})
template = re.sub("|".join(map(re.escape, hosts)), lambda match: hosts[match[0]], template)
print(template.replace("http2 on;", "").replace("443 ssl", "443 ssl http2"))
PY
  install -d -m 0755 /etc/nginx/shipde
  install -m 0644 "$TMP/ingress.conf" /etc/nginx/shipde/ingress.conf
  install -m 0644 "$KIT/units/nginx.conf" /etc/nginx/shipde/nginx.conf
  nginx -t -c /etc/nginx/shipde/nginx.conf
  install -Dm 0644 "$KIT/units/nginx-service.conf" "$UNITS/nginx.service.d/shipde.conf"
  systemctl daemon-reload
  systemctl enable nginx
  systemctl restart nginx
}
units() {
  local svc
  install_control release-control.sh releases.sh
  install -m 0644 "$KIT/units/shipde-release-recover.service" "$UNITS/"
  for svc in api worker web; do
    install -m 0644 "$HARD/systemd/shipde-$svc.service" "$UNITS/"
    install -Dm 0644 "$HARD/systemd/shipde-sandbox.conf" "$UNITS/shipde-$svc.service.d/10-sandbox.conf"
  done
  systemctl daemon-reload
  systemctl enable --now shipde-release-recover.service
}
backup() {
  local lib=/usr/local/lib/shipde-backup conf=/etc/shipde-backup
  account minio-mirror /var/lib/minio-mirror
  install -d -m 0750 -o minio-mirror -g minio-mirror /var/lib/minio-mirror
  install -d -m 0755 "$lib"
  install -d -m 0750 -g postgres "$conf"
  install -m 0755 "$REC/pitr/pgbackrest-env.sh" /usr/local/sbin/pgbackrest-env
  install -m 0644 "$REC/pitr/restore_drill.py" "$REC/alerting/backup_alert.py" "$lib/"
  install -m 0755 "$REC/offsite/minio-offsite-verify.sh" "$lib/"
  install -m 0644 "$REC/systemd/"*.{service,timer} "$UNITS/"
  if [[ -n ${ALERT_WEBHOOK_URL:-} && ! -e $conf/alert.env ]]; then
    cp "$REC/alerting/backup-alert.env.example" "$TMP/alert.env"
    python3 - "$TMP/alert.env" "$ETC/host.env" <<'PY'
import sys
from pathlib import Path
target, source = map(Path, sys.argv[1:])
line = next(s for s in source.read_text().splitlines() if s.startswith("ALERT_WEBHOOK_URL="))
target.write_text(target.read_text().replace("ALERT_WEBHOOK_URL=\n", line + "\n"))
PY
    install -m 0640 -g postgres "$TMP/alert.env" "$conf/alert.env"
  fi
  systemctl daemon-reload
  if [[ -s /etc/pgbackrest/pgbackrest.env ]]; then
    runuser -u postgres -- /usr/local/sbin/pgbackrest-env --stanza=shipde check
    systemctl enable --now pgbackrest-{full,diff,check}.timer
    if [[ -s $conf/drill.env ]]; then systemctl enable --now pg-restore-drill.timer; fi
  fi
  if [[ -s $conf/minio-offsite.env ]]; then
    systemctl start minio-offsite-verify.service
    systemctl enable --now minio-offsite-mirror.service minio-offsite-verify.timer
  fi
  if [[ -s $conf/alert.env ]]; then systemctl enable --now backup-alert.timer; fi
}
