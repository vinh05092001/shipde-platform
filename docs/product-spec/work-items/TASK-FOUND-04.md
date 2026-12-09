# TASK-FOUND-04 — Establish contracts and quality gates

## Control

| Field           | Value                                                                                                                                                                                                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Work Item ID    | `TASK-FOUND-04`                                                                                                                                                                                                                                                                                                                                                           |
| Feature ID      | `N/A — repository foundation for EPIC-FND`                                                                                                                                                                                                                                                                                                                                |
| Status          | `READY_FOR_CODEX`                                                                                                                                                                                                                                                                                                                                                         |
| Delivery order  | `4`                                                                                                                                                                                                                                                                                                                                                                       |
| Dependencies    | `TASK-FOUND-03` — `MERGED` by PR `#8` at `ff1dbc770257b1a581b51951ab481ad037ed3ed1`                                                                                                                                                                                                                                                                                       |
| Assigned author | `GEMINI`                                                                                                                                                                                                                                                                                                                                                                  |
| Risk            | `HIGH`                                                                                                                                                                                                                                                                                                                                                                    |
| Allowed paths   | `docs/product-spec/work-items/TASK-FOUND-04.md`; `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`; `package.json`; `pnpm-lock.yaml`; `turbo.json`; `packages/contracts/**`; `packages/testkit/**`; `packages/config/**`; `apps/web/**`; `apps/api/**`; `apps/worker/**`; `.github/workflows/**`; `scripts/**`; `docs/product-spec/contracts/**` |
| Visual baseline slice allowed paths | `tests/visual-baselines/critical-surfaces.json` (six operator-approved records only) and this Work Item. |
| Branch          | `feat/task-found-04-contracts-quality-gates`                                                                                                                                                                                                                                                                                                                              |
| Pull Request    | `#13`                                                                                                                                                                                                                                                                                                                                                                     |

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
