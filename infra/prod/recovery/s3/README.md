# Phase 4 S3 recovery drill

This isolated drill backs up current object bytes and restores them into an empty bucket. Run these commands from the checkout root. The second command uses the native Windows MinIO and mc binaries from the explicitly supplied directory.

```powershell
python -I -B -m unittest discover -s infra/prod/recovery/s3 -p test_object_draft.py -v
python -I -B infra/prod/recovery/s3/loopback_drill.py --tools C:/path/to/minio-binaries
```

The harness checks that it can bind ports 48310 and 48311, then starts a single MinIO child on IPv4 loopback. Each run creates its own data, client configuration and temp directories under a new `.loopback-<uuid>` folder. The children receive explicit environments. The server and client receive freshly generated credentials in memory. The harness terminates its server through the retained process handle and removes its scratch folder.

## Recovery contract

The CLI accepts preconfigured `alias/bucket` arguments. Keep the source stable throughout backup. Give a drill exclusive access to an empty scratch bucket and keep the backup stable during restore. Use differently named source, backup and scratch buckets. A scoped identity needs bucket stat and list, source reads, backup writes and reads during backup, and scratch writes and reads during restore. The harness provisions its disposable buckets with a synthetic root identity.

```text
object_backup_restore.py object-backup --source ALIAS/SOURCE --backup ALIAS/BACKUP
object_backup_restore.py object-drill --backup ALIAS/BACKUP --snapshot SNAPSHOT_ID --scratch ALIAS/SCRATCH
```

Backup prints a snapshot ID before copying. After the copy, the initial source, copied objects and a second source inventory must agree on every key, length and SHA-256. Only then does the CLI publish `complete.json` with a digest of the sorted content inventory. Restore checks that digest before copying and reads back every restored object before reporting success. Treat the marker as trusted. An interrupted publication requires reconciliation against the recorded ID. Retain partial copies for authorized cleanup and retry a failed restore into a fresh empty scratch bucket.

Create a fresh snapshot for the new marker format. The earlier size-only marker cannot verify content. The drill requires a nonempty source. Keys containing backslashes, empty path components or dot segments are unsupported. Version history, delete markers, metadata, bucket configuration, concurrent updates, IAM enforcement and production provider behavior are outside the evidence.

## Verification receipt

On 2026-12-07 the real drill exited 0 using MinIO `RELEASE.2025-09-07T16-13-09Z` and mc `RELEASE.2025-08-13T08-35-41Z`. Snapshot `1fef06cd321041f1b31140f71afcbe8f` restored both originals after a same-size overwrite of the source label and deletion of the source parcel. Separate mc downloads of each backup and restored object matched the digest computed directly from its synthetic fixture.

| Key                 | Bytes | Fixture, downloaded backup and downloaded restore SHA-256          |
| ------------------- | ----: | ------------------------------------------------------------------ |
| `label.txt`         |    19 | `9387bdef3fd3fbcc579deb8166eaec15c93ad472151d57103886335b7f42002a` |
| `nested/parcel.bin` |   256 | `40aff2e9d2d8922e47afd4648e6967497158785fbd1da870e7110266bf944880` |

The CLI refused a second restore into the populated destination. Overwriting a backup object with different bytes of equal length and removing a backup object each caused a checksum failure and left the rejection bucket empty. MinIO PID 14064 exited, both loopback ports closed and the scratch folder was removed.

Both original offline tests passed before edits. A new publication test failed on the copied draft because it accepted same-size corruption. The revised implementation passes that check. Native testing also showed `mc mirror` returning exit 0 with an empty destination prefix. The verified transport uses `mc cp --recursive`.

Final focused checks passed all four offline tests, including rejection of the earlier marker format and detection of corruption during a scratch copy. Gitleaks scanned the four deliverable files with the repository configuration and reported zero findings.

## Draft provenance

Copied byte-for-byte from `../20261206-infra-backup/infra/prod/recovery/drafts/s3` before edits. These were untracked working files on `feat/task-found-07-production-backup` at `4348510cda40b0dac707231eb28df5690d674327`. The table identifies the actual source bytes. The isolated destination checkout started at `112c28544091665e94bfaadf7e0d4633519a39c7`.

| Original file              | SHA-256 before edits                                               |
| -------------------------- | ------------------------------------------------------------------ |
| `object_backup_restore.py` | `2563f14f69ad22fe9380809b26b89cc517f1821efd195048996b962bb9510851` |
| `README.md`                | `e175ae12b408977c5382e7c8610b117184200409f93abc8d901458cd23d194e0` |
| `test_object_draft.py`     | `41ff1084254c8f4a34cb9a257332fd0cf5930123c249adea360bc3b97d97241c` |
