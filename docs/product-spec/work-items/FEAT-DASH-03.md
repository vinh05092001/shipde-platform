# FEAT-DASH-03 — Audit dashboard: data quality, statuses, findings and four money levels

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-DASH-03` |
| Feature ID | `FEAT-DASH-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 125, S11, Reporting, billing and administration |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Reads the merged `shipments`, `discrepancies`, `finding_cases`, `claims`, `carrier_statements`, `statement_rows` and `carrier_statement_import_lines` tables; reuses the FEAT-COD-01 non-locking actor re-read and shipment scope (`apps/api/src/cod-ledger/cod-scope.ts`), FEAT-DASH-04 Vietnam calendar-day window parser (`apps/api/src/cod-dashboard/cod-dashboard-input.ts`), FEAT-AUD-07 finding view (`apps/api/src/audit-findings/findings-view.ts`), FEAT-REP-01 raw query-parameter check (`apps/api/src/cod-drill-down/cod-drill-down.controller.ts`), sessions and RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02`). |
| Assigned author | `CLAUDE` (Plan, A1 and B1), `GEMINI` (A2), `CODEX` (B2a and B2b under the Operator's standing authorization, 2026-12-05) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A leaked figure exposes another shop's or another warehouse's money at stake; a summed or rounded money level misstates what is suspected against what was actually received. Read-only: no write, no carrier call. |
| Allowed paths | A2 paths: `apps/api/src/audit-dashboard/**`, `apps/api/test-manifest/1361-audit-dashboard-a2.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its exact register row and its TRACEABILITY row (no migration, no protected paths or hook edits). B1 added `apps/web/src/app/reconciliation/audit-dashboard/page.tsx`, `apps/web/src/features/audit-dashboard/*`, one shell navigation target, and `apps/web/e2e/audit-dashboard.interactions.spec.ts`. A1 paths: `apps/api/src/audit-dashboard/**`, one import and one module line in `apps/api/src/app.module.ts`, one appended permission (`reconciliation:view_audit`) in `apps/api/src/rbac/rbac.constants.ts` (D2), one import, one call and the comment in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1360-audit-dashboard.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-dash-03-b2b-findings-drill-down` |
| Implementation checkout | A2: `.worktrees/20261205-dash03a2-delivery` from main `3b8be6dff`. A1: `.worktrees/dash03` from main `aaf28a98`. |
| Pull Request | A2: #1070. B2a: #1073. B2b: pending. |

## Business outcome

A shop's finance team opens one summary and sees how clean its carrier statement data is, where its shipments stand, which discrepancy findings are still open, and how much money sits at each of the four evidence levels: suspected, verified, accepted by the carrier and received in the bank. The levels are shown side by side and never added up, so a suspicion is never mistaken for cash. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-AUD-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-DASH-03: data quality, statuses, findings and four money levels. FEAT-CAS-02: suspected, verified, accepted and received kept separate. |
| [Screen specification SCR-AUD-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | Summary: data quality, processing statuses, findings by type, four money levels separately. |
| [Test strategy](../docs/08-testing/TEST-STRATEGY.md) | The four evidence money levels are not automatically summed. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Run/review audit: Owner A, Ops manager V, Finance A. Scope includes branch and warehouse. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | Session-derived tenant, canonical errors. |

## Preconditions and dependencies

The read tables and the FEAT-COD-01 scope helpers are on main. Discrepancy detection (FEAT-AUD-02), cases and claims (FEAT-CAS-01, FEAT-CLM-*) and bank allocation (FEAT-BNK-01) are other Work Items; A1 summarizes whatever they have stored and writes nothing.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is one read-only aggregate.** `GET /api/v1/audit-dashboard` returns the whole summary in one response. No write, event, job or migration; one new view-only permission (D2). Drill-down lists and period filters are later slices.
2. **D2 — Permission (revised in Codex round 1).** The route admits `reconciliation:run_review_audit` (Owner, Accountant, Finance: the matrix's A) **or** the new view-only `reconciliation:view_audit` (the matrix's V for the Ops manager). The first version admitted only `run_review_audit` and stated that Ops managers are excluded; that contradicted the RBAC matrix ("Run/review audit": Owner A, Ops manager V, Finance A). Resolution by the documented precedence: `AGENT-OPERATING-RULES.md` "Source of truth" (and `AGENTS.md`) rank business rules under `docs/product-spec/docs/` (item 4, here `02-business/RBAC-APPROVAL-MATRIX.md`) above the Work Item (item 5), so the matrix wins and this decision is aligned to it. No seeded system role is the matrix's Ops manager (`OPS_CSKH` also serves CS and the order operator, who are `–`, so it is not granted the view); an Ops manager is a custom role that the Owner gives `reconciliation:view_audit`, which reads results without the right to run an audit. The Owner holds it automatically (every permission). Because `PermissionsGuard` requires every listed grant, the route uses a module guard with any-of semantics and the same canonical 403; the service re-checks the same rule in its snapshot. Platform sessions and sessions without a shop are denied with 403.
3. **D3 — One snapshot without locks.** The session (status, absolute expiry and the inactivity limit through `isSessionExpired`), user, role and permissions are re-read with ordinary reads (`readActor` from `cod-scope.ts`) in the same RepeatableRead transaction as every count and sum. No FOR UPDATE locks on a read-only endpoint. An invalid session gives 401 SESSION_INVALID with `next_action: LOGIN`.
4. **D4 — Scope.** Shipment statuses use the FEAT-RBAC-02 order read rule on the shipment's own branch and warehouse (`shipmentScope` from `cod-scope.ts`, identical to `orders/order-scope.ts`). Discrepancies and claims are counted exactly when their shipment is visible: every discrepancy and claim query requires the linked shipment to belong to the session shop **and** match the reader's scope, for tenant-wide readers too (the shipment foreign key is by id only, so a row's own `merchant_id` is not enough; Codex round 1 P0). Statement rows and import lines belong to a carrier account, not to a branch or warehouse, so `data_quality` is returned only to tenant-wide readers (the system Owner or `search:tenant_wide`) and is `null` for a scoped reader, who would otherwise see shop-wide volume.
5. **D5 — Findings.** Every discrepancy type D1–D7 is listed in a fixed order with `open_count` (OPEN, CONFIRMED, DISPUTED, CARRIED_FORWARD) and `closed_count` (WAIVED, RESOLVED), zero included.
6. **D6 — Four money levels.** `suspected`: OPEN discrepancies; `verified`: CONFIRMED, DISPUTED or CARRIED_FORWARD discrepancies; `carrier_accepted`: `accepted_amount` of ACCEPTED or CLOSED claims; `bank_received`: `recovered_amount` of claims (recorded only when money actually arrives). Each level gives its row count and summed amount; only positive amounts count as money (a zero or negative discrepancy is still a finding in D5). The levels are never summed into one figure.
7. **D7 — Money format.** Integer VND. A sum outside the safe-integer range fails the request with a non-retryable 500 INTERNAL_ERROR instead of being rounded, reusing `vnd` from the COD ledger.
8. **D8 — Errors and caching.** Catch-all canonical filter (same rules as FEAT-COD-01 D8): canonical errors pass only with string `code`/`message` and boolean `retryable`, `fields` rebuilt from strings, other 4xx mapped by status, any 5xx to 503 SERVICE_UNAVAILABLE, non-HTTP errors to 500 INTERNAL_ERROR with one structured log line (class name only; a non-UUID correlation id is withheld). Every response is `Cache-Control: private, no-store` written with `res.end` (no ETag, never 304). A body sent on the GET is drained unread by a route-scoped reader in `applyBodyParsers`.
9. **D9 — No query parameters (A1, narrowed by D10 in A2).** In A1 any query key was rejected as 400 VALIDATION_ERROR on field `query` without echoing names or values. In A2, `GET /api/v1/audit-dashboard` admits the closed optional filter set (`from`, `to`, `carrier_code`) while still rejecting every unknown key as `query` without echo; `GET /api/v1/audit-dashboard/findings/{id}` keeps D9 strictly (no query parameters).

### Slice A2 decisions (Gemini, 2026-12-05, Operator's standing authorization)

10. **D10 — Explicit period and carrier filters on `GET /api/v1/audit-dashboard` (A1 callers preserved).** `GET /api/v1/audit-dashboard` accepts optional closed-key parameters `from`, `to` (inclusive Vietnam UTC+7 calendar dates parsed via `cod-dashboard-input.ts`: strict `YYYY-MM-DD`, years `0000–9999` safe, 92-day max window, clamped to Prisma `DateTime` bounds) and `carrier_code` (canonical `CarrierCode` or boundary aliases `VTP`, `JT_EXPRESS` with explicit membership check). Omitting all filters preserves the exact unfiltered A1 summary and response shape (`AuditDashboardResponse` is unchanged, preserving B1 `apps/web/src/features/audit-dashboard/summary-api.ts` closed decoding). When filters are supplied: shipments, discrepancies and claims filter by `created_at` in `[start, end)` and shipment `carrier_code`; statement rows (`data_quality`, tenant-wide readers only) filter by statement `[period_start, period_end]` overlap with `[from, to]` and carrier account `carrier_code`; import lines filter by `import.created_at` in `[start, end)` and carrier account `carrier_code` (so `ERROR` lines without `reported_on` remain counted). Discrepancy queries restrict to audit types D1–D7, excluding return-goods discrepancies (`R1_RETURN_GOODS`).
11. **D11 — Paginated drill-down list `GET /api/v1/audit-dashboard/findings`.** Accepts optional closed-key parameters `from`, `to`, `carrier_code`, `type` (`D1_WEIGHT`..`D7_MISSING` only; `R1_RETURN_GOODS` is rejected with 400), `status` (`OPEN`..`RESOLVED`), `page` (1..100000, default 1) and `page_size` (1..200, default 50). Runs in one `RepeatableRead` snapshot with `readActor` + `shipmentScope` (merchant + branch + warehouse) and deterministic ordering `[{ created_at: 'desc' }, { id: 'asc' }]`, admitting `reconciliation:run_review_audit` or `reconciliation:view_audit` (Ops manager V). Multiple findings on one waybill remain distinct items (never collapsed).
12. **D12 — Single-finding detail and data lineage `GET /api/v1/audit-dashboard/findings/{id}`.** Reuses `FEAT-AUD-07` `findingView` (`apps/api/src/audit-findings/findings-view.ts`) for rule metadata and expected-vs-observed figures (`WEIGHT_G`, `FEE_VND`, `COD_VND`, `STATEMENT_ROW`), paired with `shipment` (`current_status`, `branch_id`, `warehouse_id`), tenant- and waybill-verified `lineage.statement_row` (`statement_row_id`, `statement_id`, `line_number`, `fee_type`, `match_status`, `statement_period_start`/`statement_period_end` via `isoDay`, `statement_checksum`, `statement_status`, `statement_created_at`; `raw_data` and `file_storage_key` never read), `case` (`FindingCase` status, `opened_by`, `opened_at` and its four separate integer VND money levels), linked `claims` (pinned to `merchant_id` and `shipment_id`), and `sibling_findings` (other D1–D7 findings on the same waybill, capped at 200 with count and truncation flag). Foreign-tenant, missing, out-of-scope, non-audit (`R1_RETURN_GOODS`) and malformed ids return the exact same `404 RESOURCE_NOT_FOUND`.
13. **D13 — Money integrity and fail-closed errors.** Finding, case and claim amounts remain integer VND and the four money levels are never summed or derived from each other. Any unsafe or negative integer VND raises `RangeError`, mapped by `AuditDashboardFilter` to non-retryable `500 INTERNAL_ERROR` (never rounded, never remapped to retryable `503`). Snapshot serialization aborts (`P2034`) map to retryable `503 SERVICE_UNAVAILABLE`.
14. **D14 — Path and GET body transport guard.** `audit-dashboard-body-drain.ts` rewrites undecodable `:id` segments (`%FF`) on `/api/v1/audit-dashboard/findings/:id` to `'invalid'` before Express decodes route params (so session/RBAC guards run first and the service returns canonical 404) and drains any GET body unread across all three `/api/v1/audit-dashboard*` routes. `GET /api/v1/audit-dashboard/findings/{id}` checks `sendsQueryParameter` and rejects any query key as 400 `VALIDATION_ERROR` on `query` without echo.
15. **D15 — Schema gaps documented without invention.** Current Prisma schema omits several `SCR-AUD-01` detail columns; A2 does not fabricate them or widen scope with unapproved migrations: (a) `FindingCase` (`prisma/schema.prisma:2413-2435`) stores `opened_by`, not an `owner_id`/`assignee_id` column (A2 returns `opened_by`, not a synthetic owner); (b) `Discrepancy` (`prisma/schema.prisma:2380-2409`) has no `audit_run_id` or `rate_version_id` FK and `AuditRun` (`prisma/schema.prisma:2900-2926`) requires `reconciliation:view_contract_rates`, so A2 does not fabricate a calculation-run link; (c) `Discrepancy` and `StatementRow` (`prisma/schema.prisma:2358-2378`) have no FK to `SettlementBatch` (`prisma/schema.prisma:2605`) or `CarrierStatementImportLine` (`prisma/schema.prisma:925`), so batch lineage is limited to `CarrierStatement`; (d) `Discrepancy`, `Shipment` (`prisma/schema.prisma:1865`) and `StatementRow` store aggregate fee/COD/weight columns rather than per-component breakdowns (freight/insurance/return/VAT/surcharge), so A2 exposes the stored `FEAT-AUD-07` expected-vs-observed figure only; (e) no `processing_results` table links to `Discrepancy` (`WaybillMatchResult` links only to `CarrierStatementImportLine`), so A2 exposes `shipment.current_status` and `statement_row.match_status`, and the six missing-statement states remain owned by `FEAT-MIS-01` (`GET /api/v1/missing-statements`).

## Author boundary and scope

In scope (A1): `GET /api/v1/audit-dashboard`, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.
In scope (A2): explicit optional `from`/`to`/`carrier_code` filters on `GET /api/v1/audit-dashboard` (preserving A1 unfiltered callers and response shape), `GET /api/v1/audit-dashboard/findings`, `GET /api/v1/audit-dashboard/findings/{id}`, OpenAPI and generated contract types, unit and HTTP + PostgreSQL regressions.

Out of scope: schema migrations for missing case-owner/run/batch/component-breakdown columns (documented in D15), six missing states (owned by `FEAT-MIS-01`), SCR-AUD-01 drill-down UI (Slice B2), any write.

## Business rules and edge cases

- The tenant comes only from the session; another shop's findings, claims and statement rows never change this shop's figures.
- A status or finding type with no rows is reported as zero, not omitted.
- Import line counts include every stored revision (a re-imported file counts again); this is a data-quality volume, not a reconciliation total.

## API, event and data impact

A1: operation `getAuditDashboard` and schemas `AuditDashboard`, `AuditDashboardResponse`, `AuditDiscrepancyType`, `AuditMoneyLevel`, `AuditMoneyAmount`. A2: optional query parameters (`from`, `to`, `carrier_code`) on `getAuditDashboard` (response schema `AuditDashboardResponse` unchanged); new operations `listAuditDashboardFindings` (`GET /audit-dashboard/findings`) and `getAuditDashboardFinding` (`GET /audit-dashboard/findings/{id}`); new schemas `AuditDashboardStatementLineage`, `AuditDashboardFindingShipment`, `AuditDashboardFindingCaseMoney`, `AuditDashboardFindingCase`, `AuditDashboardFindingClaim`, `AuditDashboardFindingItem`, `AuditDashboardFindingsFilters`, `AuditDashboardFindingsList`, `AuditDashboardFindingsResponse`, `AuditDashboardFindingDetail`, `AuditDashboardFindingDetailResponse` exported from `@shipde/contracts`. No migration, outbox event or job.

## WHERE (key files)

- `apps/api/src/audit-dashboard/audit-dashboard.controller.ts:88` — routes (`get`, `listFindings`, `getFinding`), guards, permission, session tenant, no-store responses.
- `apps/api/src/audit-dashboard/audit-dashboard.service.ts:150` — RepeatableRead snapshot reads: filtered `summary`, paginated `listFindings`, single-finding `getFinding` with tenant-pinned lineage and sibling findings.
- `apps/api/src/audit-dashboard/audit-dashboard-input.ts:138` — strict closed-key summary and drill-down query validation (D10–D11), reusing `cod-dashboard-input.ts`.
- `apps/api/src/audit-dashboard/audit-dashboard-drill-down-view.ts:184` — pure finding drill-down and detail assembly (D12–D13), reusing `audit-findings/findings-view.ts`.
- `apps/api/src/audit-dashboard/audit-dashboard-view.ts:61` — assembly of the A1/A2 summary (pure) and the no-query helper.
- `apps/api/src/audit-dashboard/audit-dashboard.filter.ts:61` — catch-all canonical envelope.
- `apps/api/src/audit-dashboard/audit-dashboard-body-drain.ts:42` — undecodable `:id` rewrite and GET body drain for all three dashboard routes (D8, D14).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-DASH-03-01 | A1. Shipments in several statuses, findings of several types and statuses, statement rows and import lines. | Every status and finding type listed in fixed order with zeros; open and closed counts; statement rows by match status and import lines by status. | unit + integration, HTTP + PostgreSQL |
| AC-DASH-03-02 | A1. OPEN, CONFIRMED and RESOLVED findings, a zero-amount finding, an accepted claim with a recovery and a rejected claim. | Four separate levels with count and integer VND; zero amounts and closed findings excluded; an unsafe sum fails instead of rounding. | unit + integration |
| AC-DASH-03-03 | A1. An unknown query parameter; a GET with a malformed body. | 400 VALIDATION_ERROR on `query` without echo; the body is ignored (200). | unit + integration |
| AC-DASH-03-04 | A1. Another shop with its own findings and claims reads the dashboard; a finding and a claim stored under this shop but linked to the other shop's shipment. | Each shop sees only its own figures; every read filters by the session shop in one RepeatableRead snapshot; findings and claims count only through a shipment of the session shop. | unit + integration |
| AC-DASH-03-05 | A1. An accountant scoped to one warehouse. | Statuses, findings and money only for shipments in that warehouse; `data_quality` null; empty grants deny. | unit + integration |
| AC-DASH-03-06 | A1. No session, a role without the grant, a platform session, a revoked session; an Ops manager custom role with `reconciliation:view_audit` and a warehouse scope. | 401 / 403 canonical with meta.correlation_id and no data; 401 SESSION_INVALID with LOGIN; the Ops manager gets 200 limited to its warehouse. | unit + integration |
| AC-DASH-03-07 | A1. A non-HTTP failure and a 5xx. | 500 INTERNAL_ERROR without detail and one class-name log; 503; `private, no-store`. | unit |
| AC-DASH-03-08 | A2. `GET /audit-dashboard` unfiltered vs explicit `from`/`to` (incl. years 0000–0099 clamping) and `carrier_code` (incl. `VTP`/`JT_EXPRESS` aliases); `R1_RETURN_GOODS` present; invalid/repeated/prototype/unknown query params. | Unfiltered preserves A1 shape and counts; filters narrow shipments, D1–D7 findings, claims and tenant-wide data quality; `R1_RETURN_GOODS` excluded; invalid inputs return 400 VALIDATION_ERROR naming the field without echo. | unit + integration, HTTP + PostgreSQL |
| AC-DASH-03-09 | A2. `GET /audit-dashboard/findings` with period, carrier, type, status and pagination across a waybill carrying multiple findings, a statement row, an opened `FindingCase` and a linked `Claim`. | Paginated D1–D7 findings ordered newest-first with total/has_more; multiple findings stay separate; FEAT-AUD-07 rule and expected/observed evidence, statement lineage, case four separate integer VND money levels and linked claims returned; unsafe/negative VND throws RangeError (non-retryable 500). | unit + integration, HTTP + PostgreSQL |
| AC-DASH-03-10 | A2. `GET /audit-dashboard/findings/{id}` for a waybill with multiple findings; undecodable `%FF` id; query param on detail; GET body sent on drill-down routes. | Detail returns full lineage plus `sibling_findings` (non-collapsed, D1–D7 only); `%FF` rewritten to canonical 404 after guards; query param returns 400 on `query` without echo; GET body drained (200). | unit + integration, HTTP + PostgreSQL |
| AC-DASH-03-11 | A2. Another shop queries findings/detail; a shop's finding references another shop's or another waybill's `StatementRow`, foreign `FindingCase` or foreign/wrong-shipment `Claim`. | Cross-tenant finding reads return 404 RESOURCE_NOT_FOUND; foreign/wrong-waybill statement row, foreign case and foreign/wrong-shipment claim are stripped and never leak observed figures. | unit + integration, HTTP + PostgreSQL |
| AC-DASH-03-12 | A2. Branch-scoped Accountant, warehouse-scoped Accountant, Ops manager with `reconciliation:view_audit`, unauthorized Warehouse role, platform session, unauthenticated request, serialization abort (`P2034`). | Branch/warehouse-scoped readers and Ops manager V see only in-scope findings (404 out of scope); unauthorized/platform get 403 before queries; unauthenticated gets 401; serialization abort maps to retryable 503. | unit + integration, HTTP + PostgreSQL |
| AC-DASH-03-13 | B2a. Apply or clear the Vietnam date and carrier filters, reopen the resulting URL, and use browser Back or Forward. Submit a rejected date window, then correct it. | The summary sends only selected filters and renders the scoped response. Accepted filters are restored from the URL. Clearing restores the unfiltered request. Rejected filters retain editable values and hide totals until a valid response arrives. | Chromium interactions and 1440/390 visual check |
| AC-DASH-03-14 | B2b. Open one of two findings on a waybill. Close the detail and filter by status. | The selected ID loads its own expected and observed values, source evidence and sibling findings. Focus moves to the detail and returns on close. The status filter refreshes the list and handles zero results. | Chromium interactions with axe and 1440/390 visual check |

## UI states

B1 opens SCR-AUD-01 at `/reconciliation/audit-dashboard`. The navigation admits either existing audit permission. The summary loads the unfiltered A1 snapshot from the session shop. It shows each money level and its count separately, keeps zero counts distinct from unavailable data, and explains the absence of carrier-wide quality figures for scoped readers. Broken responses offer retry, a 403 displays the permission state, and a 401 uses the shared sign-in recovery. The layout stacks the cards and tables on narrow screens.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Aggregate summary (merged) | Read API, contract, AC-01…07. About 450 production lines. |
| A2 — Drill-down and filters (this branch) | Explicit period/carrier filters on summary, per-finding list & detail with lineage, AC-08…12. |
| B1 — Summary (merged) | SCR-AUD-01 statement quality, shipment states, finding counts and four distinct money levels. |
| B2a — Summary filters | Explicit Vietnam period and carrier filters for the existing summary. |
| B2b — Drill-down | Finding list and detail with source evidence from A2. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on a unit row.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — A2: record D10–D15 and AC-08…12; write A2 unit regressions and observe causal RED.
- [x] T06 — A2: implement explicit filters, finding drill-down list/detail, OpenAPI/contracts, and unit + supertest suites; unit rows GREEN.
- [ ] T07 — A2: run the HTTP + PostgreSQL suite (`1361-audit-dashboard-a2.txt`) in the isolated gate.

### B2a design and verification

1. Place the date and carrier form above the figures on SCR-AUD-01.
2. Keep edits in the form until the operator applies them. Clear sends the original unfiltered request.
3. Stack controls as needed at 390 px and keep the four VND evidence levels separate.
4. Use labels and the existing session, loading and access-denial states.
5. Keep invalid dates editable and show the server's lookup code with local guidance.

Allowed paths are `apps/web/src/features/audit-dashboard/{AuditSummary.tsx,summary-api.ts}`, `apps/web/e2e/audit-dashboard.interactions.spec.ts`, this Work Item, and the exact register and TRACEABILITY rows. The dedicated list and finding details remain in B2b.

AC-DASH-03-13 failed when the filter form was absent and passed after implementation. The focused serial Chromium suite passed all 7 cases, including no axe violations and existing 401, 403 and invalid VND behavior. UI audit reported zero violations. Native Next production compile and `next start` produced 1440/390 populated screenshots with no horizontal overflow or page errors. Both were visually inspected in `shipde-ops/shots/20261205-dash03b2a`. Source and test TypeScript passed with generated `.next` declarations excluded because the ordinary post-build command reports existing page-export errors outside this slice.

### B2b design and verification

1. Open the findings panel on demand below the summary and reuse its applied period and carrier.
2. Keep rules and states filterable with labeled controls, pagination and a clear empty state.
3. Show each finding separately by ID and place keyboard focus at its detail heading.
4. Group the evidence by rule, statement source, case, claims and other findings on the waybill.
5. Stack details at 390 px and display all four case amounts separately, including missing amounts.

Allowed paths include the summary and new drill-down files under `apps/web/src/features/audit-dashboard/`, the existing exported finding guard, the audit dashboard interaction spec and shared ledger harness, this Work Item, and its register and TRACEABILITY rows. D15 documents the evidence supported by the current schema.

AC-DASH-03-14 was RED when the findings trigger was missing. All 8 serial Chromium interactions passed, including the populated drill-down axe scan, selected identity, focus and the empty filtered list. UI audit reported zero violations. Web TypeScript passed before the native Next production compile. Both populated production screenshots in `shipde-ops/shots/20261205-dash03b2b` were visually inspected at 1440 and 390 px. The heading and close control stayed visible below the fixed header, with no document overflow or console errors.

## Constitution check

- [x] Every query filters by the session `merchant_id` (statement rows through their statement); the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route, re-checked in the read snapshot; cross-tenant negative test.
- [x] Money is integer VND, never rounded, and the four levels are never summed; no external calls or writes.

## Verify & RED

Slice B1 RED: the serial Chromium evidence check found no money panel before the feature was connected. GREEN: five cases exercise the separated totals, scoped quality, fractional VND rejection and retry, 403 and 401. The evidence case checks accessibility with axe. Web lint, typecheck, UI audit and the production build passed. Both production screenshots (1440 and 390 CSS px) were inspected with no page overflow or console errors; the browser supplied contract-shaped synthetic responses.


Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/audit-dashboard/audit-dashboard.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-DASH-03-05 | `apps/api/src/audit-dashboard/audit-dashboard.unit.spec.ts` | RED with the tenant-wide gate removed (quality always read, findings not shipment-scoped): the scoped reader received data quality. GREEN: pass. |
| AC-DASH-03-04 (Codex round 1 P0) | `apps/api/src/audit-dashboard/audit-dashboard.unit.spec.ts` "findings and claims count only through a shipment of the session shop" | RED before the fix: the Owner's discrepancy and claim reads carried no shipment predicate. GREEN after `byShipment` = shipment `AND [merchant_id, scope]` for every reader. |
| AC-DASH-03-06 (Codex round 1 P1) | same file, "the RBAC matrix view grant (Ops manager V) reads the dashboard" and "the route admits either the audit action or the view grant, nothing else" | RED before the fix (403 for `reconciliation:view_audit`), and RED again with `view_audit` removed from the accepted grants. GREEN with the any-of rule. |
| AC-DASH-03-01…07 | `apps/api/src/audit-dashboard/audit-dashboard.unit.spec.ts` | GREEN: 10 pass. `src/rbac/rbac.unit.spec.ts` (permission catalog changed): 81 pass. |
| AC-DASH-03-01…06 | `apps/api/src/audit-dashboard/audit-dashboard.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/1360-audit-dashboard.txt` in the isolated gate. |
| AC-DASH-03-08…12 (Slice A2) | `apps/api/src/audit-dashboard/audit-dashboard-a2.unit.spec.ts` (`bun test ./src/audit-dashboard/audit-dashboard-a2.unit.spec.ts`) | Causal RED before implementation (`Cannot find module './audit-dashboard-drill-down-view'`). GREEN after implementation: 9 pass (A2), 10 pass (A1 `audit-dashboard.unit.spec.ts`), 11 pass (`findings.unit.spec.ts`), 3 pass (`missing-statement-list.service.unit.spec.ts`). |
| AC-DASH-03-08…12 (Slice A2) | `apps/api/src/audit-dashboard/audit-dashboard-a2.supertest.spec.ts` | Written and type-checked via `tsgo -p tsconfig.spec.json`; not executed locally (no PostgreSQL/Docker per rule). Registered in `apps/api/test-manifest/1361-audit-dashboard-a2.txt` for the isolated gate. |
| AC-DASH-03-13 (Slice B2a) | `apps/web/e2e/audit-dashboard.interactions.spec.ts` | RED on `1bc34ce52`: Apply left the address unchanged, and opening a filtered URL left the controls empty. GREEN: 9 Chromium cases pass, including Apply, Back/Forward, Reset, and a single filtered request on opening a URL with an invalid date and an extra tenant parameter. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-DASH-03 --file docs/product-spec/work-items/FEAT-DASH-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
bun run contract:check
bun run format:check
bun --cwd apps/api run lint
bun --cwd apps/api run typecheck
bun --cwd apps/api test ./src/audit-dashboard/audit-dashboard.unit.spec.ts ./src/audit-dashboard/audit-dashboard-a2.unit.spec.ts ./src/audit-findings/findings.unit.spec.ts ./src/missing-statements/missing-statement-list.service.unit.spec.ts
git -c safe.directory=* diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `bun run ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Claude review round 1 (`d7aff938`): PASS. Codex cross-family round 1 (`08af88be`): CHANGES_REQUIRED — P0 findings and claims linked to another shop's shipment counted (fixed: linked shipment must match the session shop and the reader's scope in every discrepancy and claim query); P1 Ops manager denied the matrix's audit view (fixed: matrix wins by source precedence; `reconciliation:view_audit` admitted, D2 revised). Codex round 2: pending.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

- **Schema gaps (D15, documented with exact schema evidence):**
  - Case owner/assignee: `FindingCase` (`prisma/schema.prisma:2413-2435`) has `opened_by`, no `owner_id`/`assignee_id` column.
  - Calculation/run version: `Discrepancy` (`prisma/schema.prisma:2380-2409`) has no `audit_run_id`/`rate_version_id` FK, and `AuditRun` (`prisma/schema.prisma:2900-2926`) requires `reconciliation:view_contract_rates`.
  - Settlement batch / staged import line link: `Discrepancy` and `StatementRow` (`prisma/schema.prisma:2358-2378`) have no FK to `SettlementBatch` (`prisma/schema.prisma:2605`) or `CarrierStatementImportLine` (`prisma/schema.prisma:925`), so lineage links to `CarrierStatement` only.
  - Per-component fee breakdown: `Discrepancy`, `Shipment` (`prisma/schema.prisma:1865`) and `StatementRow` store aggregate fee/COD/weight columns rather than freight/insurance/return/VAT/surcharge components.
  - Processing results & six missing states: no `processing_results` table links to `Discrepancy`; six missing states remain owned by `FEAT-MIS-01` (`GET /api/v1/missing-statements`).
- Money levels on the summary still read `discrepancies` and `claims.recovered_amount` (not bank allocations, `FEAT-BNK-01`), and import line counts include superseded revisions.
- The HTTP + PostgreSQL supertest suites (`1360-audit-dashboard.txt`, `1361-audit-dashboard-a2.txt`) were type-checked locally and not executed without Docker/PostgreSQL; they run in the isolated CI gate.

## Carrier select verification

The 08/12 UI cross-check found that choosing a carrier on `/reconciliation/audit-dashboard` had no effect until the user pressed "Áp dụng bộ lọc". Choosing a carrier now sends one read with the last accepted dates and the existing `carrier_code` parameter (D10). Date edits stay in the form until the user presses "Áp dụng bộ lọc". A successful retry records a submitted filter in the URL. Retrying a restored browser entry preserves its forward history.

Local Chromium reproduced both failures on the original code. It sent the draft start date with the carrier and kept the old URL after a successful retry. All 10 `audit-dashboard.interactions.spec.ts` cases passed with the fix, including an invalid draft, Back/Forward and clearing filters.

### Audit dashboard design follow-up
The dashboard uses shared headers, filters, evidence tiles, cards, and responsive count tables.
The same scoped reads, filter timing, and drill-down actions remain in place; references are masked or disclosed on demand.
