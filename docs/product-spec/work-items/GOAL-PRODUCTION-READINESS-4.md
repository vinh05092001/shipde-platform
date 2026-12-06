# GOAL-PRODUCTION-READINESS-4 — Verify object storage backup and restore

## Control

| Field | Value |
|---|---|
| Work Item ID | `GOAL-PRODUCTION-READINESS-4` |
| Feature ID | `GOAL-PRODUCTION-READINESS` |
| Status | `READY_FOR_CODEX` |
| Delivery order | `410` |
| Dependencies | `TASK-FOUND-03` |
| Assigned author | Codex production readiness lanes |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Allowed paths | `infra/prod/recovery/s3/**`, this Work Item and its own delivery register row |
| Branch | `feat/goal-production-readiness-4-object-recovery` |

## Business outcome

Operators can publish a completed object backup with a verified inventory and recover current object bytes to an empty bucket.

## Acceptance

| Case | Expected result |
|---|---|
| Two source objects are backed up and the source changes | Restored bytes match the SHA-256 values computed from the original objects. |
| Backup content changes at the same length, or a backup object disappears | The preflight rejects the snapshot and leaves the restore target empty. |
| Restore target is populated | The command refuses the restore and keeps the existing data. |

## WHERE

- `infra/prod/recovery/s3/object_backup_restore.py:90` owns the snapshot and restore verification.
- `infra/prod/recovery/s3/loopback_drill.py:1` owns the native scratch rehearsal.

## Verify & RED

`python -I -B -m unittest discover -s infra/prod/recovery/s3 -p test_object_draft.py -v` rejects the original draft's same-length corruption acceptance. The revised implementation passes all four tests.

## Verification

Native Windows MinIO and mc ran on disposable loopback ports 48310 and 48311. The final portable invocation restored both original objects after overwrite and deletion, rejected a populated target, rejected same-length corruption and a missing backup object, stopped its owned process and removed its scratch directory. See `infra/prod/recovery/s3/README.md` for provider versions, byte digests and the evidence boundary. Real production object storage, object version history, metadata, credentials and scheduling are outside this slice.
