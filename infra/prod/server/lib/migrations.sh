#!/usr/bin/env bash
db_query() {
  runuser -u postgres -- psql -XAt -v ON_ERROR_STOP=1 -d shipde -c "$1"
}
migration_history() {
  local table rows
  table=$(db_query "SELECT to_regclass('public._prisma_migrations') IS NOT NULL") || return 1
  if [[ $table == f ]]; then printf '%s\n' empty; return; fi
  [[ $table == t ]] || return 1
  rows=$(db_query "SELECT CASE WHEN count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL) > 0
    THEN 'unresolved' ELSE COALESCE(json_agg(json_build_array(migration_name, checksum) ORDER BY migration_name)
    FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL)::text, '[]') END
    FROM public._prisma_migrations") || return 1
  [[ $rows == \[*\] ]] || return 1
  printf '%s\n' "$rows"
}
migration_head_from_history() {
  local rows=$1 hash
  if [[ $rows == empty ]]; then printf '%s\n' empty; return; fi
  hash=$(printf '%s' "$rows" | sha256sum) || return 1
  printf '%s\n' "sha256:${hash%% *}"
}
migration_head() {
  local rows
  rows=$(migration_history) || return 1
  migration_head_from_history "$rows"
}
candidate_migration_head() {
  local rows
  rows=$(migration_history) || return 1
  python3 -I -B "$KIT/lib/migration-history.py" "$1/prisma/migrations" "$2" <<<"$rows" || return 1
  migration_head_from_history "$rows"
}
record_migration() {
  local release=$1 before=$2 after=$3 fallback=$4
  printf '%s\n' "$after" >"$release/.migration-head"
  if [[ $before != "$after" ]]; then
    printf '%s\n' "$after" "$fallback" >"$BASE/.db-compat.new"
    mv -Tf "$BASE/.db-compat.new" "$BASE/.db-compat"
  fi
  sync -f "$BASE"
}
rollback_compatible() {
  local target=$1 head=$2 allowed fallback
  if [[ -f $target/.migration-head && $(cat "$target/.migration-head") == "$head" ]]; then return 0; fi
  [[ -f $BASE/.db-compat ]] || return 1
  { IFS= read -r allowed && IFS= read -r fallback; } <"$BASE/.db-compat" || return 1
  [[ $allowed == "$head" && $fallback == "$target" ]]
}
backup_before_migrate() {
  if [[ -s $1 ]]; then
    printf '%s\n' 'Đang tạo bản sao PostgreSQL trước khi đổi schema.'
    runuser -u postgres -- /usr/local/sbin/pgbackrest-env --stanza=shipde --type=incr backup ||
      die 'Không tạo được bản sao PostgreSQL. Dừng trước khi chạy migration.'
  fi
}
