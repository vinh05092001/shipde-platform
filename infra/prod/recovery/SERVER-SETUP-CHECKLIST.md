# Checklist cài đặt máy chủ: backup, PITR, offsite, cảnh báo

Làm lần lượt từ trên xuống, xong bước nào đánh dấu bước đó. Câu lệnh giữ nguyên tiếng Anh và chạy bằng `root` trên máy chủ Linux (Ubuntu 24.04 hoặc Debian 12, PostgreSQL 16). Mọi đường dẫn `infra/...` tính từ thư mục repo đã clone về `/opt/shipde`. Giải thích chi tiết từng phần: [PITR](pitr/README.md) · [MinIO offsite](offsite/README.md) · [Cảnh báo](alerting/README.md) · [Giữ khóa](KEY-CUSTODY.md).

**Mục tiêu:** mất tối đa khoảng 1-2 phút dữ liệu (RPO), khôi phục trong 4 giờ (RTO), backup tự chạy, có bản sao ngoài máy chủ và có báo động khi lỗi.

## Chuẩn bị (trước khi bắt đầu)

- [ ] **Ổ đĩa riêng cho backup local.** Một ổ hoặc phân vùng riêng mount vào `/var/lib/pgbackrest`, dung lượng khoảng 3 lần kích thước DB. Không dùng chung ổ với dữ liệu Postgres.
- [ ] **Hai bucket S3 ở nơi khác** (MinIO trên máy khác hoặc nhà cung cấp cloud): `shipde-pgbackrest` cho backup DB và `shipde-objects-offsite` cho file. Mỗi bucket có một access key riêng, chỉ có quyền trên đúng bucket đó.
- [ ] **Một kênh nhận cảnh báo:** URL webhook của Telegram bot, Slack hoặc relay Zalo/email.
- [ ] **Người giữ khóa:** chủ sản phẩm và một người phó, cả hai có quyền vào password manager.

## 1. Lấy mã nguồn cấu hình

```sh
git clone https://github.com/vinh05092001/shipde-platform.git /opt/shipde   # or copy infra/prod/recovery only
cd /opt/shipde
```

## 2. Cài PostgreSQL 16, pgBackRest và Python

```sh
apt install -y curl ca-certificates python3
install -d /usr/share/postgresql-common/pgdg
curl -fsSo /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc
. /etc/os-release
echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt $VERSION_CODENAME-pgdg main" > /etc/apt/sources.list.d/pgdg.list
apt update && apt install -y postgresql-16 postgresql-contrib pgbackrest
pgbackrest version
```

## 3. Tạo khóa, điền file cấu hình bí mật

Tạo passphrase mã hóa backup offsite. Lưu ngay vào password manager và bản giấy (xem [KEY-CUSTODY](KEY-CUSTODY.md)). **Mất passphrase này là mất toàn bộ backup offsite.**

```sh
openssl rand -base64 48            # -> PGBACKREST_REPO2_CIPHER_PASS
install -d -o root -g postgres -m 0750 /etc/pgbackrest
install -o postgres -g postgres -m 0600 infra/prod/recovery/pitr/pgbackrest.env.example /etc/pgbackrest/pgbackrest.env
editor /etc/pgbackrest/pgbackrest.env        # cipher passphrase + repo2 S3 key/secret
install -o root -g root -m 0755 infra/prod/recovery/pitr/pgbackrest-env.sh /usr/local/sbin/pgbackrest-env
```

- [ ] Ghi vân tay (fingerprint) của passphrase cạnh mỗi bản sao: `printf %s "$PASS" | sha256sum | cut -c1-12`.
- [ ] Các khóa của ứng dụng (`CARRIER_VAULT_KEY`, `MFA_ENCRYPTION_KEY`, `AUTH_TOKEN_SECRET`, `AUDIT_IDENTIFIER_HMAC_KEY`) cũng phải có đủ 3 bản sao như trên.

## 4. Bật lưu WAL và log truy vấn chậm cho Postgres

```sh
install -o postgres -g postgres -m 0644 infra/prod/recovery/pitr/postgresql.pitr.conf /etc/postgresql/16/main/conf.d/50-shipde-pitr.conf
systemctl restart postgresql@16-main
sudo -u postgres psql -d shipde -c "create extension if not exists pg_stat_statements"
sudo -u postgres psql -c "show archive_mode" -c "show archive_timeout" -c "show log_min_duration_statement"
```

Từ lúc này đến hết bước 5, log Postgres sẽ báo lỗi `archive_command`. Đó là bình thường vì stanza chưa được tạo; WAL được giữ lại trong `pg_wal` và sẽ được đẩy đi ngay sau bước 5.

## 5. Cấu hình pgBackRest và tạo stanza

Sửa các giá trị `CHANGE_ME` trong `pgbackrest.conf` (endpoint, bucket, region của repo2) trước khi chạy:

