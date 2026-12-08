# FEAT-CAR-07 — See whether each carrier connector is available, fast and fresh

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CAR-07` |
| Feature ID | `FEAT-CAR-07` |
| Status | `IN_PROGRESS` |
| Delivery order | 36, S02, EPIC-CAR |
| Dependencies | `TASK-FOUND-04` (MERGED). Consumes the merged FEAT-CAR-02 Slice A1 account model and scope (#709). |
| Assigned author | `CLAUDE` (Plan, A1, A2 and B); `CODEX` (health metrics follow-up, 2026-12-07) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | `MEDIUM` — tenant-owned operational data; no credential, payload, money or carrier side effect |
| Allowed paths | Listed under Author boundary. |
| Reviewer | Codex — fresh independent cross-family review of the exact implementation head |
| Branch | `feat/feat-car-07-health-metrics` |
| Pull Request | A1 merged as #722 (`10c316ce`). A2 merged as #743 (`2aaac0b7`). B merged as #936 (`da0a90b4`). Health metrics follow-up pending. |

A1 was authored in `.worktrees/car07-a1` on base `7beca86c`. A2 was authored in `.worktrees/car07-a2` on base `10c316ce`. B is authored in `.worktrees/car07b` on base `1b380748` (origin/main).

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
8. **D8 — Outage incident (A2).** An incident opens when an account's status is DOWN and none is open, and resolves only when the status is HEALTHY or DEGRADED, that is when calls are answered again. STALE and UNKNOWN keep it open: silence is no proof of recovery. Resolution also needs a successful call after the incident opened, because a success from before the outage stays fresh once the failures age out of the window. The resolution row is written only after the opening row has left dispatch (published, failed for good or cleaned up): the worker handles rows independently, so a resolution processed first would leave a late opening notice ACTIVE for a closed incident; until then the incident stays open and a later tick resolves it. Each incident has its own id, used as `incident_id`, `source.id` and group key, so a later outage is a new notice and the resolution closes only its own notice. `failure_kind` is `outage`, because DOWN is an error-rate verdict that already counts OUTCOME_UNKNOWN timeouts; a separate timeout kind needs latency evidence no source defines. The incident row and its `EVT-COM-09-04` outbox row (FEAT-COM-09 D6 keys) commit in one transaction.
9. **D9 — Where the sweep runs.** A `CarrierHealthMaintenance` timer in the API process runs every 60 seconds (well inside the 15-minute window), as the exports and imports maintenance already do; the worker has no carrier-health code. Each sweep takes at most 500 candidate accounts in random order (accounts with a call in the window, never a future one, plus accounts with an open incident, all limited to accounts with an environment; legacy accounts are out of scope), so a backlog is fair across ticks. Each tenant is reconciled in its own transaction under a per-tenant advisory lock and evaluated at a clock read after the lock; a partial unique index keeps one open incident per account, so concurrent API instances cannot announce one outage twice. One tenant's failure does not stop the others.
10. **D10 — Retention.** Events at or before the lookback start (now minus 168 hours) are deleted, at most 1000 rows per statement and 20 statements per tick, oldest first, over a new `occurred_at` index. Every health read filters `occurred_at > lookback start`, so deletion never changes a reported value. Retention is one platform policy for every tenant; no tenant input selects rows. The sweep and the purge accept an internal tenant list so integration tests touch only their own fixtures; the timer passes none. Incident rows are small and kept until their account is deleted.
11. **D11 — Slice B status source.** The health column shows the status and the last successful call of the same `GET /carrier-health` row, so both come from one evaluation. Until that row is loaded, or when the read fails or an account has no row, the status falls back to the `health` field of the account list (A2 computes it with the same policy). Rationale: one source per row avoids a status that contradicts its own timestamp.
12. **D12 — Slice B labels.** HEALTHY "Hoạt động tốt", DEGRADED "Chậm hoặc lỗi một phần", DOWN "Gián đoạn", STALE "Lâu chưa gọi thành công", UNKNOWN "Chưa có dữ liệu". Each chip carries its text, so colour never carries meaning alone. The last successful call is shown in business time (Asia/Ho_Chi_Minh) through the existing `formatOccurredAt` helper; null reads "Chưa có lần gọi thành công trong 7 ngày qua".
13. **D13 — Slice B health read failures.** The account list keeps its CAR-02 loading, empty, forbidden, expired and 503 states. A failed health read does not hide the list: a polite status notice above the rows names the cause (forbidden, expired with a sign-in link, unavailable or unreadable with a retry button) and the correlation ID, and each row says its last successful call could not be loaded. Rationale: the health read is supplementary to the list; a second alert would compete with the list's own alerts. The read is skipped while the list is empty; a malformed 200 is treated as unreadable. Pages of 200 rows are read until a short page, at most 50 pages.
14. **D14 — Health metrics.** The row disclosure shows the error rate with the failed and total calls, p50 and p95 latency, elapsed time since the last success at evaluation, and the last failure in Vietnam time. It uses the same authorized health row as the status and last success. A missing row has no disclosure. A present row distinguishes missing observations from zero errors.

## Author boundary

Claude authors A1 because it is a bounded read model on merged code with no carrier side effect; Codex reviews. A1 paths:

- `apps/api/src/carrier-health/**`, one module registration in `apps/api/src/app.module.ts`, test registration in `apps/api/package.json`.
- `prisma/schema.prisma` (new model and one back-relation), `prisma/migrations/20261202150000_feat_car_07_call_events/`.
- `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts` (generated), `packages/contracts/src/index.ts`.
- This Work Item, its register row and the FEAT-CAR-07 row of `docs/product-spec/docs/00-control/TRACEABILITY.md`.

A2 paths:

- `apps/api/src/carrier-health/**` (shared stats, outage sweep, retention, maintenance timer, A2 tests), test registration in `apps/api/package.json`.
- `apps/api/src/carrier-accounts/carrier-accounts.service.ts`: one import and the health lookup in the list only (FEAT-CAR-02 A2 edits the same module in parallel).
- `prisma/schema.prisma` (one model, one back-relation, one index), `prisma/migrations/20261202183000_feat_car_07_outage_retention/`.
- `docs/product-spec/contracts/openapi.yaml` (`CarrierAccountSummary.health` enum) and the generated `packages/contracts/src/openapi.ts`.
- This Work Item, its register row and the FEAT-CAR-07 row of `TRACEABILITY.md`.

B paths:

- `apps/web/src/features/carriers/accounts/**` (new `health.ts` and `AccountHealth.tsx`; in `api.ts` only `export` on the shared transport helpers; in `CarrierAccountsPanel.tsx` one import, one hook call, the notice and the cell, kept away from the FEAT-CAR-05 B hunks).
- `apps/web/src/tests/carrier-health.test.ts` and `apps/web/e2e/carrier-health.interactions.spec.ts`.
- This Work Item, its register row and the FEAT-CAR-07 row of `TRACEABILITY.md`.

Health metrics follow-up paths:

- `apps/web/src/features/carriers/accounts/{health.ts,AccountHealth.tsx}`, `apps/web/src/tests/carrier-health.test.ts`, and `apps/web/e2e/carrier-health.interactions.spec.ts`.
- This Work Item, its register row and the FEAT-CAR-07 row of `TRACEABILITY.md`.

## Slice sizing rule

A1 is about 360 hand-written production lines in the new module plus migration, schema and wiring; generated contracts and OpenAPI are outside the estimate. A2 is about 330 production lines for AC-06, AC-07 and AC-08 together, so no A3 split was needed. Each file stays under 300 lines. B is about 250 production lines in two new files plus a small panel edit; it covers AC-09 and AC-10 together.

## In scope

A1: the recorder (validated, tenant-bound, append-only), the guarded read with per-account status, calls, failures, error rate, p50/p95 latency, last success/failure and freshness, page and page_size, canonical errors with `meta.correlation_id`, OpenAPI and generated types.

A2: the `GET /carrier-accounts` health field from the same evaluation, the outage incident with its `EVT-COM-09-04` active and resolution outbox rows, bounded retention, and the 60-second maintenance timer.

B: on SCR-CAR-01 Accounts, a Vietnamese health cell per account (text status chip and last successful call in business time) read from `GET /carrier-health`, with explicit loading and failure states for that read (D11–D13). Error rate, latency and freshness figures stay in the API; a detail view is not in this slice.

Health metrics follow-up: a native disclosure in the existing health cell displays observations already returned by the read (D14).

## Out of scope

Live carrier calls or probes, circuit breaking and failure isolation (FEAT-CAR-08), credential expiry (FEAT-CAR-05), per-capability health (FEAT-CAR-06), a timeout-only `failure_kind` (D8), UI (B), per-tenant thresholds.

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
- A2: `CarrierAccountSummary.health` widens from `[UNKNOWN]` to the five health statuses; additive for readers that already handle UNKNOWN.
- A2: new table `carrier_outage_incidents` (composite FK to the account, partial unique index on open incidents, resolved-after-opened check) and index `carrier_call_events(occurred_at)`. Additive migration.
- A2: the outage sweep writes `NOTIFICATION_EVENT` outbox rows for `EVT-COM-09-04` with key `com09:outbox:{merchant}:EVT-COM-09-04:notify:{incident_id}` and resolution key `com09:outbox:{merchant}:EVT-COM-09-04:resolve:{incident_id}:{incident_id}`. The FEAT-COM-09 worker already validates, routes and resolves this event; its `liveProducerInS01` flag describes the S01 scope and stays false.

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
| AC-CAR-07-11 | Owner opens health details by keyboard for a measured and an idle account | The measured row shows its rate, latency, freshness and last error. The idle row describes missing observations. The disclosure fits desktop and mobile viewport widths. | Unit decoder, browser interaction and responsive Axe evidence |

## Task breakdown

- [x] `T01` [P] Write the A1 unit tests (AC-03, AC-04) and Supertests (AC-01, AC-02, AC-05).
- [x] `T02` Implement migration, recorder, policy, service, controller, filter and contract to pass `T01`.
- [x] `T03` A2: failing tests for AC-06–08, then list join, outage producer and retention.
- [x] `T04` [P] B: failing component and journey tests for AC-09–10.
- [x] `T05` B: health column on SCR-CAR-01; unit tests run locally, browser spec runs in CI.
- [x] `T06` Add the read-only health detail disclosure and verify the scoped API projection and browser interaction (AC-11).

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
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-health/carrier-health.a2.supertest.spec.ts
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
- `docs/product-spec/contracts/openapi.yaml:2973` — listCarrierHealth.
- `apps/api/src/carrier-health/call-stats.ts:61` — A2 shared status lookup; used by the list at `apps/api/src/carrier-accounts/carrier-accounts.service.ts:70`.
- `apps/api/src/carrier-health/outage-incidents.ts:26` — D8 transition; sweep at `:47`, per-tenant lock at `:87`, one-open insert at `:118`, opening-first resolution at `:124`.
- `apps/api/src/carrier-health/call-retention.ts:16` — D10 bounded purge.
- `apps/api/src/carrier-health/carrier-health-maintenance.ts:19` — D9 timer.
- `apps/web/src/features/carriers/accounts/health.ts` — B read, labels (D12), status source (D11) and failure guidance (D13).
- `apps/web/src/features/carriers/accounts/AccountHealth.tsx` — B hook, health cell and read notice; mounted in `CarrierAccountsPanel.tsx`.
- `prisma/migrations/20261202183000_feat_car_07_outage_retention/migration.sql:20` — one open incident per account; model at `prisma/schema.prisma:819`.

## Verify & RED

Unit, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/carrier-health/carrier-health.unit.spec.ts`.

- RED (2026-12-02, policy with `rate > degradedErrorRate` and no freshness check; recorder without the time check): pass 0, fail 2. AC-03 `rate at degraded: actual 'HEALTHY', expected 'DEGRADED'`; AC-04 `Missing expected exception`.
- GREEN: pass 2, fail 0.

A2 unit (same command): RED (2026-12-02, `outageAction` resolving on any status other than DOWN): pass 2, fail 1. AC-07 `falls silent: actual 'RESOLVE', expected null`. GREEN: pass 3, fail 0.

A2 Supertest: `src/carrier-health/carrier-health.a2.supertest.spec.ts` (AC-06 list equals view, AC-07 incident lifecycle through the outbox, AC-08 bounded purge with unchanged health). Not run by the author. Expected RED on the A1 base: AC-06 list health `UNKNOWN` where the view says `DOWN`; AC-07 and AC-08 fail to import `outage-incidents` and `call-retention`.

B unit, from `apps/web`: `bun src/tests/carrier-health.test.ts` (AC-09 labels, status source and business time; AC-10 loading, failed, 401/403/503 and malformed reads). RED (2026-12-04, `cellOf` using only the list status): `actual 'HEALTHY', expected 'DOWN'`. GREEN: all assertions passed.

B browser: `e2e/carrier-health.interactions.spec.ts` (AC-09 five statuses with chip text and last success; AC-10 empty, loading, 503 with retry, 403, 401). Stubbed transport; runs in CI (no Playwright in the writer environment).

AC-11 local verification (2026-12-07):

- RED on `c6faca6cc`: the paged response projection dropped the seven health metrics fields. GREEN: `bun src/tests/carrier-health.test.ts` passed, including zero errors, nullable observations and rejection of malformed stats.
- `carrier-health.interactions.spec.ts` passed 3/3 with one Chromium worker, including the keyboard disclosure and scoped Axe check.
- The built Next.js route passed 2/2 at 1440×900 and 390×844. The local browser harness used synthetic contract-validated health responses; both rendered captures were inspected. Axe reported zero violations and no horizontal overflow at either width.
- Focused Biome and oxlint, strict Work Item and docs checks, and `ui-audit.mjs` passed.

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

- The tracking poller records outcomes through `CarrierCallRecorder`. An account without recorded calls reads UNKNOWN. Coverage across other producers remains with their respective Work Items.
- Browser fixtures use synthetic transport responses. Live-API end-to-end evidence is separate from browser rendering and API integration evidence.
- The aggregate still reads up to seven days of events per account; retention now bounds the table, but a very high-volume account may need a rollup. Owner: FEAT-CAR-08 or a later performance item. Risk: low until live producers exist.
- The sweep runs in every API instance; the advisory lock and the unique index make it idempotent, but each instance spends one candidate query per minute. Moving it to a single scheduler is left to the platform. Risk: low.
- Outage notices reach `OPS_CSKH` and custom roles with `carrier.health.view` per FEAT-COM-09 D4.
- Supertests (A1 and A2) were written but not executed by the author; the isolated gate result is pending.
