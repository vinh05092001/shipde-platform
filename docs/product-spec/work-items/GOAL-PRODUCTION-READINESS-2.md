# GOAL-PRODUCTION-READINESS-2 — Verify a PostgreSQL recovery point in a fresh scratch database

## Control

| Field | Value |
|---|---|
| Work Item ID | `GOAL-PRODUCTION-READINESS-2` |
| Feature ID | `GOAL-PRODUCTION-READINESS` |
| Status | `IN_PROGRESS` |
| Delivery order | `407` |
| Dependencies | `TASK-FOUND-03` (merged, local PostgreSQL foundation) |
| Assigned author | Codex, local implementation by operator assignment |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | `HIGH` |
| Allowed paths | `infra/prod/recovery/**`, this Work Item, its single additive delivery register row; self-hosted PITR slice (2026-12-09): `infra/prod/README.md` (append-only link section) |
| Reviewer | Independent high-tier cross-family reviewer, pending Controller routing |
| Branch | `feat/goal-production-readiness-2-postgres-recovery` |
| Base SHA | `78b65590eddf60d0ee40fe0bbc14ec05451601aa` |
| Checkout | `.worktrees/20261206-infra-backup` |

## Business outcome and authority

Phase 4 operators can capture one logical database recovery point and prove that its contents and access grants survive an isolated restore. This increment implements the [pre-migration recovery point](../docs/09-delivery/CI-CD-DEPLOYMENT.md#deployment) and exercises the [restore-drill requirement](../docs/09-delivery/CI-CD-DEPLOYMENT.md#production-readiness) on synthetic data. The operator authorized native local verification. The release owner controls live targets, credentials, retention and deployment.

The Controller branch above is the intended handoff branch. This checkout uses the legacy draft branch and its Git metadata is read-only in this session. Goal 1 owns the top-level production README. The scoped operator procedure lives in `infra/prod/recovery/README.md`.

## Acceptance matrix

| ID | Scenario | Required outcome and evidence |
|---|---|---|
| AC1 | Back up a fixture database | Native custom-format dump and manifest publish as one file. An independent digest matches. Duplicate destination preserves the original bytes. Failed dump publishes nothing. |
| AC2 | Drill into a database verified absent | Native restore reproduces rows, view, table ownership and SELECT grant. The reader can query the table and lacks UPDATE. Source and existing scratch names are refused. A sentinel survives the refused retry. |
| AC3 | Supply corrupt dump bytes or malformed manifest | Each drill fails before scratch creation. The maintenance database confirms both names remain absent. |
| AC4 | Supply credentials out of band | SCRAM fixture uses a generated password file. A subprocess-boundary test checks argv, error and credential environment handling. |

## WHERE

- `docs/product-spec/docs/09-delivery/CI-CD-DEPLOYMENT.md:26`
- `infra/prod/recovery/backup_restore.py:1`
- `infra/prod/recovery/test_backup_restore.py:1`

## Verify & RED

With PostgreSQL 16.9 on PATH, `python -B infra/prod/recovery/test_backup_restore.py -v` failed against the initial PostgreSQL implementation. The restored table belonged to `drill_test` instead of `parcel_owner`, and a manifest with trailing garbage after byte 4096 was accepted. Before the Controller row replaced the draft row, `validate_docs.py` also failed with `foundation-register-mismatch`.

## Verification commands

Run from the repository root with Python 3.11+ and native PostgreSQL server/client binaries on PATH.

```sh
python -B infra/prod/recovery/test_backup_restore.py -v
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi GOAL-PRODUCTION-READINESS-2 --file docs/product-spec/work-items/GOAL-PRODUCTION-READINESS-2.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm security:secrets
git diff --check
```

Local results on PostgreSQL 16.9: three acceptance tests passed, including the subprocess credential check. Strict Work Item validation returned zero errors and warnings. Documentation validation passed with 368 delivery rows. The register diff against the base contains one addition and zero deletions.

The repository secret wrapper could not resolve the Git base because its runtime received `EPERM` when spawning Git. Direct native `gitleaks dir --config .gitleaks.toml --redact <path>` scans of the recovery directory, this Work Item and the register found zero leaks. Repository-wide secret verification remains pending.

### Role-selection hardening note

`backup_restore.py` now requires `--user` to be a nonempty plain role name (`[A-Za-z_][A-Za-z0-9_.-]{0,62}`), checked in the CLI parser and again in `postgres()`. `postgres()` also strips `PGUSER` before `pg_dump`, `createdb` and `pg_restore`, so an empty or ambient role cannot fall back to the environment or OS user. The recovery README no longer links to or asserts anything about the S3 draft. It states that S3/MinIO backup and restore needs independent verification.

RED: with the pre-change implementation and the new tests, `ConnectionTest` reported 18 failures across the invalid-user, CLI and inherited-`PGUSER` cases. GREEN: all six tests passed on the PostgreSQL 16 toolchain. The three new tests are `test_invalid_user_never_reaches_native_program` (empty, whitespace, leading hyphen, embedded space, newline, `;`, non-ASCII, leading digit, `=`, 64 characters and `None`; no native call), `test_cli_rejects_empty_and_unsafe_user_before_any_work` (exit 2 for both commands, no bundle) and `test_inherited_pguser_is_removed_and_explicit_role_wins` (all three programs, both `PGUSER` spellings). The PostgreSQL fixture now also injects a wrong ambient `PGUSER`. The PostgreSQL 16 install does not put Python on PATH, so the run used its bundled Python 3.13.3 through a scratch wrapper that adds the test directory to `sys.path`.

## Remaining evidence

The generic S3 draft in `infra/prod/recovery/drafts/s3/` retains its source and offline tests for separate work. Real isolated transport and byte-for-byte recovery remain pending. Application builds, production execution, recovery-time objectives and cross-store consistency are outside this increment. Controller handoff, independent review and CI are pending.

## Self-hosted PITR, offsite copy and alerting verification

The owner chose to run PostgreSQL and its backups on their own Linux server, so this slice closes the two P0 storage gaps (no automated backup or PITR, no offsite object copy).

- **PostgreSQL PITR** (`pitr/`). pgBackRest writes to two repositories: repo1 on local disk and repo2 on offsite S3 with `aes-256-cbc` encryption. The passphrase and S3 keys come from a root-only env file through the `pgbackrest-env` wrapper. Retention is 2 full plus 7 diff backups.
- **Schedule** (`systemd/`). systemd timers run a weekly full backup, a daily diff, an hourly `check`, a monthly restore drill and a 5-minute alert.
- **Database settings.** WAL archiving with `archive_timeout = 60` gives an RPO of about 1 to 2 minutes. `pg_stat_statements` and `log_min_duration_statement = 500` make slow queries visible.
- **Restore runbook.** Covers restoring to the latest point and to a point in time (with pause, verify, then promote), a scratch rehearsal, verification queries and an RTO budget.
- **Restore drill** (`restore_drill.py`). Restores repo2 into a scratch directory and port, then checks row counts and an order-independent checksum on merchants, orders, shipments, settlement, COD findings and audit logs. Audit logs are compared exactly against live data up to the recovered cutoff. The drill reports PASS or FAIL and the measured restore time.
- **Offsite objects** (`offsite/`). `mc mirror --watch` runs as a service. A daily catch-up mirror then checks object counts and `mc diff`. The offsite bucket has versioning and a 30-day lifecycle for noncurrent versions.
- **Alerting** (`alerting/backup_alert.py`). Sends to a generic JSON webhook when a backup is older than 26 hours, WAL archiving is failing or stale (idle databases are not flagged), disk use is above 80%, a unit has failed or the drill report is stale. Alerts are deduplicated and retried.
- **Docs.** `infra/prod/recovery/KEY-CUSTODY.md` and a Vietnamese server setup checklist (`infra/prod/recovery/SERVER-SETUP-CHECKLIST.md`) with English commands.

`python -B -m pytest -q -p no:cacheprovider infra/prod/recovery/alerting infra/prod/recovery/pitr infra/prod/recovery/test_ops_config.py` passed 44 tests offline:

- **Alert:** threshold edges, errored backups, idle versus stale WAL, segment rollover, notify and dedupe, delivery retry.
- **Drill:** identifier injection, overlap with live PGDATA or port, foreign directory refusal, PASS/FAIL rules, failure report and cleanup.
- **Units and templates:** structure of the 13 unit files, schedule and retention, `$$` escaping, `OnFailure` wiring, placeholder-only env templates.

`systemd-analyze` is not available on the Windows authoring host, so the units were checked by that structural test and by review. Both shell scripts pass `bash -n`.

Not verified yet: pgBackRest, PostgreSQL and `mc` have not run against a real server. The first manual drill (checklist step 9) is the first real proof of the RPO and RTO.
