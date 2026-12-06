# PostgreSQL backup and restore drill

Use this procedure for the pre-migration [recovery-point check](../../../docs/product-spec/docs/09-delivery/CI-CD-DEPLOYMENT.md#deployment) and the production-readiness restore drill. Record the chosen recovery point, UTC start and finish, outcome, and any application checks in the deployment or incident record. Route a failed backup or drill to the on-call owner and follow the [Operations Runbook](../../../docs/product-spec/docs/09-delivery/OPERATIONS-RUNBOOK.md) for incident handling.

## Capture and drill

Use Python 3.11+ and native `pg_dump`, `pg_restore`, and `createdb` on PATH. Match the PostgreSQL client and scratch server major version to the source for the drill. Use caller-provisioned, encrypted backup storage with a private existing directory on a filesystem that supports hard links. Allow space for the custom-format dump and its bundle while the backup runs. Use a private, encrypted temporary directory for the restore download or extraction.

```sh
python infra/prod/recovery/backup_restore.py pg-backup \
  --host "$SOURCE_HOST" --port "$SOURCE_PORT" --user "$SOURCE_READ_USER" \
  --db "$SOURCE_DB" --bundle "$BACKUP_BUNDLE"

python infra/prod/recovery/backup_restore.py pg-drill \
  --host "$SCRATCH_HOST" --port "$SCRATCH_PORT" --user "$SCRATCH_CREATE_USER" \
  --db "$SCRATCH_DB" --bundle "$BACKUP_BUNDLE"
```

Run the commands from the repository root. Supply credentials through a protected libpq password file (`PGPASSFILE`). The CLI takes plain host, port, username and database arguments. `--user` is required and must be a plain, nonempty role name (up to 63 ASCII letters, digits, underscores, periods or hyphens, beginning with a letter or underscore). The tool passes it explicitly to every native program and removes any inherited `PGUSER`, so the ambient environment or OS user never selects the role. Configure TLS verification for any separately approved remote execution. Grant the backup identity read access to the source objects. On the isolated scratch server, provision the roles named by the dump, permit the drill identity to restore their ownership and grants, and allow that identity to connect to the maintenance database `postgres` and create databases. Names passed to `--db` use up to 63 ASCII letters, digits, underscores, periods or hyphens, beginning with a letter or underscore.

The backup publishes a single ZIP with the native custom-format dump and its SHA-256 manifest. Publication fails if the destination exists. The drill validates the manifest and dump before calling `createdb` with `template0`. Use a different name from the recorded source. If the name already exists, PostgreSQL refuses creation and the drill stops. Restore runs in one transaction and replays object ownership and grants. Before recording a pass, verify the expected rows, schema and privileges. A failed restore can leave the newly created database empty. Inspect it and use a fresh name for a retry. Dispose of scratch data under your retention policy.

Use bundles from trusted backup storage. This procedure covers a logical backup of one database. Cluster roles, tablespaces, WAL/PITR, coordinated database and object recovery points, and recovery-time or recovery-point targets require separate operational validation.

## Reproduce the native acceptance test

Put a matching native PostgreSQL installation on PATH, including `initdb`, `postgres`, `pg_ctl` and `psql`. On Windows PowerShell, for a default PostgreSQL 16 installation:

```powershell
$env:Path = "C:\Program Files\PostgreSQL\16\bin;$env:Path"
python -B infra/prod/recovery/test_backup_restore.py -v
```

The test starts its own SCRAM-authenticated cluster on an ephemeral loopback port, verifies the restored fixture and refusal paths, then stops the server and removes its files. Missing binaries fail the test.

This procedure covers PostgreSQL only. S3/MinIO backup and restore requires its own independent verification and is not covered or asserted here.
