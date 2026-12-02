# FEAT-CAR-07 — See whether each carrier connector is available, fast and fresh

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CAR-07` |
| Feature ID | `FEAT-CAR-07` |
| Status | `IN_PROGRESS` |
| Delivery order | 36, S02, EPIC-CAR |
| Dependencies | `TASK-FOUND-04` (MERGED). Consumes the merged FEAT-CAR-02 Slice A1 account model and scope (#709). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-02, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | `MEDIUM` — tenant-owned operational data; no credential, payload, money or carrier side effect |
| Allowed paths | Listed under Author boundary. |
| Reviewer | Codex — fresh independent cross-family review of the exact implementation head |
| Branch | `feat/feat-car-07-a1` |
| Pull Request | Not yet opened. Proposed title `[FEAT-CAR-07] Show connector health per carrier account`. |

Authored in `.worktrees/car07-a1` on base `7beca86c` (origin/main).

## Business outcome

A shop owner or delegated carrier manager can see, per connected carrier account, whether the connector is working right now: availability status, last successful and failed call, recent error rate, p50/p95 latency and how old the newest successful data is. They can tell a carrier outage from a slow connector or an idle one before shipments, quotes or tracking fail. Health comes from recorded real call outcomes, never from a simulated ping. [Catalog §3 FEAT-CAR-07](../docs/01-product/MASTER-FEATURE-CATALOG.md#3-carrier-accounts-and-configuration) · [SCR-CAR-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-car-01-carrier-accounts)

## Source references

| Authority | Requirement used here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md#3-carrier-accounts-and-configuration) | FEAT-CAR-07: availability, latency, error and data freshness. |
| [SCR-CAR-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-car-01-carrier-accounts) | Account list column "Health and last successful call". |
| [Internal API](../docs/05-api-integrations/INTERNAL-API.md) | `/carrier-accounts` covers connection, capability and health. |
| [Carrier adapter outcomes](../docs/05-api-integrations/CARRIER-ADAPTER.md#normalized-command-outcomes) | SUCCEEDED, REJECTED, OUTCOME_UNKNOWN, UNSUPPORTED, TEMPORARILY_UNAVAILABLE. |
| [Security, NFR and observability](../docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md#observability) | Carrier latency/error by account; 8 s default quote budget; provider health shown separately from platform availability. |
| [FEAT-COM-09 D1](FEAT-COM-09.md) | `EVT-COM-09-04` carrier API outage/timeout is owned by FEAT-CAR-07 (fixture-only until produced). |
| [FEAT-CAR-02 D2](FEAT-CAR-02.md) | Account metadata audience and `accountScope` row filter. |

## Preconditions and dependencies

TASK-FOUND-04 is MERGED. FEAT-CAR-02 Slice A1 (#709) is on main: `carrier_accounts` with environment, `loadGrants` and `accountScope`. No carrier adapter makes live calls yet, so A1 ships the recorder and the read; producers (CAR-04 test consumer, tracking polling, quoting) call the recorder as they land. FEAT-CAR-03 and FEAT-CAR-04 are being authored concurrently; A1 touches none of their files.

## Ambiguity and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. The sources leave the following open; Claude decided them under the Operator's standing authorization (2026-12-02). The Operator may override; the dependent rows then change before A2.

1. **D1 — Evidence source.** Health is computed from an append-only `carrier_call_events` table (merchant, account, operation, outcome, latency, time), written by `CarrierCallRecorder` after each real carrier call. Rationale: no source defines a ping endpoint, a synthetic probe would call carriers and spend quota, and real outcomes are what shops experience. Rows hold no payload, credential or recipient data. A composite FK binds the event to an account of the same merchant; a trigger rejects UPDATE. DELETE stays possible for account cascade and a later retention job.
2. **D2 — Failure classification.** OUTCOME_UNKNOWN and TEMPORARILY_UNAVAILABLE are connector failures. REJECTED counts as available (the carrier answered); credential or business rejections are CAR-04/CAR-05 concerns. UNSUPPORTED makes no call and is not recorded.
3. **D3 — Thresholds as code constants** in `health-policy.ts`, each with its rationale: 15-minute window; 5-call minimum before a rate or p95 verdict; DEGRADED at ≥ 5 % errors or p95 ≥ 5000 ms (leaves under 3 s of the 8 s quote budget); DOWN at ≥ 50 % errors; STALE without a successful call for 60 minutes; seven-day lookback. Status precedence: UNKNOWN (no call) → DOWN → STALE → DEGRADED → HEALTHY. Rationale: reviewed, versioned and testable; per-tenant tuning has no source.
4. **D4 — Audience.** Same as the CAR-02 list (D2 there): `iam:connect_observe_token` through `PermissionsGuard`, live grants re-read in one RepeatableRead snapshot, `accountScope` applied before paging. PLATFORM_ADMIN and support are denied as in CAR-02. An empty account scope returns an empty list.
5. **D5 — Data freshness** is the age of the last SUCCEEDED call. Provider data timestamps (for example tracking event time) belong to their producers and can refine this later.
6. **D6 — Placement.** A separate `carrier-health` module with its own route `GET /api/v1/carrier-health`, filter and contract, so A1 does not edit CAR-02/03/04 files. The CAR-02 list keeps `health: 'UNKNOWN'` until A2 joins the two.
7. **D7 — Page bound.** `page` reuses the CAR-02 parser (1 to 100000) and the operation documents that maximum inline, as `listWarehouses` documents its own, instead of the shared unbounded `Page` parameter. Rationale: an unbounded offset is a cost without a use; changing the shared parameter would alter other operations.

## Author boundary

Claude authors A1 because it is a bounded read model on merged code with no carrier side effect; Codex reviews. A1 paths:

- `apps/api/src/carrier-health/**`, one module registration in `apps/api/src/app.module.ts`, test registration in `apps/api/package.json`.
- `prisma/schema.prisma` (new model and one back-relation), `prisma/migrations/20261202150000_feat_car_07_call_events/`.
- `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts` (generated), `packages/contracts/src/index.ts`.
- This Work Item, its register row and the FEAT-CAR-07 row of `docs/product-spec/docs/00-control/TRACEABILITY.md`.

A2 adds `apps/api/src/carrier-accounts/carrier-accounts.service.ts` (list health field) and the notification producer. B adds `apps/web/src/features/carriers/accounts/**` and its tests.

## Slice sizing rule

A1 is about 360 hand-written production lines in the new module plus migration, schema and wiring; generated contracts and OpenAPI are outside the estimate. Each file stays under 300 lines.

## In scope

A1: the recorder (validated, tenant-bound, append-only), the guarded read with per-account status, calls, failures, error rate, p50/p95 latency, last success/failure and freshness, page and page_size, canonical errors with `meta.correlation_id`, OpenAPI and generated types.

## Out of scope

Live carrier calls or probes, circuit breaking and failure isolation (FEAT-CAR-08), credential expiry (FEAT-CAR-05), per-capability health (FEAT-CAR-06), outage notifications (A2), retention job (A2), UI (B), per-tenant thresholds.

## Business rules and edge cases

- Tenant and account scope are resolved server-side on every request; an account in another tenant never appears and cannot receive an event of this tenant (composite FK).
- An account with no recorded call is UNKNOWN with null rates and freshness, not HEALTHY.
- Fewer than five calls in the window never produce DOWN or DEGRADED from rate or latency alone; freshness still applies.
- Accounts without an environment (legacy) are excluded, as in the CAR-02 list.
- The evaluation clock is the database transaction time, returned as `meta.evaluated_at`; events after it are ignored.
- A recording failure must not change a carrier command outcome: callers outside a transaction use `recordBestEffort`, which logs no field values.
- Repeated GETs are safe and change nothing.

## Constitution check

- [x] **Tenant scope**: account query and event aggregate both filter by session merchant; FK binds events to the owning tenant.
- [x] **RBAC & permissions**: `SessionGuard`, `PermissionsGuard` and live grants; empty scope denies.
- [x] **Audit & sensitive data**: no payload, token or PII is stored or returned; validation errors name fields only. The read is not a sensitive action, so no audit row is written.
- [x] **VND integer arithmetic**: no money.
- [x] **Carrier reconciliation**: no carrier operation is issued.
- [x] **Tests at the lowest useful level**: thresholds and validation by unit tests; HTTP + PostgreSQL for scope and integrity.

## UI states

Slice B on SCR-CAR-01: loading, empty (no accounts), UNKNOWN shown as "Chưa có dữ liệu", status chip with text label for each status, last successful call in business time, forbidden and session-expired guidance, 503 retry with correlation ID.

## API, event and data impact

- `GET /api/v1/carrier-health?page&page_size` → `data[]` of `CarrierHealth`, `meta { correlation_id, page, page_size, window_minutes, evaluated_at }`. 400 VALIDATION_ERROR, 401, 403, 503. Additive; no existing operation changes.
- New table `carrier_call_events` with index `(merchant_id, account_id, occurred_at)`, outcome and latency checks and a no-update trigger. Additive migration.
- `CarrierCallRecorder` is exported by `CarrierHealthModule` for producers.
- No event, outbox message or job in A1.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CAR-07-01 | A1. Owner has a healthy, a failing and an idle account plus a legacy one, with events inside and outside the window | 200 per in-scope account: HEALTHY with p50/p95 500/1000 ms, DOWN at 0.6 error rate, UNKNOWN with nulls; old failure kept as last failure; legacy excluded; no operation or secret field | integration, HTTP + PostgreSQL |
| AC-CAR-07-02 | A1. Another tenant, a delegate scoped to one account, an empty scope, a role without permission, PLATFORM_ADMIN, an expired session and a bad page size | Foreign rows never appear; delegate sees only its account; empty scope gets []; 403/403/401/400 canonical errors with matching correlation and no data | integration, HTTP + PostgreSQL |
| AC-CAR-07-03 | A1. Evaluate never-called, healthy, rate and latency thresholds, too-few-samples, stale and failure-only stats | Status follows D3 precedence; error rate rounds to 4 decimals; freshness in seconds | unit |
| AC-CAR-07-04 | A1. Record events with a bad id, operation, outcome, latency or time | Each is rejected naming only the field; no submitted value appears | unit |
| AC-CAR-07-05 | A1. Record for a foreign tenant's account, update a stored event, best-effort record that fails | Foreign pairing rejected; update rejected and row unchanged; best effort returns false and writes nothing | integration, PostgreSQL |
| AC-CAR-07-06 | A2. List carrier accounts after events exist | `GET /carrier-accounts` health equals the health view status | integration, HTTP + PostgreSQL |
| AC-CAR-07-07 | A2. An account becomes DOWN, stays DOWN, then recovers | One `EVT-COM-09-04` incident per outage with a new incident id after recovery | integration, outbox |
| AC-CAR-07-08 | A2. Retention runs over events older than the lookback | Old events deleted in bounded batches; health within the lookback unchanged | integration, PostgreSQL |
| AC-CAR-07-09 | B. Owner opens SCR-CAR-01 with accounts in each status | Accessible Vietnamese health column with last successful call from the live API | e2e, browser + live API |
| AC-CAR-07-10 | B. Loading, empty, forbidden, expired and 503 states | Each state explicit with recovery and correlation ID | integration, component states |

## Task breakdown

- [x] `T01` [P] Write the A1 unit tests (AC-03, AC-04) and Supertests (AC-01, AC-02, AC-05).
- [x] `T02` Implement migration, recorder, policy, service, controller, filter and contract to pass `T01`.
- [ ] `T03` A2: failing tests for AC-06–08, then list join, outage producer and retention.
- [ ] `T04` [P] B: failing component and journey tests for AC-09–10.
- [ ] `T05` B: health column on SCR-CAR-01; run the full verification suite and attach evidence.

## Author checklist

- [ ] Run pnpm ai:check and paste its summary in the PR (controller runs it in the isolated gate).

## Verification commands

```text
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-CAR-07 --file docs/product-spec/work-items/FEAT-CAR-07.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-health/carrier-health.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-health/carrier-health.supertest.spec.ts
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test:specs
pnpm ai:check
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/carrier-health/health-policy.ts:24` — D3 thresholds; status precedence at `:63`.
- `apps/api/src/carrier-health/carrier-health.service.ts:50` — live grants and CAR-02 account scope; bounded aggregate at `:76`.
- `apps/api/src/carrier-health/carrier-call-recorder.ts:54` — producer API; validation at `:21`.
- `apps/api/src/carrier-health/carrier-health.controller.ts:35` — guarded GET.
- `prisma/migrations/20261202150000_feat_car_07_call_events/migration.sql:36` — append-only trigger; model at `prisma/schema.prisma:781`.
- `docs/product-spec/contracts/openapi.yaml:2816` — listCarrierHealth.

## Verify & RED

Unit, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/carrier-health/carrier-health.unit.spec.ts`.

- RED (2026-12-02, policy with `rate > degradedErrorRate` and no freshness check; recorder without the time check): pass 0, fail 2. AC-03 `rate at degraded: actual 'HEALTHY', expected 'DEGRADED'`; AC-04 `Missing expected exception`.
- GREEN: pass 2, fail 0.

Supertest: `tsx --tsconfig tsconfig.json --test src/carrier-health/carrier-health.supertest.spec.ts` with an injected `DATABASE_URL`. Not run by the author (no Docker in the writer environment); the controller runs it in the isolated gate. Expected RED on the base: 404 for every GET where 200 is expected, and `carrierCallEvent` undefined for AC-05.

## Codex review record

| Review round | Commit | Verdict | Findings resolved |
|---|---|---|---|
| 1 | e0ea4cad | FAIL | 6: catch-all 503 filter, exact-ratio and millisecond classification, OpenAPI 3.1 null types, documented page bound, type-checked recorder fields |

## PR receipt metrics

- `elapsed READY->merge`: pending
- `repair rounds`: pending
- `gate time`: pending
- `cleanup disposition`: PENDING

## Residual limitations

- No producer records events yet, so every account reads UNKNOWN until CAR-04, tracking or quoting call `CarrierCallRecorder`. Owner: those Work Items. Risk: low; UNKNOWN is truthful.
- The CAR-02 list still returns `health: 'UNKNOWN'` (A2, AC-06). Outage notifications (AC-07) and retention (AC-08) are A2. UI is Slice B.
- The aggregate reads up to seven days of events per account; a high-volume account may need a rollup before the retention job lands. Owner: A2.
- Supertests were written but not executed by the author; the isolated gate result is pending.
