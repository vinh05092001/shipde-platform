# FEAT-DASH-03 — Audit dashboard: data quality, statuses, findings and four money levels

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-DASH-03` |
| Feature ID | `FEAT-DASH-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 125, S11, Reporting, billing and administration |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Reads the merged `shipments`, `discrepancies`, `claims`, `carrier_statements`, `statement_rows` and `carrier_statement_import_lines` tables; reuses the FEAT-COD-01 non-locking actor re-read and shipment scope (`apps/api/src/cod-ledger/cod-scope.ts`), sessions and RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A leaked figure exposes another shop's or another warehouse's money at stake; a summed or rounded money level misstates what is suspected against what was actually received. Read-only: no write, no carrier call. |
| Allowed paths | B1 adds `apps/web/src/app/reconciliation/audit-dashboard/page.tsx`, `apps/web/src/features/audit-dashboard/*`, one shell navigation target, and `apps/web/e2e/audit-dashboard.interactions.spec.ts`. A1 paths: `apps/api/src/audit-dashboard/**`, one import and one module line in `apps/api/src/app.module.ts`, one appended permission (`reconciliation:view_audit`) in `apps/api/src/rbac/rbac.constants.ts` (D2), one import, one call and the comment in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1360-audit-dashboard.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-dash-03-b1-summary` |
| Implementation checkout | `.worktrees/dash03` from main `aaf28a98`. |
| Pull Request | Pending. Proposed title `[FEAT-DASH-03] Slice A1: audit dashboard with data quality, statuses, findings and four money levels`. |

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
9. **D9 — No query parameters.** Any query key is rejected as 400 VALIDATION_ERROR on field `query` without echoing names or values.

## Author boundary and scope

In scope: `GET /api/v1/audit-dashboard`, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

Out of scope: drill-down detail tables, period and carrier filters, six missing states and case owner columns (later A slices); the SCR-AUD-01 screen (Slice B); any write.

## Business rules and edge cases

- The tenant comes only from the session; another shop's findings, claims and statement rows never change this shop's figures.
- A status or finding type with no rows is reported as zero, not omitted.
- Import line counts include every stored revision (a re-imported file counts again); this is a data-quality volume, not a reconciliation total.

## API, event and data impact

New operation `getAuditDashboard` and schemas `AuditDashboard`, `AuditDashboardResponse`, `AuditDiscrepancyType`, `AuditMoneyLevel`, `AuditMoneyAmount`; generated types exported from `@shipde/contracts`. No migration, outbox event, job or change to an existing operation.

## WHERE (key files)

- `apps/api/src/audit-dashboard/audit-dashboard.controller.ts:24` — route, guards, permission, session tenant, no-store response.
- `apps/api/src/audit-dashboard/audit-dashboard.service.ts:41` — snapshot: re-authorization, scope, grouped counts and money sums.
- `apps/api/src/audit-dashboard/audit-dashboard-view.ts:61` — assembly of the summary (pure) and the closed query.
- `apps/api/src/audit-dashboard/audit-dashboard.filter.ts:61` — catch-all canonical envelope.
- `apps/api/src/audit-dashboard/audit-dashboard-body-drain.ts:14` — GET body drain, registered in `applyBodyParsers`.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-DASH-03-01 | A1. Shipments in several statuses, findings of several types and statuses, statement rows and import lines. | Every status and finding type listed in fixed order with zeros; open and closed counts; statement rows by match status and import lines by status. | unit + integration, HTTP + PostgreSQL |
| AC-DASH-03-02 | A1. OPEN, CONFIRMED and RESOLVED findings, a zero-amount finding, an accepted claim with a recovery and a rejected claim. | Four separate levels with count and integer VND; zero amounts and closed findings excluded; an unsafe sum fails instead of rounding. | unit + integration |
| AC-DASH-03-03 | A1. A query parameter; a GET with a malformed body. | 400 VALIDATION_ERROR on `query` without echo; the body is ignored (200). | unit + integration |
| AC-DASH-03-04 | A1. Another shop with its own findings and claims reads the dashboard; a finding and a claim stored under this shop but linked to the other shop's shipment. | Each shop sees only its own figures; every read filters by the session shop in one RepeatableRead snapshot; findings and claims count only through a shipment of the session shop. | unit + integration |
| AC-DASH-03-05 | A1. An accountant scoped to one warehouse. | Statuses, findings and money only for shipments in that warehouse; `data_quality` null; empty grants deny. | unit + integration |
| AC-DASH-03-06 | A1. No session, a role without the grant, a platform session, a revoked session; an Ops manager custom role with `reconciliation:view_audit` and a warehouse scope. | 401 / 403 canonical with meta.correlation_id and no data; 401 SESSION_INVALID with LOGIN; the Ops manager gets 200 limited to its warehouse. | unit + integration |
| AC-DASH-03-07 | A1. A non-HTTP failure and a 5xx. | 500 INTERNAL_ERROR without detail and one class-name log; 503; `private, no-store`. | unit |

## UI states

B1 opens SCR-AUD-01 at `/reconciliation/audit-dashboard`. The navigation admits either existing audit permission. The summary loads the unfiltered A1 snapshot from the session shop. It shows each money level and its count separately, keeps zero counts distinct from unavailable data, and explains the absence of carrier-wide quality figures for scoped readers. Broken responses offer retry, a 403 displays the permission state, and a 401 uses the shared sign-in recovery. The layout stacks the cards and tables on narrow screens.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Aggregate summary (this branch) | Read API, contract, AC-01…07. About 450 production lines. |
| A2 — Drill-down and filters | Per-finding detail with lineage, period and carrier filters. |
| B1 — Summary | SCR-AUD-01 statement quality, shipment states, finding counts and four distinct money levels. |
| B2 — Drill-down | Period and carrier filters, source evidence and detail routes after A2. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on a unit row.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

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

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-DASH-03 --file docs/product-spec/work-items/FEAT-DASH-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/audit-dashboard/audit-dashboard.unit.spec.ts src/audit-dashboard/audit-dashboard.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Claude review round 1 (`d7aff938`): PASS. Codex cross-family round 1 (`08af88be`): CHANGES_REQUIRED — P0 findings and claims linked to another shop's shipment counted (fixed: linked shipment must match the session shop and the reader's scope in every discrepancy and claim query); P1 Ops manager denied the matrix's audit view (fixed: matrix wins by source precedence; `reconciliation:view_audit` admitted, D2 revised). Codex round 2: pending.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

Money levels come from discrepancy and claim rows that no merged module writes yet, so the figures are zero until FEAT-AUD-02 and the claim features land. `bank_received` reads `claims.recovered_amount`, not bank allocations (FEAT-BNK-01). Import line counts include superseded revisions. The HTTP + PostgreSQL suite was not executed locally.
