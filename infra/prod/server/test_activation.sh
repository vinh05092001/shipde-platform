#!/usr/bin/env bash
set -euo pipefail
# Rehearse the activation journal and both rollback paths without touching systemd.
KIT=$(cd "$(dirname "$0")" && pwd)
# shellcheck disable=SC1091
source "$KIT/lib/releases.sh"
BASE=$(mktemp -d)
trap 'rm -rf -- "$BASE"' EXIT
die() { echo "$*" >&2; exit 1; }
mkdir "$BASE/releases"
old="$BASE/releases/20260101T010101Z-$(printf %040d 1)"
new="$BASE/releases/20260102T010101Z-$(printf %040d 2)"
mkdir "$old" "$new"
systemctl() { printf '%s\n' "$*" >>"$BASE/calls"; }
# Git for Windows has no unprivileged POSIX symlink on the test host.
if [[ $(uname -s) == MINGW* || $(uname -s) == MSYS* ]]; then
  link_to() { printf '%s\n' "$2" >"$BASE/$1"; }
  release_link() { if [[ -f $BASE/$1 ]]; then cat "$BASE/$1"; fi; }
fi
wait_ready() { [[ $(release_link current) != "$new" ]]; }
if (activate "$new") 2>/dev/null; then exit 1; fi
[[ -z $(release_link current) && ! -e $BASE/.switching ]]
grep -Fq 'disable --now shipde-worker' "$BASE/calls"
activate "$old"
if (activate "$new") 2>/dev/null; then exit 1; fi
[[ $(release_link current) == "$old" && -z $(release_link previous) ]]
wait_ready() { return 0; }
activate "$new"
[[ $(release_link current) == "$new" && $(release_link previous) == "$old" ]]
activate "$(release_link previous)"
[[ $(release_link current) == "$old" && $(release_link previous) == "$new" ]]
for n in 3 4 5 6 7 8; do mkdir "$BASE/releases/20260108T010101Z-$(printf '%040d' "$n")"; done
prune
[[ $(find "$BASE/releases" -mindepth 1 -maxdepth 1 -type d | wc -l) == 5 && -d $old && -d $new ]]
echo 'PASS: first deploy failure, automatic recovery, manual rollback and five retained releases.'
