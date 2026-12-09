#!/bin/sh
# Install as /usr/local/lib/shipde-backup/minio-offsite-verify.sh (root:root 0755).
# Daily: one catch-up `mc mirror` pass (covers anything the --watch service missed while it
# was down), then prove the offsite copy matches the source. `mc mirror` alone is not proof:
# it can exit 0 with an empty destination, so the script also compares object counts and
# runs `mc diff`. Any difference that persists after a short wait fails the unit, which
# triggers backup-alert.service through OnFailure=.
set -eu
: "${MIRROR_SOURCE:?MIRROR_SOURCE is not set}"
: "${MIRROR_TARGET:?MIRROR_TARGET is not set}"
MC="${MC_BIN:-/usr/local/bin/mc}"
SETTLE_SECONDS="${MIRROR_SETTLE_SECONDS:-120}"

"$MC" --quiet mirror --overwrite --remove "$MIRROR_SOURCE" "$MIRROR_TARGET"

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
# mc output goes to a file first so an mc failure fails the script instead of counting as 0.
count() {
  "$MC" --json ls --recursive "$1" > "$WORK/ls.json" || exit 1
  grep -c '"type":"file"' "$WORK/ls.json" || true
}
differences() {
  "$MC" --json diff "$MIRROR_SOURCE" "$MIRROR_TARGET" > "$WORK/diff.json" || exit 1
  grep -c '"status":"success"' "$WORK/diff.json" || true
}

source_count=$(count "$MIRROR_SOURCE") || exit 1
target_count=$(count "$MIRROR_TARGET") || exit 1
diff_count=$(differences) || exit 1
if [ "$diff_count" -ne 0 ]; then
  # Uploads that land during the check show up as differences; re-check once after they settle.
  sleep "$SETTLE_SECONDS"
  diff_count=$(differences) || exit 1
fi

echo "source objects=$source_count offsite objects=$target_count differences=$diff_count"
if [ "$source_count" -gt 0 ] && [ "$target_count" -lt "$source_count" ]; then
  echo "offsite copy has fewer objects than the source" >&2
  exit 1
fi
if [ "$diff_count" -ne 0 ]; then
  echo "offsite copy differs from the source after ${SETTLE_SECONDS}s" >&2
  exit 1
fi
