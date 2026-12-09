# MinIO objects: offsite copy

Imports, attachments and other objects in the production MinIO bucket (`S3_BUCKET`) are copied continuously to an offsite S3-compatible bucket on another host or provider. The offsite bucket has **versioning** and a **lifecycle rule**, so overwrites and deletions stay recoverable for 30 days.

| Piece                                                                                   | File                                                                                                                   | Install as                                                      |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Continuous mirror (`mc mirror --watch --overwrite --remove`)                            | [`../systemd/minio-offsite-mirror.service`](../systemd/minio-offsite-mirror.service)                                   | `/etc/systemd/system/`                                          |
| Daily catch-up and proof (`mc mirror`, object counts, `mc diff`)                        | [`minio-offsite-verify.sh`](minio-offsite-verify.sh), [`../systemd/minio-offsite-verify.{service,timer}`](../systemd/) | `/usr/local/lib/shipde-backup/`, `/etc/systemd/system/`         |
| Aliases and bucket names                                                                | [`minio-offsite.env.example`](minio-offsite.env.example)                                                               | `/etc/shipde-backup/minio-offsite.env` (root:minio-mirror 0640) |
| Lifecycle (noncurrent versions 30 days, expired delete markers, stale multipart 7 days) | [`lifecycle.json`](lifecycle.json)                                                                                     | applied with `mc ilm import`                                    |

`mc` reads its aliases from `MC_HOST_src` and `MC_HOST_offsite` in the env file. No keys are written to an `mc` config directory.

## One-time setup

```sh
# 1. mc client (pin the release you verified)
curl -fsSLo /usr/local/bin/mc https://dl.min.io/client/mc/release/linux-amd64/mc && chmod 0755 /usr/local/bin/mc
useradd --system --home-dir /var/lib/minio-mirror --shell /usr/sbin/nologin minio-mirror

# 2. Env file with real aliases and bucket names
install -d -m 0750 /etc/shipde-backup
install -o root -g minio-mirror -m 0640 infra/prod/recovery/offsite/minio-offsite.env.example /etc/shipde-backup/minio-offsite.env
editor /etc/shipde-backup/minio-offsite.env

# 3. Offsite bucket: create, enable versioning, apply lifecycle. Use an ADMIN key here, not the mirror key.
export MC_HOST_offsiteadmin='https://ADMIN_ACCESS:ADMIN_SECRET@s3.offsite.example.net'
mc mb --ignore-existing offsiteadmin/shipde-objects-offsite
mc version enable offsiteadmin/shipde-objects-offsite
mc ilm import offsiteadmin/shipde-objects-offsite < infra/prod/recovery/offsite/lifecycle.json
mc version info offsiteadmin/shipde-objects-offsite     # expect: versioning is enabled
mc ilm rule ls offsiteadmin/shipde-objects-offsite
unset MC_HOST_offsiteadmin

# 4. Units
install -m 0755 infra/prod/recovery/offsite/minio-offsite-verify.sh /usr/local/lib/shipde-backup/minio-offsite-verify.sh
cp infra/prod/recovery/systemd/minio-offsite-*.service infra/prod/recovery/systemd/minio-offsite-verify.timer /etc/systemd/system/
systemctl daemon-reload
systemctl start minio-offsite-verify.service             # first full copy, then proof
systemctl enable --now minio-offsite-mirror.service minio-offsite-verify.timer
```

Optional and stronger: if the offsite provider supports it, create the bucket with object lock (`mc mb --with-lock`) and a governance retention of 30 days. Then even a stolen admin key cannot purge the versions early.

**Keys.**

- The source key needs only `s3:ListBucket` and `s3:GetObject` on the production bucket.
- The offsite mirror key needs `s3:ListBucket`, `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` on the offsite bucket only. It must not be able to change versioning or lifecycle, or delete versions (`s3:DeleteObjectVersion`).
- Use a separate bucket and key for the pgBackRest repo2 bucket.

## How it works

- `minio-offsite-mirror.service` runs `mc mirror --watch` and copies each new or changed object within seconds. Deletions are mirrored (`--remove`), and versioning keeps the previous version for 30 days. `Restart=always` brings it back after a network outage.
- `minio-offsite-verify.timer` runs a non-watch `mc mirror` daily at 04:30 to catch anything missed while the watcher was down.
  - It then fails if the offsite object count is below the source count, or if `mc diff` still reports differences 2 minutes later.
  - `mc mirror` alone is not proof: in the 2026-12-07 loopback drill ([../s3/README.md](../s3/README.md)) it exited 0 with an empty destination prefix.
- `backup-alert` fails when `minio-offsite-mirror.service` is not active, or when `minio-offsite-verify.service` is in the failed state (`ALERT_SYSTEMD_ACTIVE` and `ALERT_SYSTEMD_NOT_FAILED`).

Check status: `systemctl status minio-offsite-mirror`, `journalctl -u minio-offsite-verify -n 20`.

## Restore runbook

**A few objects deleted or overwritten** (bad import, user error):

```sh
mc ls --versions offsite/shipde-objects-offsite/path/to/object
mc cp --version-id VERSION_ID offsite/shipde-objects-offsite/path/to/object src/shipde-objects/path/to/object
```

**Whole production MinIO lost:**

1. Stop the app (`systemctl stop shipde-api shipde-worker`) and the watcher (`systemctl stop minio-offsite-mirror`). Otherwise `--remove` would mirror the empty source into the offsite bucket. Versioning would still protect the data, but recovery gets harder.
2. Rebuild MinIO and create the empty production bucket. If the bucket existed, enable versioning there too.
3. Copy back:

   ```sh
   mc mirror --overwrite offsite/shipde-objects-offsite src/shipde-objects
   ```

4. Verify: `mc diff offsite/shipde-objects-offsite src/shipde-objects` prints nothing, and the object counts match (`mc ls --recursive ... | wc -l` on both sides).
5. For an exact byte-checked copy into a scratch bucket first, use the checksummed drill in [`../s3/README.md`](../s3/README.md) (`object_backup_restore.py object-drill`).
6. Start the app, then `systemctl start minio-offsite-mirror`.

**Point-in-time consistency with PostgreSQL.** After a database PITR, objects created after the target time remain in MinIO as orphans, which is harmless. Objects deleted after the target time can be brought back from their noncurrent versions within 30 days.

## Limits

- The mirror copies object data and basic metadata. Bucket policies, users and notification config are not mirrored. Record them in the infra notes.
- The 30-day window for noncurrent versions is the window for recovering silently overwritten or deleted objects. Change `NoncurrentDays` in `lifecycle.json` if the owner wants longer.
