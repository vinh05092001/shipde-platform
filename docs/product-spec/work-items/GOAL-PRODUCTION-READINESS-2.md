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
| Allowed paths | `infra/prod/recovery/**`, this Work Item, its single additive delivery register row |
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
