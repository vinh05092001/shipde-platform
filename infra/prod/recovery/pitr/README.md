# PostgreSQL PITR with pgBackRest (self-hosted)

Continuous WAL archiving plus scheduled base backups to two repositories:

| Repository | Where                                                                  | Encryption                         | Retention       | Purpose                                                            |
| ---------- | ---------------------------------------------------------------------- | ---------------------------------- | --------------- | ------------------------------------------------------------------ |
| `repo1`    | Local disk `/var/lib/pgbackrest` (prefer a separate disk from PGDATA)  | Disk-level (LUKS recommended)      | 2 full + 7 diff | Fast restore after a bad deploy, data mistake or PGDATA corruption |
| `repo2`    | Offsite S3-compatible bucket (MinIO on another host or a cloud bucket) | `aes-256-cbc`, passphrase from env | 2 full + 7 diff | Restore after losing the whole server                              |

WAL is archived to both repositories by `archive_command`. Point-in-time recovery reaches back to the oldest retained full backup (about 7 to 14 days).

**Targets.** RPO: `archive_timeout = 60` switches WAL at least every minute under write load, so total server loss loses about 1 to 2 minutes of commits (better than the documented 15-minute RPO). RTO: 4 hours, measured every month by the restore drill.

## Files

| File                                                         | Install as                                                                               |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| [`postgresql.pitr.conf`](postgresql.pitr.conf)               | `/etc/postgresql/16/main/conf.d/50-shipde-pitr.conf`                                     |
| [`pgbackrest.conf`](pgbackrest.conf)                         | `/etc/pgbackrest/pgbackrest.conf` (root:postgres 0640)                                   |
| [`pgbackrest.env.example`](pgbackrest.env.example)           | `/etc/pgbackrest/pgbackrest.env` (postgres:postgres 0600) with real values               |
| [`pgbackrest-env.sh`](pgbackrest-env.sh)                     | `/usr/local/sbin/pgbackrest-env` (root 0755). Loads the env file, then runs `pgbackrest` |
| [`restore_drill.py`](restore_drill.py)                       | `/usr/local/lib/shipde-backup/restore_drill.py`                                          |
| [`drill.env.example`](drill.env.example)                     | `/etc/shipde-backup/drill.env`                                                           |
| [`../systemd/pgbackrest-*.{service,timer}`](../systemd/)     | `/etc/systemd/system/`                                                                   |
| [`../systemd/pg-restore-drill.{service,timer}`](../systemd/) | `/etc/systemd/system/`                                                                   |

Use the [server setup checklist](../SERVER-SETUP-CHECKLIST.md) for the first install, in order.

## Schedule (systemd timers)

| Timer                    | When                     | Does                                                                             |
| ------------------------ | ------------------------ | -------------------------------------------------------------------------------- |
| `pgbackrest-full.timer`  | Sunday 01:30             | `--type=full backup` to repo1, then repo2                                        |
| `pgbackrest-diff.timer`  | Monday to Saturday 01:30 | `--type=diff backup` to repo1, then repo2                                        |
| `pgbackrest-check.timer` | Hourly at :15            | `pgbackrest check`: forces a WAL switch and confirms it reaches every repository |
| `pg-restore-drill.timer` | 1st of the month, 03:30  | Restore drill from repo2 (see below)                                             |
| `backup-alert.timer`     | Every 5 minutes          | Health alert ([alerting/README.md](../alerting/README.md))                       |

Expiry runs automatically after each backup. Every backup, check and drill unit has `OnFailure=backup-alert.service`, so a failure alerts at once.

Status: `systemctl list-timers 'pgbackrest-*' pg-restore-drill.timer backup-alert.timer` and `sudo -u postgres pgbackrest-env --stanza=shipde info`.

## Restore runbook

All commands run on the database server as root unless they start with `sudo -u postgres`. Record the UTC start and finish of each step in the incident record.

### RTO budget (4 hours)

