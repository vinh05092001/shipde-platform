# GOAL-PRODUCTION-READINESS-7 — One-command server install and deploy kit

## Control

| Field | Value |
|---|---|
| Work Item ID | `GOAL-PRODUCTION-READINESS-7` |
| Feature ID | N/A |
| Status | `READY_FOR_CODEX` |
| Delivery order | `440` |
| Dependencies | `GOAL-PRODUCTION-READINESS-5` |
| Assigned author | Codex, by owner request |
| Difficulty | `L4` |
| Reuse Decision | `IN_REPO` |
| Allowed paths | `infra/prod/server/**`, this Work Item and its own delivery register row |
| Branch | `task/1212-server-kit` |
| Base SHA | `35a11d0a193a894a4651e8bb743b592ab888d4d4` |

## Business outcome

The owner can install the native Ubuntu 24.04 stack and deploy a selected Git revision with one command per operation.

## Acceptance

- Reuse the hardening, edge and recovery templates. Verify the admin path before changing access.
- Render runtime files from one owner configuration, preserving existing keys. Preview without root or writes.
- Build an isolated release, migrate once through the direct database connection, switch atomically, verify readiness and restore the prior application on failure.
- Report service, network, backup, disk and readiness failures. Document first install and recovery in Vietnamese.

## WHERE

- `infra/prod/hardening/README.md:19` specifies the host activation sequence.
- `infra/prod/README.md:90` defines runtime configuration.
- `infra/prod/recovery/SERVER-SETUP-CHECKLIST.md:1` specifies offsite prerequisites.
- The owner listed ingress before the firewall while also specifying the hardening README order. Network activation follows the README. Both access-changing phases check the current admin session.
- The checksums for Bun 1.4.5 (MIT) and Caddy 2.11.9 (Apache-2.0) come from the [Bun assets](https://github.com/oven-sh/bun/releases/expanded_assets/bun-v1.4.5) and [Caddy assets](https://github.com/caddyserver/caddy/releases/expanded_assets/v2.11.9).
- The installer builds the [MinIO server](https://github.com/minio/minio/releases/tag/RELEASE.2025-10-15T17-29-55Z) at `RELEASE.2025-10-15T17-29-55Z` and the [MinIO client](https://github.com/minio/mc/releases/tag/RELEASE.2025-08-13T08-35-41Z) at `RELEASE.2025-08-13T08-35-41Z`. Both use AGPL-3.0-or-later.
- The owner designated `feat/goal-production-readiness-7-server-kit` in the `1212-server-kit` checkout for the final repair. The control table and register carry the original intake branch.

## Quyết định bảo mật

Build chạy mã từ repository của chính chủ hệ thống sau khi đã được duyệt, với `bun install --frozen-lockfile`. Tính toàn vẹn của các gói phụ thuộc dựa vào mã băm trong lockfile. Bước kiểm tra cấu hình và migration chỉ nhận thông tin xác thực production khi chạy từ cây phát hành đã niêm phong thuộc root, sau khi tài khoản build đã dừng mọi tiến trình và mất toàn bộ quyền ghi vào cây, gồm cả `node_modules` và `dist`. Rủi ro còn lại là một gói phụ thuộc độc hại đã được khóa phiên bản, giống như khi ứng dụng đang chạy.

## Verify & RED

`bash infra/prod/server/test.sh` exited 1 with `install preview failed` before the entry points existed.

## Verification

- `bash infra/prod/server/test.sh` passes both previews twice with the same output and filesystem snapshot.
- `python -B infra/prod/server/test_environment.py` passes generation, preservation of pre-existing keys, special characters, secret-free output and a second render with unchanged bytes and timestamps.
- `bash infra/prod/server/test_activation.sh` passes failed first activation, failed update, manual rollback and pruning. The Windows rehearsal substitutes link operations and service restarts.
- Bash syntax checks, strict Work Item validation, `python docs/product-spec/scripts/validate_docs.py`, `git diff --check` and `bun run security:secrets` pass in the author checkout.
- ShellCheck and live Ubuntu/systemd acceptance were unavailable. Verify real reboot access, deployed application readiness, DNS, SMTP delivery and offsite recovery on an operator-controlled host.

### Final repair

- The revised MinIO, access and activation tests failed against the previous implementation. The revised seal test rejected the previous verifier because it accepted an untracked migration.
- The rootless tests pass for MinIO staging with private temporary storage, absent-timer and stalled-worker recovery, bounded confirmation, release sealing, and Prisma history checks before and after migration. The migration checks cover missing and changed SQL, incomplete history after migration and Prisma's CRLF checksum compatibility.
- The Windows rehearsal models Linux file modes for the seal check and substitutes systemd and PostgreSQL calls. Live Ubuntu, systemd cgroup behavior and Linux ACL enforcement remain unverified.
