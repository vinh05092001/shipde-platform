#!/usr/bin/env bash
set -euo pipefail
set +x
# shellcheck source-path=SCRIPTDIR
source "$(dirname "$0")/lib/runtime.sh"
# shellcheck disable=SC1091
source "$KIT/lib/releases.sh"
# shellcheck disable=SC1091
source "$KIT/lib/migrations.sh"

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
  'Niêm phong bản build, kiểm tra các cấu hình riêng, sao lưu nếu đã cấu hình rồi chạy migration.' \
  'Nếu lỗi sau chuyển bản, khôi phục bản trước. Giữ 5 bản phát hành.'
if ((dry)); then exit 0; fi
host
lock_host
recover_pending_activation
current=$(release_link current)
release_link previous >/dev/null
[[ ! -e $ETC/.access-pending ]] || die 'Hãy xác nhận SSH mới qua VPN bằng install.sh --confirm-access trước khi phát hành.'
/usr/local/sbin/update-cloudflare-ips.sh --verify
for envfile in api worker web migrate; do
  file="$ETC/$envfile.env"
  [[ -s $file && ! -L $file && $(stat -c %u:%g:%a "$file") == 0:0:600 ]] ||
    die "Cần $envfile.env của root:root với quyền 0600. Chạy install.sh."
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
stage= building=0
cleanup() {
  if ((building)); then systemctl stop shipde-release-build.service || :; fi
  rm -rf -- "$tmp"
  if [[ -n $stage ]]; then rm -rf --one-file-system -- "$stage"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
git init --bare -q "$tmp/git"
git -C "$tmp/git" fetch --no-tags --depth=1 -- "$origin" "$ref"
sha=$(git -C "$tmp/git" rev-parse --verify 'FETCH_HEAD^{commit}')
candidate="$BASE/releases/$(date -u +%Y%m%dT%H%M%SZ)-$sha"
[[ ! -e $candidate ]] || die 'Đã có bản phát hành cùng tên; thử lại sau một giây.'
stage=$(mktemp -d "$BASE/releases/.build-XXXXXX")
chmod 0711 "$stage"
release="$stage/tree"
install -d -m 0700 -o shipde-build -g shipde-build "$release" "$stage/home"
builder_stopped() {
  local status=0
  pgrep -u shipde-build >/dev/null || status=$?
  [[ $status == 1 ]] || die 'Tài khoản build chưa dừng hoàn toàn hoặc không kiểm tra được tiến trình.'
}
builder_stopped
git -c core.autocrlf=false -C "$tmp/git" archive "$sha" |
  runuser -u shipde-build -- /usr/bin/env -i /bin/tar -x -C "$release"
public_url=$(python3 -B "$KIT/lib/environment.py" "$ETC" --public-build-url)
building=1
systemd-run --quiet --pipe --wait --collect --unit=shipde-release-build --uid=shipde-build \
  --working-directory="$release" -p Type=exec -p KillMode=control-group -p RuntimeMaxSec=45min \
  -p NoNewPrivileges=yes -p ProtectSystem=strict -p RestrictNamespaces=yes -p PrivateTmp=yes \
  -p "ReadWritePaths=$release $stage/home" \
  /usr/bin/env -i PATH=/usr/local/bin:/usr/bin:/bin HOME="$stage/home" \
  NEXT_PUBLIC_API_URL="$public_url" NEXT_TELEMETRY_DISABLED=1 /bin/bash -ec '
    bun --no-env-file install --frozen-lockfile --backend copyfile
    bun --no-env-file --bun turbo run build --env-mode=loose --filter=@shipde/api --filter=@shipde/web --filter=@shipde/worker
  '
building=0
chmod 0700 "$stage"
builder_stopped
git -c core.autocrlf=false -C "$tmp/git" archive "$sha" |
  python3 -I -B "$KIT/lib/seal.py" "$release"
chown -hR root:shipde "$release"
setfacl -R -P -b -k "$release"
chmod -R u=rwX,g=rX,o=,a-s,a-t "$release"
rm -rf --one-file-system -- "$release/apps/web/.next/cache"
ln -s /var/lib/shipde-web/cache "$release/apps/web/.next/cache"
mkdir "$release/edge-assets"
cp -RP "$release/apps/web/.next/static" "$release/edge-assets/next-static"
chmod -R a+rX "$release/edge-assets"
setfacl -m u:shipde-edge:--x "$release"
python3 -I -B "$KIT/lib/seal.py" "$release" --verify-permissions
mv -T "$release" "$candidate"
release=$candidate
cd "$release"
python3 -I -B "$KIT/lib/environment.py" "$ETC" --check-signing-keys
for svc in api worker; do
  release_env "$svc" "$release/apps/$svc" -p RuntimeMaxSec=60s \
    /usr/local/bin/bun --no-env-file -e "require('@shipde/config').validateConfig(process.env, '$svc')" ||
    die "Kiểm tra $svc.env thất bại. Kiểm tra cấu hình dịch vụ rồi thử lại."
done
release_env web "$release/apps/web" -p RuntimeMaxSec=60s /usr/local/bin/bun --no-env-file -e '
  if ((process.env.AUTH_TOKEN_SECRET?.length ?? 0) < 32 ||
      process.env.NEXT_PUBLIC_API_URL !== process.argv[1] ||
      process.env.API_BASE_URL !== "http://127.0.0.1:3001") process.exit(1)
' "$public_url" || die 'Kiểm tra web.env thất bại.'
backup_before_migrate /etc/pgbackrest/pgbackrest.env
before=$(candidate_migration_head "$release" before) ||
  die 'Không xác minh được migration của bản phát hành với lịch sử PostgreSQL. Dùng rollback.sh để quay lại bản được phép.'
release_env migrate "$release" -p RuntimeMaxSec=45min -p StateDirectory=shipde-migrate -p StateDirectoryMode=0700 \
  -p Environment=HOME=/var/lib/shipde-migrate /usr/local/bin/bun --no-env-file run db:migrate ||
  die 'Migration thất bại. Nhờ quản trị viên kiểm tra trạng thái Prisma trước khi thử lại.'
after=$(candidate_migration_head "$release" after) ||
  die 'Không xác minh được đủ migration và checksum PostgreSQL sau khi chạy.'
record_migration "$release" "$before" "$after" "$current"
if [[ $before == empty ]]; then
  # Read DBA input from the fetched Git object, outside the writable build directory.
  git -C "$tmp/git" show "$sha:infra/prod/db/rls-roles.sql" |
    PGOPTIONS='-c shipde.money_rollout_mode=off' runuser -u postgres -- psql -Xq -v ON_ERROR_STOP=1 -d shipde
fi
# Give the runtime roles DML rights on application objects only, with a separate DDL owner.
runuser -u postgres -- psql -Xq -v ON_ERROR_STOP=1 -d shipde <"$KIT/lib/runtime-grants.sql"
run_activation "$release"
prune
printf 'Đã triển khai %s\n' "$sha"