```sh
install -o root -g postgres -m 0640 infra/prod/recovery/pitr/pgbackrest.conf /etc/pgbackrest/pgbackrest.conf
editor /etc/pgbackrest/pgbackrest.conf
install -d -o postgres -g postgres -m 0750 /var/lib/pgbackrest /var/spool/pgbackrest /var/log/pgbackrest
sudo -u postgres pgbackrest-env --stanza=shipde stanza-create
sudo -u postgres pgbackrest-env --stanza=shipde check          # must end with "check command end: completed successfully"
```

## 6. Backup full đầu tiên lên cả hai nơi

```sh
sudo -u postgres pgbackrest-env --stanza=shipde --repo=1 --type=full backup
sudo -u postgres pgbackrest-env --stanza=shipde --repo=2 --type=full backup
sudo -u postgres pgbackrest-env --stanza=shipde info          # repo1 and repo2 each show 1 full backup
```

## 7. Bật lịch tự động (systemd timers)

```sh
install -d -m 0755 /usr/local/lib/shipde-backup
install -m 0644 infra/prod/recovery/pitr/restore_drill.py infra/prod/recovery/alerting/backup_alert.py /usr/local/lib/shipde-backup/
install -d -o root -g postgres -m 0750 /etc/shipde-backup
install -o root -g postgres -m 0640 infra/prod/recovery/pitr/drill.env.example /etc/shipde-backup/drill.env
cp infra/prod/recovery/systemd/pgbackrest-* infra/prod/recovery/systemd/pg-restore-drill.* /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now pgbackrest-full.timer pgbackrest-diff.timer pgbackrest-check.timer pg-restore-drill.timer
systemctl list-timers 'pgbackrest-*' pg-restore-drill.timer
```

Lịch chạy: backup full vào Chủ nhật lúc 01:30, backup diff từ thứ Hai đến thứ Bảy lúc 01:30, `check` mỗi giờ, diễn tập restore vào ngày 1 hằng tháng lúc 03:30. Hệ thống giữ 2 bản full và 7 bản diff ở mỗi nơi lưu.

## 8. Đồng bộ file MinIO ra ngoài

Làm theo [offsite/README.md](offsite/README.md#one-time-setup): cài `mc`, tạo user `minio-mirror`, điền `/etc/shipde-backup/minio-offsite.env`, bật versioning và áp lifecycle cho bucket offsite, rồi:

```sh
systemctl start minio-offsite-verify.service         # first full copy + proof
systemctl enable --now minio-offsite-mirror.service minio-offsite-verify.timer
```

## 9. Cảnh báo và diễn tập restore lần đầu

```sh
install -o root -g postgres -m 0640 infra/prod/recovery/alerting/backup-alert.env.example /etc/shipde-backup/alert.env
editor /etc/shipde-backup/alert.env                  # ALERT_WEBHOOK_URL, ALERT_DISK_PATHS
cp infra/prod/recovery/systemd/backup-alert.* /etc/systemd/system/ && systemctl daemon-reload
systemctl start pg-restore-drill.service             # first drill now, do not wait for the 1st of the month
journalctl -u pg-restore-drill -n 30                 # expect "PASS restore drill repo2: ready in ...s"
sudo -u postgres sh -c 'set -a; . /etc/shipde-backup/alert.env; set +a; ALERT_DISK_MAX_PERCENT=1 ALERT_STATE_FILE=/tmp/alert-test.json exec python3 /usr/local/lib/shipde-backup/backup_alert.py'
systemctl enable --now backup-alert.timer
```

- [ ] Kênh cảnh báo đã nhận được tin nhắn thử dạng `[FAIL] ... disk ...`.
- [ ] Bản diễn tập đầu tiên PASS. Nếu DB chưa có dữ liệu thật (trước khi mở bán), `DRILL_MIN_ROWS=merchants:1` sẽ làm bản diễn tập FAIL: tạm đặt `DRILL_MIN_ROWS=` trong `drill.env`, rồi đặt lại khi đã có shop. Ghi lại `ready_seconds`: đó là thời gian khôi phục thực tế, phải dưới 4 giờ.

## 10. Việc định kỳ

| Khi nào      | Việc                                                                                                                                                                         |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mỗi tuần     | Mở `pgbackrest-env --stanza=shipde info` và `systemctl --failed`. Kiểm tra kênh cảnh báo vẫn hoạt động.                                                                      |
| Mỗi tháng    | Xem báo cáo diễn tập `/var/lib/shipde-backup/drill-reports/latest.json` (PASS, `ready_seconds`).                                                                             |
| Mỗi quý      | So vân tay của các khóa ở cả 3 bản sao. Diễn tập PITR về một thời điểm cụ thể theo [mục 5 của runbook](pitr/README.md#5-rehearse-a-pitr-target-without-touching-production). |
| Khi có sự cố | Làm theo [runbook khôi phục](pitr/README.md#restore-runbook) và [khôi phục file](offsite/README.md#restore-runbook).                                                         |
