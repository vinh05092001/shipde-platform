# Backup health alerting

[`backup_alert.py`](backup_alert.py) runs every 5 minutes from `backup-alert.timer` as `postgres`. It also runs as the `OnFailure=` target of every backup, check, drill and mirror unit. It uses only the Python 3 standard library.

| Check                | FAIL when                                                                                                                                                                                         | Setting                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Backup age, per repo | No successful backup (`error` false) in repo1 or repo2 within 26 h, or the stanza status is not ok                                                                                                | `ALERT_MAX_BACKUP_AGE_HOURS`, `ALERT_PGBACKREST_REPOS` |
| WAL archive failures | `pg_stat_archiver.failed_count` rose since the last run and the latest event was a failure. If it rose but archiving recovered, the result is WARN and a notification is still sent.              | state file                                             |
| WAL archive age      | `last_archived_time` older than 5 min **and** finished segments are waiting. An idle database does not switch WAL, so it is not flagged. The hourly `pgbackrest check` still exercises archiving. | `ALERT_MAX_ARCHIVE_AGE_MINUTES`                        |
| Disk                 | Any listed path above 80% used, or unreadable                                                                                                                                                     | `ALERT_DISK_PATHS`, `ALERT_DISK_MAX_PERCENT`           |
| Units                | A listed long-running unit is not `active`, or a listed oneshot unit is `failed`                                                                                                                  | `ALERT_SYSTEMD_ACTIVE`, `ALERT_SYSTEMD_NOT_FAILED`     |
| Restore drill        | `latest.json` is missing, not PASS, or older than 35 days                                                                                                                                         | `ALERT_DRILL_REPORT`, `ALERT_MAX_DRILL_AGE_DAYS`       |

## Notification

The script sends an HTTP `POST` of JSON to `ALERT_WEBHOOK_URL`. The payload has a human-readable `text` field plus `status`, `host` and `checks`, and is merged over `ALERT_WEBHOOK_EXTRA_JSON`. This works with:

- **Slack:** an incoming webhook URL.
- **Telegram:** `https://api.telegram.org/bot<TOKEN>/sendMessage` with `ALERT_WEBHOOK_EXTRA_JSON='{"chat_id":"<CHAT_ID>"}'`.
- **Zalo OA or email:** any small relay that forwards the `text` field.

**When it notifies.** It sends a notification when the set of problems changes, every `ALERT_REPEAT_MINUTES` (60) while a problem continues, and once on recovery. Set `ALERT_NOTIFY_OK=1` for a heartbeat on every run.

**Failing loudly.** A FAIL exits 1. A missing webhook URL, or a webhook that could not be delivered, exits 2. Either way the unit is marked failed and shows in `systemctl --failed` and `journalctl -u backup-alert`. An undelivered alert is retried on the next run.

## Install and test

```sh
install -d -m 0755 /usr/local/lib/shipde-backup
install -m 0644 infra/prod/recovery/alerting/backup_alert.py /usr/local/lib/shipde-backup/
install -o root -g postgres -m 0640 infra/prod/recovery/alerting/backup-alert.env.example /etc/shipde-backup/alert.env
editor /etc/shipde-backup/alert.env                     # webhook URL, disk paths
cp infra/prod/recovery/systemd/backup-alert.{service,timer} /etc/systemd/system/
systemctl daemon-reload

# dry run: prints every check and the payload, posts nothing
sudo -u postgres sh -c 'set -a; . /etc/shipde-backup/alert.env; set +a; exec python3 /usr/local/lib/shipde-backup/backup_alert.py --dry-run'

# end-to-end test: force a disk FAIL; the webhook must receive the message
sudo -u postgres sh -c 'set -a; . /etc/shipde-backup/alert.env; set +a; ALERT_DISK_MAX_PERCENT=1 ALERT_STATE_FILE=/tmp/alert-test.json exec python3 /usr/local/lib/shipde-backup/backup_alert.py'

systemctl enable --now backup-alert.timer
```

Offline tests (thresholds, idle WAL detection, deduplication, delivery retry):

```sh
python -B -m pytest -q infra/prod/recovery/alerting
```
