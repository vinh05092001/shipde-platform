#!/bin/sh
# Install as /usr/local/sbin/pgbackrest-env (root:root 0755).
# Loads pgBackRest secrets (repo2 S3 keys, cipher passphrase) from a root/postgres-only env
# file, then runs pgbackrest with all arguments. Used by archive_command, restore_command,
# the systemd backup units, the restore drill and the alert script.
set -eu
ENV_FILE="${PGBACKREST_ENV_FILE:-/etc/pgbackrest/pgbackrest.env}"
if [ ! -r "$ENV_FILE" ]; then
  echo "pgbackrest-env: cannot read $ENV_FILE" >&2
  exit 78
fi
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
exec "${PGBACKREST_BIN:-/usr/bin/pgbackrest}" "$@"
