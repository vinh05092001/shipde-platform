#!/usr/bin/env bash
set -euo pipefail
set +x
# shellcheck source-path=SCRIPTDIR
source "$(dirname "$0")/lib/runtime.sh"
# shellcheck disable=SC1091
source "$KIT/lib/releases.sh"

dry=0 ref=
for arg in "$@"; do
  case $arg in
    --dry-run) dry=1 ;;
    -*) die 'Tùy chọn không hợp lệ.' ;;
    *) [[ -z $ref ]] || die 'Chỉ chọn một git-ref.'; ref=$arg ;;
  esac
done
if ((dry)); then ref=${ref:-main}; fi
[[ -n $ref ]] && git check-ref-format "refs/shipde/$ref" || die 'Cách dùng: deploy.sh [--dry-run] <git-ref>'
printf '%s\n' "Lấy Git ref $ref vào $BASE/releases/<thời-gian>-<sha>." \
  'Cài bun install --frozen-lockfile, tạo Prisma client và build API, web, worker.' \
  'Chạy prisma migrate deploy một lần, chuyển current, khởi động lại và kiểm tra readiness.' \
  'Nếu lỗi sau chuyển bản, khôi phục bản trước. Giữ 5 bản phát hành.'
if ((dry)); then exit 0; fi
host
lock_host
recover_switch
release_link current >/dev/null
release_link previous >/dev/null
/usr/local/sbin/update-cloudflare-ips.sh --verify
for envfile in common api worker web migrate; do
  [[ -s $ETC/$envfile.env ]] || die "Thiếu $envfile.env. Chạy install.sh."
done
for svc in "${services[@]}"; do
  [[ $(systemctl show "$svc" -p LoadState --value) == loaded ]] || die 'Chưa cài đủ systemd unit.'
done
umask 027
repo=$(cd "$PROD/../.." && pwd -P)
# shellcheck disable=SC1091
source "$ETC/host.env"
origin=${GIT_REMOTE:-}
if [[ -z $origin ]]; then
  origin=$(git -C "$repo" remote get-url origin) || die 'Điền GIT_REMOTE trong config.env hoặc chép cả thư mục .git.'
fi
[[ ! $origin =~ ^https?://[^/]*@ ]] || die 'Dùng khóa Git chỉ đọc, bỏ thông tin đăng nhập khỏi URL.'
tmp=$(mktemp -d)
release=
cleanup() {
  local rc=$?
  if ((rc != 0)) && [[ -d $BASE/.switching ]]; then
    recover_switch || printf '%s\n' 'Cần kiểm tra bản cũ và các dịch vụ trước khi mở lại lưu lượng.' >&2
  fi
  rm -rf -- "$tmp"
  # Retain the candidate if an interrupted activation still needs recovery.
  if ((rc != 0)) && [[ -n $release && ! -d $BASE/.switching && $(release_link current) != "$release" ]]; then
    rm -rf --one-file-system -- "$release"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
git init --bare -q "$tmp/git"
git -C "$tmp/git" fetch --no-tags --depth=1 -- "$origin" "$ref"
sha=$(git -C "$tmp/git" rev-parse --verify 'FETCH_HEAD^{commit}')
candidate="$BASE/releases/$(date -u +%Y%m%dT%H%M%SZ)-$sha"
mkdir -m 0750 "$candidate"
release=$candidate
chown shipde-build:shipde-build "$release"
as_builder() { runuser -u shipde-build -- "$@"; }
git -c core.autocrlf=false -C "$tmp/git" archive "$sha" | as_builder tar -x -C "$release"
cd "$release"
# Pass only the public build setting. Turbo's graph runs db:generate before workspace builds.
public_url=$(python3 -B "$KIT/lib/environment.py" "$ETC" --public-build-url)
build() {
  as_builder env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/var/cache/shipde-build \
    NEXT_PUBLIC_API_URL="$public_url" NEXT_TELEMETRY_DISABLED=1 "$@"
}
build bun install --frozen-lockfile --backend copyfile
build bun --bun turbo run build --env-mode=loose --filter=@shipde/api --filter=@shipde/web --filter=@shipde/worker
for artifact in apps/api/dist/main.js apps/worker/dist/main.js apps/web/.next/BUILD_ID; do
  [[ -s $artifact ]] || die "Thiếu sản phẩm build $artifact."
done
rm -rf -- apps/web/.next/cache
ln -s /var/lib/shipde-web/cache apps/web/.next/cache
mkdir edge-assets
cp -R apps/web/.next/static edge-assets/next-static
for svc in api worker; do
  systemd-run --quiet --pipe --wait --collect --uid=shipde-build --working-directory="$release/apps/$svc" \
    -p "EnvironmentFile=$ETC/common.env" -p "EnvironmentFile=$ETC/$svc.env" \
    /usr/local/bin/bun --no-env-file -e "require('@shipde/config').validateConfig(process.env, '$svc')"
done
fresh_db=$(runuser -u postgres -- psql -XAt -d shipde -c "SELECT to_regclass('public._prisma_migrations') IS NULL")
(
  # shellcheck disable=SC1091
  source "$ETC/migrate.env"
  export DATABASE_URL
  as_builder /usr/local/bin/bun run db:migrate
)
if [[ $fresh_db == t ]]; then
  # Read DBA input from the fetched Git object, outside the writable build directory.
  git -C "$tmp/git" show "$sha:infra/prod/db/rls-roles.sql" |
    PGOPTIONS='-c shipde.money_rollout_mode=off' runuser -u postgres -- psql -Xq -v ON_ERROR_STOP=1 -d shipde
fi
# Give the runtime roles DML rights on application objects only, with a separate DDL owner.
runuser -u postgres -- psql -Xq -v ON_ERROR_STOP=1 -d shipde <"$KIT/lib/runtime-grants.sql"
chown -hR root:shipde "$release"
chmod -R u=rwX,g=rX,o= "$release"
setfacl -m u:shipde-edge:--x "$release"
chmod -R a+rX edge-assets
activate "$release"
prune
printf 'Đã triển khai %s\n' "$sha"
