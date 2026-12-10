# FEAT-EXC-05 — Staff see how many delivery exceptions they rescued, how fast, and which returns they prevented

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-EXC-05` |
| Feature ID | `FEAT-EXC-05` |
| Status | `IN_PROGRESS` |
| Delivery order | 74, S05, Tracking, recipient and exceptions |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` branch/warehouse grants), the order read scope rule (`FEAT-SRC-01`), the in-snapshot actor reader of `FEAT-TRK-04` and the foundation `exception_cases` table. Independent of the in-flight `FEAT-EXC-01`…`03` branches: no shared file, no schema change. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03); `GEMINI` (Slice B, 2026-12-05; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. Counts leaking another shop's or another warehouse's cases expose their volumes; a wrong rate misleads staffing decisions. Read-only: no write, no carrier call, no money. |
| Allowed paths | B: `apps/web/src/app/reports/exception-outcomes/page.tsx`, `apps/web/src/features/exception-outcomes/exception-outcomes-api.ts`, `apps/web/src/features/exception-outcomes/ExceptionOutcomesPanel.tsx`, `apps/web/src/components/shell/navigation.ts`, `apps/web/src/tests/exception-outcomes.test.ts`, `apps/web/e2e/exception-outcomes.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1: `apps/api/src/exception-outcomes/**`, one import line in `apps/api/src/app.module.ts`, the `FINANCE` template's permission list in `apps/api/src/rbac/rbac.constants.ts` (D8), the body guard registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/950-exception-outcomes.txt`, the data-only migration `prisma/migrations/20261206460000_feat_exc_05_finance_exception_view/` (D8), `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Self-review P0/P1 at exact pushed SHA (Operator standing waiver, 2026-12-05) |
| Branch | `feat/feat-exc-05-b-outcomes-ui` |
| Implementation checkout | B: `.worktrees/20261205-exc05b-delivery` from `origin/main` `6357f17f3`. |
| Pull Request | A1: merged on main. B: pending, proposed title `[FEAT-EXC-05] Slice B: exception rescue outcome metrics report screen (REP-EXC-01)`. |

## Business outcome

Operations and CS leads, and finance as readers, see for a period how many delivery exceptions were rescued, returned or left unresolved, the rescue rate, the average time a case took to reach its outcome, and how many returns a rescue prevented, limited to the branches and warehouses they may see. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [KPIs](../docs/01-product/BUSINESS-MODEL-KPIS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-EXC-05: rescue success, time and prevented return. |
| [KPIs](../docs/01-product/BUSINESS-MODEL-KPIS.md) | Exception KPIs: time to acknowledge, rescue success, prevented returns. |
| [Reports](../docs/02-business/NOTIFICATIONS-REPORTS.md) | REP-EXC-01 Exception rescue: type, age, owner, action, outcome, prevented return. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Track/view exceptions (Finance: view). |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/reports`: role-scoped summaries. |

## Preconditions and dependencies

`exception_cases` exists on main from the foundation schema with `exception_type`, `status`, `created_at`, `updated_at`, `branch_id` and `warehouse_id`. Case producers are FEAT-EXC-01…04, outside this slice; until they land the metrics read zero. This slice adds no table and no migration.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — Cohort and time.** Cases are counted by creation time in `[from, to)`. Bounds are compared at the column's microsecond precision (D5). Time to outcome is `updated_at − created_at` in whole seconds (never negative), averaged over resolved cases. The foundation table has no `resolved_at`; a later edit of a resolved case would move `updated_at`, which is recorded as a limitation. Time to acknowledge needs FEAT-EXC-03's acknowledgement and is left to a later slice.
2. **D2 — Outcome buckets.** open = OPEN, ASSIGNED, CONTACTING, WAITING_CUSTOMER, REATTEMPT_REQUESTED, WAITING_REATTEMPT; rescued = RESCUED; returned = RETURNING, RETURNED; unresolved = UNRESOLVED. resolved = rescued + returned + unresolved. An unknown status or type fails closed (500), never dropped.
3. **D3 — Rate.** `rescue_rate_bps` = rescued × 10000 ÷ resolved, rounded down, integer basis points, computed as an exact integer (BigInt) quotient, as is the average time; null with no resolved case. Totals and each of the four exception types (fixed order, zero rows kept).
4. **D4 — Prevented return.** A rescued `DELIVERY_FAIL` case: only a failed delivery starts the carrier's return. Count only; the avoided return fee (BR-50 in the prototype ledger) needs rate data and is a later slice.
5. **D5 — Window.** `from`/`to` are optional strict RFC 3339 date-times with an offset (real Gregorian calendar date for any year 0000–9999, second < 60, any number of fractional digits). Order and width are checked on the requested instants exactly, with every fractional digit (round 2 finding 1). Only the SQL predicates use whole epoch microseconds, the precision of `timestamptz`: digits past the sixth round the bound up, which for `>= from` and `< to` on a microsecond column is exactly the requested real-number bound. So a positive window shorter than a microsecond is accepted (it can count no case) and 92 days plus 0.9 µs is refused. A window whose requested UTC instants fall outside years 0000–9999 (unstatable in the UTC answer) is 400 `OUT_OF_RANGE`; the range is checked on the requested instants before any rounding (round 3 finding 3), so a `to` inside 9999-12-31 whose digits past the sixth round up to 10000-01-01 is accepted. The SQL upper predicate is `created_at <= last`, `last` being the rounded-up `to` minus 1 µs (always a 0000–9999 instant; for a microsecond column the same set as `< to`), and `window` in the answer restates the requested instants in UTC with every fractional digit, so neither can leave the supported range. Defaults: `to` = database clock of the snapshot at microsecond precision (`meta.evaluated_at`), `from` = `to` − 30 days. At most 92 days; `from` must be before `to`. Unknown or repeated parameters are refused, not ignored; values are never echoed.
6. **D6 — Permission, session and scope.** `shipment:track_exceptions` (no new permission). The FEAT-TRK-04 reader re-reads session (ACTIVE, not revoked, expiry and `INACTIVITY_DAYS`), user, role and permissions with ordinary reads in one RepeatableRead snapshot (no `FOR UPDATE`); this happens before the query string is parsed, so 403 precedes 400. One grouped `$queryRaw` (tagged, `merchant_id` bound) returns counts per branch, warehouse, type and status, at most 5000 groups (more is a 400 asking for a narrower window). The caller's scope is applied inside that same query, before grouping and the group limit (round 3 finding 1): a SQL twin of the rule below (a stored reference resolves to this shop's row by exact id, else by exact code; grants compare row ids), so cases the caller may not read never count toward the 5000 and cannot change the answer between 200 and `WINDOW_TOO_BROAD`. Then, as before, each distinct stored branch or warehouse reference is resolved once with `orderOrigin` and every group is decided by the merged `orderInScope`, unchanged: tenant-wide readers see all; others need every named dimension granted; a case naming neither counts for tenant-wide readers only. As in order search, a stored reference that matches no shop row is never in a specific grant, but a `'*'` grant for that dimension covers it (round 1 finding 3: the rule is kept identical to `orderInScope` rather than forked).
7. **D7 — Errors and caching.** The merged `/orders` catch-all filter (`OrderErrorFilter`). Responses are written with `res.end` and `Cache-Control: private, no-store` (no ETag, no 304). A GET with a body gets 400 from a route-scoped guard registered before the global JSON parser. BigInt counts outside 0…MAX_SAFE_INTEGER, and any sum of counts (`resolved`, `cases`, seconds, prevented returns) leaving the safe range, fail closed with a logged non-retryable 500.
8. **D8 — Finance reads.** The RBAC matrix gives Finance V on Track/view exceptions, but the seeded `FINANCE` template lacked `shipment:track_exceptions`, so a Finance reader got 403. The template now holds it; on main and in the open FEAT-EXC branches the permission guards reads only (tracking timeline, exception list, these metrics), while exception actions use `shipment:cancel_redeliver`. The startup seed reconciles the system role. The data-only migration `20261206460000_feat_exc_05_finance_exception_view` grants `shipment:track_exceptions` only to the `FINANCE` system template role (`is_system`, platform-wide, code `FINANCE`) and writes one platform-level `ROLE_PERMISSIONS_BACKFILLED` audit row (merchant NULL) when it grants; a re-run grants and audits nothing. Shop roles are never widened (round 3 finding 2, reversing the round 2 backfill): every shop role is a custom role, the repo keeps no link from a shop role to the template it was copied from, and holding the earlier template's permissions is no proof of origin, since an owner may build that set and leave the view out on purpose. A shop role copied from the earlier template keeps its own permissions; its owner adds the view in role management if wanted.

## Author boundary and scope

In scope: `GET /api/v1/reports/exception-outcomes`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Out of scope: time to acknowledge, avoided return fee, per-owner or per-carrier breakdown, drill-down to cases (FEAT-REP-01), any write, the report screen.

## Business rules and edge cases

- The tenant comes only from the session; another shop's cases never count.
- A stored warehouse or branch reference that matches no shop row is out of scope for non-tenant-wide readers unless their grant for that dimension is `'*'` (the order read rule, D6).
- An empty window or scope gives zero counts with null rate and time.

## API, event and data impact

New operation `getExceptionOutcomes` with schemas `ExceptionOutcomeCounts`, `ExceptionOutcomeMetrics`, `ExceptionOutcomesResponse`; generated types exported from `@shipde/contracts`. No table, migration, event or change to another operation.

## WHERE (key files)

- `apps/api/src/exception-outcomes/exception-outcomes.controller.ts:28` — route, guards, permission and no-ETag response.
- `apps/api/src/exception-outcomes/exception-outcomes.service.ts:45` — snapshot, grouped read and scope filter.
- `apps/api/src/exception-outcomes/exception-outcomes-metrics.ts:91` — buckets, rate, time and prevented returns.
- `apps/api/src/exception-outcomes/exception-outcomes-window.ts:53` — microsecond RFC 3339 parsing, closed query and window rules.
- `apps/api/src/exception-outcomes/exception-outcomes-body-guard.ts:21` — GET-with-body guard.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-EXC-05-01 | A1. The owner reads metrics over rescued, returned, unresolved and open cases. | 200; totals and four per-type rows with counts, rescue_rate_bps, avg_seconds_to_outcome and prevented_returns; no-store, no ETag, meta with correlation and evaluated_at. | unit + integration, HTTP + PostgreSQL |
| AC-EXC-05-02 | A1. No window given; an explicit wider window. | Default window is the 30 days ending at evaluated_at; a 41-day window also counts the older case. | unit + integration |
| AC-EXC-05-03 | A1. Feb 30, a word, an unknown key, a repeated key, a 151-day and a reversed window. | 400 VALIDATION_ERROR each, values not echoed. | unit + integration |
| AC-EXC-05-04 | A1. A warehouse-scoped user, a Finance reader, another shop's owner. | The scoped user (and a Finance-template reader with the same grant) counts only cases of the granted warehouse (stored by id or code); cases of another warehouse, an unknown reference or no origin are left out; another shop's owner sees only their own. | unit + integration |
| AC-EXC-05-05 | A1. No session, a role without the permission (with a bad parameter), a body, a revoked session, out-of-range data. | 401 UNAUTHENTICATED, 403 FORBIDDEN, 400 VALIDATION_ERROR, 401 SESSION_INVALID with next_action LOGIN, 500 fail-closed; errors with meta.correlation_id and no-store. | unit + integration |
| AC-EXC-05-06 | B. Strict closed-schema decoder and arithmetic invariants for totals and four per-type rows, path builder and Vietnamese formatters. | Valid populated and empty cohorts decode; arithmetic/order/timestamp violations return null; presets build valid RFC 3339 ranges. | unit |
| AC-EXC-05-07 | B. Real Chromium report screen loads KPIs and per-type table, passes axe a11y, switches period preset to 7d empty cohort, and handles inconsistent payload retry, 403 and 401. | KPIs and per-type rows render accurately; 0 axe violations; empty cohort displays status banner and link; 403 hides data without leaking server text; 401 ends session cleanly. | interaction, Chromium |

## UI states

Slice B ships `/reports/exception-outcomes` (REP-EXC-01) inside `SessionScreen`: period preset selector (default 30d, 7d, 30d, 90d), loading, ready KPI cards + per-type breakdown table, empty cohort notice, 400 validation hint, 403 `ForbiddenPanel`, 401 `signed-out`, and retryable error recovery.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Outcome metrics read (merged) | Read-only metrics, contract, AC-01…05. About 400 production lines. |
| A2 — Acknowledge time and avoided fee | Time to acknowledge once FEAT-EXC-03 records it; avoided return fee from approved rates. |
| B — Report screen (this branch) | `/reports/exception-outcomes` (REP-EXC-01) summary with period picker, strict decoder, unit tests and Chromium interaction specs. AC-06…07. |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] Nothing is written; no client value is logged or echoed.
- [x] No money field; counts are integers checked against the safe range.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/exception-outcomes/exception-outcomes.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-EXC-05-04 | `apps/api/src/exception-outcomes/exception-outcomes.unit.spec.ts` | RED with the scope filter bypassed (`tenantWide \|\| true`): the warehouse user counted 38 rescued instead of 7. GREEN: pass. |
| AC-EXC-05-05 | `apps/api/src/exception-outcomes/exception-outcomes.unit.spec.ts` | RED with the query parsed before the actor read: a role without the permission got 400 instead of 403. GREEN: pass. |
| AC-EXC-05-03 | `apps/api/src/exception-outcomes/exception-outcomes.unit.spec.ts` | Round 1 fixes. RED without the round-up of digits past the sixth (`.0000001Z` read as midnight); RED with fractions capped at 9 digits (10-digit midnight refused); RED with years below 100 shifted by 1900. GREEN: pass. |
| AC-EXC-05-05 | `apps/api/src/exception-outcomes/exception-outcomes.unit.spec.ts` | Round 1 fix. RED with an unchecked `cases` sum: MAX_SAFE_INTEGER rescued plus 2 open returned 200. GREEN: 500. |
| AC-EXC-05-06 | `apps/web/src/tests/exception-outcomes.test.ts` | B GREEN (2026-12-05): `bun src/tests/exception-outcomes.test.ts` passed all decoder, invariant, path builder and formatter checks. |
| AC-EXC-05-07 | `apps/web/e2e/exception-outcomes.interactions.spec.ts` | B GREEN (2026-12-05): 4/4 serial Chromium tests passed (KPIs + table + period preset + 0 axe violations, inconsistent payload retry, 403 forbidden, 401 signed-out). |
| AC-EXC-05-01 | `apps/api/src/exception-outcomes/exception-outcomes.unit.spec.ts` | Round 1 fix. RED with floating-point division: 1,999,799,999,999 rescued of 1,999,999,999,999 resolved gave 9999 bps. GREEN: 9998. |
| AC-EXC-05-04 | `apps/api/src/exception-outcomes/exception-outcomes.unit.spec.ts` | Round 1 fix. RED without `shipment:track_exceptions` in the `FINANCE` template. GREEN: pass. |
| AC-EXC-05-03 | `apps/api/src/exception-outcomes/exception-outcomes.unit.spec.ts` | Round 2 fix. RED at `9e51c882`: `.0000001Z`…`.0000009Z` returned 400 `NOT_BEFORE_TO` (both bounds rounded to one microsecond). GREEN: accepted; 92 days + 0.9 µs refused; reversed and equal sub-microsecond bounds refused. |
| AC-EXC-05-04 | `apps/api/src/exception-outcomes/exception-outcomes-backfill.supertest.spec.ts` | Round 2 fix, static row (no database). RED before the migration existed (ENOENT) and with `audit:view` dropped from its template list (lists differ). GREEN: pass. |
| AC-EXC-05-04 | `apps/api/src/exception-outcomes/exception-outcomes-backfill.supertest.spec.ts` | Round 2 fix, PostgreSQL row: a shop role built from the earlier Finance template gains the view and one audit row, a role missing one code does not, a re-run adds nothing; all inside a transaction that is rolled back. Written and type-checked, not run locally (no database by rule). |
| AC-EXC-05-04 | `apps/api/src/exception-outcomes/exception-outcomes.unit.spec.ts` | Round 3 fix 1. RED at `32b1ff5b` (`bun test`, src-mapped `@shipde/config`): the grouped read carried no scope predicate before `LIMIT` and the upper bound was `<`. GREEN: the WH_A grant is bound inside the grouped read before the limit; no grant reads only reference-less dimensions; the Owner read is unscoped. |
| AC-EXC-05-04 | `apps/api/src/exception-outcomes/exception-outcomes.supertest.spec.ts` | Round 3 fix 1, PostgreSQL row: a shop with 5004 groups all at warehouse references the reader is not granted; the reader gets 200 with zero cases, the Owner still gets 400 `WINDOW_TOO_BROAD`. Written, not run locally (no local Node by rule); CI runs it. |
| AC-EXC-05-04 | `apps/api/src/exception-outcomes/exception-outcomes-backfill.supertest.spec.ts` | Round 3 fix 2, static row: RED at `32b1ff5b` (migration selected `is_system = false` shop roles). GREEN: names only `is_system = true` and code `FINANCE`. PostgreSQL row: the FINANCE system role, reset to the earlier template, gains the view and one platform audit row; a shop role copying the earlier template and a custom role that left the view out are untouched; a re-run adds nothing; rolled back. Not run locally; CI runs it. |
| AC-EXC-05-03 | `apps/api/src/exception-outcomes/exception-outcomes.unit.spec.ts` | Round 3 fix 3. RED at `32b1ff5b`: `from=9999-12-31T23:59:59Z&to=9999-12-31T23:59:59.9999999Z` returned 400 `OUT_OF_RANGE`. GREEN: accepted, `last` = 9999-12-31T23:59:59.999999Z, window restated exactly; instants themselves outside 0000–9999 still 400. |
| AC-EXC-05-01…05 | `apps/api/src/exception-outcomes/exception-outcomes.unit.spec.ts` | GREEN under `bun test` (no local Node): 13 of 13 pass. |
| AC-EXC-05-01…05 | `apps/api/src/exception-outcomes/exception-outcomes.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Round 1 fix: each fixture carrier account gets a unique label (the second fixture violated `(merchant_id, label)` uniqueness in `before`); a Finance-template reader was added. Listed in `apps/api/test-manifest/950-exception-outcomes.txt` for the isolated gate. |

### Mobile and accessibility follow-up

The outcomes table scrolls horizontally in a keyboard-focusable region. The active reporting period uses an accessible pressed state, and a period refresh exposes its busy state while preserving the previous report.

Evidence for AC-EXC-05-06 and AC-EXC-05-07: the focused Bun assertions and six serial Playwright cases passed. The UI audit passed. Two production Chromium checks passed against synthetic reports, with zero Axe findings and no page overflow at 1440 px and 390 px. The 390 px keyboard check confirmed that the focused region scrolls horizontally. Both production screenshots were visually inspected.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-EXC-05 --file docs/product-spec/work-items/FEAT-EXC-05.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/exception-outcomes/exception-outcomes.unit.spec.ts src/exception-outcomes/exception-outcomes.supertest.spec.ts src/exception-outcomes/exception-outcomes-backfill.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

### Review rounds

| Round | Head | Verdict | Findings and fixes |
|---|---|---|---|
| 1 | `ef15cc67` | CHANGES_REQUIRED | (1) sub-millisecond `from` truncated → microsecond bounds, rounded up (D5). (2) >9 fractional digits and years 0000–0099 refused → unbounded fraction, own Gregorian day count. (3) `'*'` grant counted unknown references against this document → document aligned with `orderInScope` (D6), unit row pins it. (4) Finance template lacked the permission → added (D8). (5) unchecked `resolved`/`cases` sums → `addSafe`. (6) float rate rounded up → BigInt quotient. (7) supertest carrier-account label collision → unique labels. |
| 2 | `9e51c882` | CHANGES_REQUIRED | (1) bounds rounded before the order and width checks → exact checks on the requested instants, rounding only for the SQL predicates (D5). (2) shop Finance roles from the earlier template still got 403 → one-time data migration grants the view to roles holding the whole earlier template, audited (D8). |
| 3 | `32b1ff5b` | CHANGES_REQUIRED | (1) P0: the 5000-group limit ran before scope, so hidden cases switched 200 to `WINDOW_TOO_BROAD` → scope applied inside the grouped query before the limit (D6), `orderInScope` still re-decides each group. (2) P0: the Finance backfill widened any shop role holding the earlier template → migration grants only the `FINANCE` system role; shop roles never widened (D8). (3) P1: year range checked after rounding, a valid `to` in 9999 got 400 → range checked on requested instants, SQL upper bound `<= last`, window restated exactly (D5). |
| 4 | `8f3105af` | CHANGES_REQUIRED (Codex mq2) | P1: the instant parser accepted only uppercase `T`/`Z`; RFC 3339 §5.6 allows lowercase. Fix: the pattern is case-insensitive and the `Z` offset test folds case. Unit row added; bun RED 0/1 → GREEN 1/1, unit spec 14/14. |
| 5 | pending | pending | — |

## Residual limitations

Metrics stay zero in production until FEAT-EXC-01…04 create and resolve cases. Time to outcome uses `updated_at` (D1). Time to acknowledge and the avoided return fee are not measured (A2). The HTTP + PostgreSQL suites (including the backfill row) were not executed locally. Shop roles copied from the earlier Finance template keep 403 on these reads until their owner adds the view (D8).

### Follow-up — Visual alignment of the exception outcomes report
- Use shared period, KPI, report and state patterns without changing scope, presets or report requests.
- Keep the responsive breakdown keyboard accessible and support references collapsed; verify at 390 px and desktop.
