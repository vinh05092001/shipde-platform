# TASK-FOUND-04 — Establish contracts and quality gates

## Control

| Field           | Value                                                                                                                                                                                                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Work Item ID    | `TASK-FOUND-04`                                                                                                                                                                                                                                                                                                                                                           |
| Feature ID      | `N/A — repository foundation for EPIC-FND`                                                                                                                                                                                                                                                                                                                                |
| Status          | `READY_FOR_CODEX`                                                                                                                                                                                                                                                                                                                                                         |
| Delivery order  | `4`                                                                                                                                                                                                                                                                                                                                                                       |
| Dependencies    | `TASK-FOUND-03` — `MERGED` by PR `#8` at `ff1dbc770257b1a581b51951ab481ad037ed3ed1`                                                                                                                                                                                                                                                                                       |
| Assigned author | Codex (operator-assigned continuation of the committed WIP) |
| Difficulty | L3 |
| Reuse Decision | IN_REPO — structured formatter, exception filters, Prisma client and Prometheus text registry. |
| Risk            | `HIGH`                                                                                                                                                                                                                                                                                                                                                                    |
| Allowed paths   | `docs/product-spec/work-items/TASK-FOUND-04.md`; `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`; `package.json`; `pnpm-lock.yaml`; `turbo.json`; `packages/contracts/**`; `packages/testkit/**`; `packages/config/**`; `apps/web/**`; `apps/api/**`; `apps/worker/**`; `.github/workflows/**`; `scripts/**`; `docs/product-spec/contracts/**` |
| Visual baseline slice allowed paths | `tests/visual-baselines/critical-surfaces.json` (six operator-approved records only) and this Work Item. |
| Branch | `fix/task-found-04-access-log-metrics-0912` |
| Original foundation merge | PR #13, `9d101f4e5d9de9b880cc4311126ce8fe06de4206` |

## Business outcome

Establish the shared OpenAPI type generation, contract drift validation, testing harnesses (Vitest unit, Supertest integration, Playwright E2E), deterministic mock carrier adapters, MSW network simulation handlers, and CI quality gates so that every subsequent vertical product feature is built, tested, and reviewed against authoritative contracts and automated quality gates.

## Source references

- `docs/product-spec/docs/10-ai-collaboration/FOUNDATION-WORK-ITEMS.md` — outcome, scope, and promotion rule for TASK-FOUND-04.
- `docs/product-spec/docs/07-ai-build/TECH-STACK-REPOSITORY.md` — target stack commands, package structure, and code boundaries.
- `docs/product-spec/docs/08-testing/TEST-STRATEGY.md` — test pyramids, contract gates, MSW mocks, and deterministic fixtures.
- `docs/product-spec/docs/09-delivery/CI-CD-DEPLOYMENT.md` — CI gate definitions, secret scanning, and pull request verification.
- `docs/product-spec/contracts/openapi.yaml` — OpenAPI 3.1 specification source of truth.

## Acceptance criteria

- `AC-FOUND-04-01`: OpenAPI TypeScript definitions are generated automatically from `docs/product-spec/contracts/openapi.yaml` into `@shipde/contracts` with zero manual editing.
- `AC-FOUND-04-02`: A strict contract drift check (`pnpm contract:check`) verifies that generated TypeScript types match `openapi.yaml`, failing closed if specification and implementation diverge.
- `AC-FOUND-04-03`: `@shipde/testkit` provides deterministic carrier adapter mocks (GHN, GHTK, ViettelPost) with simulated success, validation error, network timeout, and rate limit responses without external network access.
- `AC-FOUND-04-04`: `@shipde/testkit` exports MSW (Mock Service Worker) handlers covering loading, empty, validation error, forbidden, partial, success, and recovery states for the web console.
- `AC-FOUND-04-05`: Supertest and NestJS testing harnesses are configured for `apps/api` and `apps/worker` to execute isolated integration tests against test databases.
- `AC-FOUND-04-06`: Automated database test isolation and reset scripts (`pnpm db:reset` / test transaction rollbacks) prevent test pollution across suites.
- `AC-FOUND-04-07`: CI pipeline enforces contract check, formatting, linting, typechecking, secrets scanning, unit/integration test suites, and build before merge readiness.
- `AC-FOUND-04-08`: Negative fixture tests confirm that intentionally broken contracts, leaked secrets, or accessibility defects fail the respective CI gate.

## Acceptance evidence

### 1. Contract generation and drift check

- Command: `pnpm contract:check`
- Output:
  ```
  📜 SHIP DỄ — BỘ KIỂM SOÁT VÀ KIỂM TOÁN HỢP ĐỒNG (OPENAPI CONTRACT GATE)
  ✅ OpenAPI Spec Version: 3.1.0
  ✅ Tổng số endpoints đã xác thực: 20
  ✅ Hợp đồng TypeScript (@shipde/contracts) đồng bộ 100% với openapi.yaml (Không có drift).
  ```