| Step                                                                | Budget                                                              |
| ------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Detect, declare the incident and pick the target (latest or a time) | 30 min                                                              |
| Stop writers, preserve evidence                                     | 15 min                                                              |
| Restore files (`repo1` local, or `repo2` over the network)          | Measured by the monthly drill (`ready_seconds` in the drill report) |
| WAL replay up to the target                                         | Included in the drill measurement                                   |
| Verification queries and app smoke test                             | 30 min                                                              |
| Reopen traffic, take a fresh full backup                            | 15 min                                                              |

If the drill's `ready_seconds` gets above about 2 hours, the 4-hour RTO is at risk. Move repo1 to faster disk, raise `process-max` for restore, or add a streaming replica.

### 0. Decide

- **Server or disk lost, database corrupt:** restore the **latest** point.
- **Bad deploy, wrong bulk update or delete:** restore **to a time** just before the mistake. Find it in the app or audit log first (`select max(created_at) from audit_logs where ...`). Rehearse it in a scratch directory (step 5) before touching production.
- Use `--repo=1` when the local repository is intact (faster). Use `--repo=2` when the server or local disk is gone.

### 1. Stop writers and the database

```sh
systemctl stop shipde-api shipde-worker          # your app unit names
systemctl stop backup-alert.timer pgbackrest-full.timer pgbackrest-diff.timer pgbackrest-check.timer
systemctl stop postgresql@16-main
```

### 2. Preserve the damaged cluster (if disk space allows)

```sh
mv /var/lib/postgresql/16/main /var/lib/postgresql/16/main.broken-$(date -u +%Y%m%dT%H%M%SZ)
install -d -o postgres -g postgres -m 0700 /var/lib/postgresql/16/main
```

Without space for a copy, skip this step. `delta=y` in `pgbackrest.conf` then rewrites only the files that differ.

On a **new server**, first follow the setup checklist up to and including installing `pgbackrest.conf`, `pgbackrest.env` and `pgbackrest-env`. Do not run `stanza-create`: the stanza already exists in repo2.

### 3a. Restore the latest point

```sh
sudo -u postgres pgbackrest-env --stanza=shipde --repo=2 \
  --recovery-option="restore_command=/usr/local/sbin/pgbackrest-env --stanza=shipde archive-get %f \"%p\"" \
  restore
```

`--recovery-option=restore_command=...` makes WAL fetches go through the wrapper. Without it, the default `restore_command` cannot read the encrypted repo2.

### 3b. Restore to a point in time

```sh
sudo -u postgres pgbackrest-env --stanza=shipde --repo=2 \
  --type=time --target="2026-12-09 10:14:00+07" --target-action=pause \
  --recovery-option="restore_command=/usr/local/sbin/pgbackrest-env --stanza=shipde archive-get %f \"%p\"" \
  restore
```

- pgBackRest picks the newest backup that finished before the target.
- The target time includes the time zone offset. Use `+07` for Vietnam time.
- `--target-action=pause` stops replay at the target and keeps the server read-only, so you can check the data before you commit to it.

### 4. Start and verify

```sh
systemctl start postgresql@16-main
journalctl -u postgresql@16-main -f   # wait for "consistent recovery state reached" / "database system is ready"
```

Run the verification queries:

```sql
-- t while paused at a PITR target; f after promotion
select pg_is_in_recovery();
select pg_last_xact_replay_timestamp();               -- last replayed commit time

-- the data is there and recent enough
select count(*) from merchants;
select max(created_at) from audit_logs;
select max(created_at) from shipments;
select max(created_at) from orders;
select count(*), max(created_at) from settlement_batches;
select count(*) from cod_findings;

-- the mistake you are undoing is NOT present (PITR only), e.g.
-- select count(*) from shipments where updated_at > '2026-12-09 10:14:00+07';

-- integrity spot check (optional, slow on big tables)
-- create extension if not exists amcheck;
-- select bt_index_check(c.oid) from pg_index i join pg_class c on c.oid = i.indexrelid
--   join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' limit 50;
```

PITR: if the data is right, promote. If not, stop, restore again with another `--target`.

```sql
select pg_wal_replay_resume();   -- with target-action=pause this ends recovery and promotes
select pg_is_in_recovery();      -- f
```

After promotion:

```sql
select last_archived_wal, last_archived_time, failed_count from pg_stat_archiver;  -- archiving resumes on the new timeline
```

