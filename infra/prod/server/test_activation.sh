#!/usr/bin/env bash
set -euo pipefail
# Rehearse the activation journal and both rollback paths without touching systemd.
KIT=$(cd "$(dirname "$0")" && pwd)
# shellcheck disable=SC1091
source "$KIT/lib/releases.sh"
# shellcheck disable=SC1091
source "$KIT/lib/migrations.sh"
BASE=$(mktemp -d)
ETC="$BASE/etc"
CONTROL=/usr/local/lib/shipde-server
trap 'rm -rf -- "$BASE"' EXIT
die() { echo "$*" >&2; exit 1; }
mkdir "$BASE/releases"
old="$BASE/releases/20260101T010101Z-$(printf %040d 1)"
new="$BASE/releases/20260102T010101Z-$(printf %040d 2)"
mkdir "$old" "$new"
interrupted=0
systemctl() {
  printf '%s\n' "$*" >>"$BASE/calls"
  if [[ $1 == restart && $interrupted == 1 ]]; then exit 137; fi
}
# Git for Windows has no unprivileged POSIX symlink on the test host.
if [[ $(uname -s) == MINGW* || $(uname -s) == MSYS* ]]; then
  link_to() { if [[ -n $2 ]]; then printf '%s\n' "$2" >"$BASE/$1"; else rm -f "$BASE/$1"; fi; }
  release_link() { if [[ -f $BASE/$1 ]]; then cat "$BASE/$1"; fi; }
fi
systemd-run() {
  printf '%s\n' "$@" >"$BASE/transient"
  if [[ " $* " == *' --unit=shipde-release-activate '* ]]; then
    local rc=0
    (activate "${@: -1}") || rc=$?
    recover_switch live
    return "$rc"
  fi
}
wait_ready() { [[ $(release_link current) != "$new" ]]; }
if (run_activation "$new") 2>/dev/null; then exit 1; fi
[[ -z $(release_link current) && ! -e $BASE/.switching ]]
grep -Fq 'disable --now shipde-worker' "$BASE/calls"
run_activation "$old"
if (run_activation "$new") 2>/dev/null; then exit 1; fi
[[ $(release_link current) == "$old" && -z $(release_link previous) ]]
interrupted=1
if (run_activation "$new") 2>/dev/null; then exit 1; fi
grep -Fxq 'RuntimeMaxSec=150s' "$BASE/transient"
grep -Fxq "ExecStopPost=/bin/bash $CONTROL/release-control.sh live" "$BASE/transient"
[[ $(release_link current) == "$old" && ! -e $BASE/.switching ]]
interrupted=0
wait_ready() { return 0; }
run_activation "$new"
[[ $(release_link current) == "$new" && $(release_link previous) == "$old" ]]
run_activation "$(release_link previous)"
[[ $(release_link current) == "$old" && $(release_link previous) == "$new" ]]

# At reboot, only the links are restored. systemd starts the applications afterward.
interrupted=1
if (activate "$new") 2>/dev/null; then exit 1; fi
[[ $(release_link current) == "$new" && -d $BASE/.switching ]]
calls=$(cat "$BASE/calls")
recover_switch boot
[[ $(release_link current) == "$old" && $(release_link previous) == "$new" && ! -e $BASE/.switching ]]
[[ $(cat "$BASE/calls") == "$calls" ]]
interrupted=0