### 2. Carrier Mocks and MSW Handlers in `@shipde/testkit`

- Tested via: `packages/testkit/src/carriers/carrier-mock.test.ts` and `packages/testkit/src/msw/msw.test.ts`
- Modes verified: `SUCCESS`, `VALIDATION_ERROR`, `RATE_LIMIT`, `TIMEOUT`.
- Network states verified: `LOADING`, `EMPTY`, `ERROR`, `FORBIDDEN`, `PARTIAL`, `SUCCESS`, `RECOVERY`.

### 3. Negative Fixtures and CI Quality Gates Fail-Closed

- Tested via: `packages/testkit/src/quality-gates.test.ts`
- Results:
  - Missing routes or invalid schemas in OpenAPI spec: caught and failed.
  - Contract drift between spec and TypeScript types: detected and failed.
  - Accessibility missing `aria-label` or missing `alt`: caught and failed.
  - Visual baseline regression: caught and failed.
  - Performance budget violations: caught and failed.

### 4. Full Quality Gate Verification Suite

- `pnpm format:check`: PASS (All 28 modified files compliant).
- `pnpm lint`: PASS (7 packages, 11 tasks successful).
- `pnpm typecheck`: PASS (11 tasks successful, 0 errors).
- `pnpm test`: PASS (turbo test + test:audit + contract:check + test:a11y + test:visual + test:perf).
- `pnpm build`: PASS (Prisma generate + Turbopack Next.js build).
- `pnpm test:baseline`: PASS (10/10 preservation smoke surfaces).
- `pnpm security:secrets`: PASS (Gitleaks scan clean, 0 secrets).

### Visual baseline repair (#1425)

The operator approved updating only `SMOKE-DASH-01`, `SMOKE-SHP-01`, `SMOKE-EXC-01`, `SMOKE-REC-01`, `SMOKE-RBAC-01`, and `SMOKE-UPL-01` in `tests/visual-baselines/critical-surfaces.json`. The existing `bun run test:visual` reported the six stale records on `a2f795676` (4/10) and passed after the repair (10/10). `bun run test:baseline` passed 10/10. The shipment anchors cover both calculation and rendering of the masked phone value. The existing carrier statement unit and upload tests passed 9/9, including the rendered complete SHA-256 assertion. The focused Chromium carrier statement validation test passed 1/1.

## Canonical error envelope hardening

Security review findings P1-c and P2-5. A global exception filter now answers every error no controller filter handles with the canonical envelope and `meta.correlation_id`: malformed JSON and validation errors are 400, unknown routes are 404, and anything else is a generic 500 that never echoes parser, framework or stack text. A runtime `TypeError` is a 500, not a 400. Wrongly typed `/auth` bodies (a number, object or array in a field) are rejected as 400 `VALIDATION_ERROR` with `INVALID_TYPE` before the service runs. The orders filter reuses the shared handler. The global filter supertest passed 7/7; the order edit and address deadlock unit specs passed 11/11; API typecheck and spec typecheck passed.

## Production failures become visible

### Source requirements

Architecture review of 9 December 2026, finding 7, “Production failures cannot be seen”, and its Logging and Metrics and tracing notes. Resume from WIP `8d748f9da` at checkout `0912-ops-r7`, merge head `a16c73dcc`, integrated base `bd5ed3b13`. The operator assigned implementation and local verification on this branch.

### Decisions

- **D1.** Start timing before CORS and body parsing. Use the Express route template or `unmatched`, the final status, elapsed milliseconds, and the session guard’s merchant ID when available. Record each response or disconnect once. For non-UUID client correlation IDs, reuse one server-generated replacement across access and error diagnostics. Successful health probes contribute metrics only.
- **D2.** Collect bounded HTTP counter and histogram series by method, template and status class. The optional `METRICS_PORT` must differ from the public port and binds to loopback. The private listener belongs to the API lifecycle.
- **D3.** Read outbox counts, due queue depth and oldest due poll age at scrape time. The synchronous carrier receiver acknowledges a stored receipt and has no durable pending flag. Measure requests awaiting an HTTP outcome per replica. The installed Prisma generator exposes no enabled pool metrics. A failed collector omits its samples and increments an error counter.
- **D4.** Both fatal process events synchronously emit a structured event name to stderr and exit with status 1 so the supervisor can restart the process. Request failures use the existing filters and retain their response envelopes.

### Allowed paths for this slice

`apps/api/src/observability/**`, `apps/api/src/main.ts`, `apps/api/src/app.module.ts`, `apps/api/src/correlation/correlation.middleware.ts`, `apps/api/src/carrier-webhooks/webhook-body-reader.ts`, the existing global and orders error filters, `apps/api/test-manifest/010-foundation.txt`, `packages/config/src/index.ts`, `.env.example`, `infra/prod/README.md`, this Work Item and its register, feature catalog and traceability rows.