```sh
sudo -u postgres pgbackrest-env --stanza=shipde check
```

### 5. Rehearse a PITR target without touching production

Restore into a scratch path and port. `--archive-mode=off` keeps the scratch copy from pushing WAL into the real repositories:

```sh
sudo -u postgres pgbackrest-env --stanza=shipde --repo=1 --pg1-path=/var/lib/postgresql/pitr-check \
  --archive-mode=off --type=time --target="2026-12-09 10:14:00+07" --target-action=promote \
  --recovery-option="restore_command=/usr/local/sbin/pgbackrest-env --stanza=shipde archive-get %f \"%p\"" restore
sudo -u postgres /usr/lib/postgresql/16/bin/pg_ctl -D /var/lib/postgresql/pitr-check \
  -o "-c port=55433 -c listen_addresses='' -c unix_socket_directories=/tmp -c archive_mode=off -c hba_file=/etc/postgresql/16/main/pg_hba.conf -c ident_file=/etc/postgresql/16/main/pg_ident.conf" \
  -l /tmp/pitr-check.log start
sudo -u postgres psql -h /tmp -p 55433 -d shipde -c "select max(created_at) from audit_logs"
sudo -u postgres /usr/lib/postgresql/16/bin/pg_ctl -D /var/lib/postgresql/pitr-check stop -m fast
rm -rf /var/lib/postgresql/pitr-check
```

To recover only a few rows instead of rewinding the whole database, export them from the scratch copy (`\copy (select ...) to ...`) and re-insert them in production.

### 6. Reopen

```sh
systemctl start shipde-api shipde-worker
systemctl start pgbackrest-full.service      # new full backup on the new timeline, both repos
systemctl start backup-alert.timer pgbackrest-full.timer pgbackrest-diff.timer pgbackrest-check.timer
```

Keep `main.broken-*` until the incident is closed, then delete it.

## Monthly restore drill

`pg-restore-drill.timer` runs [`restore_drill.py`](restore_drill.py) as `postgres` on the 1st of each month:

1. It refuses a scratch directory that overlaps the live PGDATA, the live port, or a non-empty directory it did not create.
2. `pgbackrest verify` checks repo2 (`DRILL_VERIFY=1`).
3. It restores the latest backup plus all archived WAL from repo2 into `DRILL_SCRATCH_DIR` with `archive_mode=off`, then starts a Unix-socket-only instance on `DRILL_PORT`.
4. It waits for promotion and records `ready_seconds`, which is the measured RTO for restore and replay.
5. For each key table (`merchants`, `orders`, `shipments`, `settlement_batches`, `settlement_lines`, `cod_findings`, `audit_logs`) it records the row count, an order-independent content checksum (sum of per-row 64-bit md5 hashes) and the newest `created_at`.
6. It compares with the live database up to a cutoff (newest restored `created_at` minus 5 minutes) when `DRILL_SOURCE_DSN` is set:
   - Append-only `audit_logs`: count and checksum must match exactly.
   - Other tables: row count drift must stay within `DRILL_COUNT_TOLERANCE_PCT`, because rows change after the cutoff.
7. It writes `/var/lib/shipde-backup/drill-reports/drill-<UTC>.json` and `latest.json`, then stops and deletes the scratch copy.

**Result.** PASS if every table exists, meets `DRILL_MIN_ROWS`, passes the live comparison, and `ready_seconds` is within `DRILL_MAX_RTO_SECONDS` (4 h). Otherwise FAIL. A FAIL fails the unit, which triggers the alert. The alert also fails when `latest.json` is older than 35 days.

Run it by hand: `systemctl start pg-restore-drill.service && journalctl -u pg-restore-drill -n 50`. It needs free space for one more copy of the database.

## Offline tests

```sh
python -B -m pytest -q infra/prod/recovery/pitr infra/prod/recovery/test_ops_config.py
```

These cover configuration parsing, identifier validation, the overlap and port safety checks, PASS/FAIL evaluation, and the failure report and cleanup path. They also check the structure of the systemd units and config templates. They do not run pgBackRest or PostgreSQL. The first real proof is the first manual drill on the server (checklist step 9).