# A is previous, B is current. C migrates successfully, then fails readiness.
head_a=sha256:a
head_b=sha256:b
head_c=sha256:c
candidate="$BASE/releases/20260103T010101Z-$(printf %040d 3)"
mkdir "$candidate"
record_migration "$new" empty "$head_a" ''
record_migration "$old" "$head_a" "$head_b" "$new"
rollback_compatible "$new" "$head_b"
record_migration "$candidate" "$head_b" "$head_c" "$old"
wait_ready() { [[ $(release_link current) != "$candidate" ]]; }
if (run_activation "$candidate") 2>/dev/null; then exit 1; fi
[[ $(release_link current) == "$old" && $(release_link previous) == "$new" ]]
rollback_compatible "$old" "$head_c"
rollback_compatible "$candidate" "$head_c"
if rollback_compatible "$(release_link previous)" "$head_c"; then exit 1; fi
if rollback_compatible "$old" sha256:unexpected; then exit 1; fi
record_migration "$candidate" "$head_c" "$head_c" "$old"
rollback_compatible "$old" "$head_c"
db_query() {
  case $1 in
    'SELECT to_regclass'*) echo "$db_table" ;;
    *'ORDER BY migration_name'*) echo "$db_rows" ;;
    *) return 1 ;;
  esac
}
db_table=f
[[ $(migration_head) == empty ]]
db_table=t db_rows='[["001","checksum-a"]]'
head=$(migration_head)
db_rows='[["001","checksum-b"]]'
[[ $(migration_head) != "$head" ]]
db_rows=unresolved
if migration_head; then exit 1; fi

for name in 001_initial 002_next; do mkdir -p "$candidate/prisma/migrations/$name"; done
sql="$candidate/prisma/migrations/001_initial/migration.sql"
printf 'SELECT 1;\n' >"$sql"
printf 'SELECT 2;\n' >"$candidate/prisma/migrations/002_next/migration.sql"
checksum=$(printf 'SELECT 1;\r\n' | sha256sum)
second=$(printf 'SELECT 2;\n' | sha256sum)
db_table=f
[[ $(candidate_migration_head "$candidate" before) == empty ]]
if candidate_migration_head "$candidate" after; then exit 1; fi
db_table=t
db_rows='[["001_initial","'"${checksum%% *}"'"]]'
[[ $(candidate_migration_head "$candidate" before) == "$(migration_head)" ]]
if candidate_migration_head "$candidate" after; then exit 1; fi
db_rows='[["001_initial","'"${checksum%% *}"'"],["002_next","'"${second%% *}"'"]]'
[[ $(candidate_migration_head "$candidate" after) == "$(migration_head)" ]]
mv "$candidate/prisma/migrations/002_next" "$BASE/"
if candidate_migration_head "$candidate" before; then exit 1; fi
if candidate_migration_head "$candidate" after; then exit 1; fi
mv "$BASE/002_next" "$candidate/prisma/migrations/"
printf 'SELECT 3;\n' >"$sql"
if candidate_migration_head "$candidate" before; then exit 1; fi
if candidate_migration_head "$candidate" after; then exit 1; fi

runuser() { printf '%s\n' "$*" >>"$BASE/backup"; return "$backup_status"; }
backup_status=0
backup_before_migrate "$BASE/backup.env"
[[ ! -e $BASE/backup ]]
printf '%s\n' enabled >"$BASE/backup.env"
backup_before_migrate "$BASE/backup.env"
grep -Fxq -- '-u postgres -- /usr/local/sbin/pgbackrest-env --stanza=shipde --type=incr backup' "$BASE/backup"
backup_status=1
if (backup_before_migrate "$BASE/backup.env") 2>/dev/null; then exit 1; fi

for svc in api worker web migrate; do
  release_env "$svc" "$candidate" /usr/local/bin/bun
  grep -Fxq -- "--uid=shipde-$svc" "$BASE/transient"
  grep -Fxq -- "--gid=shipde-$svc" "$BASE/transient"
  [[ $(grep '^EnvironmentFile=' "$BASE/transient") == "EnvironmentFile=$ETC/$svc.env" ]]
done
grep -Fq 'Before=shipde-worker.service shipde-api.service shipde-web.service' "$KIT/units/shipde-release-recover.service"
for n in 3 4 5 6 7 8; do mkdir "$BASE/releases/20260108T010101Z-$(printf '%040d' "$n")"; done
prune
[[ $(find "$BASE/releases" -mindepth 1 -maxdepth 1 -type d | wc -l) == 5 && -d $old && -d $new ]]
echo 'PASS: activation and recovery, per-user environments, migration history and rollback, and backup gating.'