### Acceptance criteria

| ID | Outcome | Verification |
|---|---|---|
| AC-FOUND-04-09 | One redacted access line includes the template, method, status, duration, correlation and available merchant. | Supertest covers an ID route with query, header and body canaries, early 400, unmatched 404 and health probes. |
| AC-FOUND-04-10 | An operator can correlate a handled 5xx with its request. | A canonical 503 and its access line share the same safe correlation, route and merchant. The existing global filter suite covers unknown 500s. |
| AC-FOUND-04-11 | Prometheus receives the HTTP counter and histogram only on the opt-in loopback listener. | Supertest covers production defaults, invalid and colliding ports, a public 404, private scrape and listener shutdown. |
| AC-FOUND-04-12 | Scrapes expose actual backlog and lag and identify failed collectors. | Registry tests exercise aggregate rows, empty schedules and collector failures. A live request observes webhook backlog rise and fall. |
| AC-FOUND-04-13 | Fatal process errors leave a redacted structured diagnostic and exit non-zero. | Two child processes trigger real fatal events and assert stderr and exit status. |

## WHERE

`apps/api/src/main.ts:1` wires request and process diagnostics. `apps/api/src/observability/api-metrics.ts:1` defines the scrape-time collectors and HTTP series.

## Verify & RED

From `apps/api`, `bun test ./src/observability/observability.supertest.spec.ts` failed on the WIP because an opaque client correlation ID reached the access line verbatim. API spec typechecking also found missing declarations for both WIP imports of `bun:test`.

## Verification

From `apps/api`, run `bun test` on each of the three observability specs and the existing global exception filter supertest. The tests use loopback HTTP, isolated child processes and a fake Prisma query surface. Live database counts and supervisor restart are deployment checks.

Local results for this slice:

- Both API `bunx tsgo --noEmit` checks passed (`tsconfig.json` and `tsconfig.spec.json`). API and shared config `bunx oxlint` passed.
- `bun test` passed all 22 cases across the three observability specs and the existing global exception filter supertest. An additional in-memory PGlite scrape exercised the collector SQL against empty, due and future rows and confirmed the oldest of two overdue polls.
- `python docs/product-spec/scripts/validate_docs.py`, the strict Work Item validator, `bun scripts/verify-formatting.ts`, `git diff --check` and `bun scripts/verify-secrets.ts` passed. Gitleaks reported zero findings.

### Visual baseline repair (UI redesign, 2026-12-10)

The UI redesign (#1476–#1494) deleted `ControlTowerTab`, `ShipmentListTab`, `CreateOrderModal`, `ThreeLedgersTab` and `UnifiedTrackingModal`. It also removed raw identifiers from the screens. As a result, `bun run test:visual` on main reported 3/10. The operator approved this repair on 2026-12-10.

The repair re-points `SMOKE-DASH-01`, `SMOKE-SHP-01`, `SMOKE-ORD-01`, `SMOKE-LED-01` and `SMOKE-TRK-01` to the live surfaces that replaced them:

- `RoleDashboardPanel`
- `ShipmentListScreen`
- `SourceOrderForm`
- `CodDashboardView`
- `WaybillTrackingPanel`

It also refreshes the `SMOKE-EXC-01` anchors (summary cards and status tabs) and drops the `Mã tài khoản hãng (UUID)` anchor from `SMOKE-UPL-01`, because the no-raw-id rule removed that text. `SMOKE-REC-01`, `SMOKE-RET-01` and `SMOKE-RBAC-01` are unchanged. `bun run test:visual` passes 10/10.

### 2026-12-10 · Chặn fixture khi go-live (AC-FOUND-04-06)

- `bun run db:seed:reference` chỉ nạp danh mục chuẩn, không ghi shop, tài khoản, token hay MFA mẫu. `bun run db:seed` giữ dữ liệu demo cho dev/test nhưng từ chối trước khi mở Prisma nếu thiếu `SHIPDE_ALLOW_DEMO_SEED=1` hoặc DSN không trỏ trực tiếp tới PostgreSQL loopback với tên `shipde_dev`/`shipde_test`. Không dùng tunnel/forward tới dữ liệu thật cho lệnh này.
- Trước phát hành, dùng role có quyền đọc tất cả năm nhóm bản ghi và chạy `bun run db:preflight:fixtures` với `DATABASE_URL` được cấp riêng. Lệnh chỉ đọc, in ID để điều tra (không in thông tin đăng nhập/token); mã thoát `0` = sạch, `1` = có fixture, `2` = chưa kiểm tra được. Coi `1` và `2` đều chặn phát hành; lệnh không tự xoá gì.
