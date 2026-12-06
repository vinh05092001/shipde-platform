# FEAT-AUD-07 — Multiple findings: zero to many per waybill, each explainable

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-AUD-07` |
| Feature ID | `FEAT-AUD-07` |
| Status | `IN_PROGRESS` |
| Delivery order | 104, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses the merged `shipments`, `discrepancies`, `carrier_statements` and `statement_rows` tables, sessions, RBAC (`FEAT-RBAC-01`), the non-locking actor re-read of FEAT-TRK-04 (`apps/api/src/tracking/tracking-actor.ts`) and the FEAT-RBAC-02 order scope rule (`apps/api/src/orders/order-scope.ts`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice B, 2026-12-04; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A finding shown on the wrong waybill or with another shop's statement figures leaks money data; a finding without its rule and figures cannot be disputed with the carrier. |
| Allowed paths | `apps/api/src/audit-findings/**`, one import and one module line in `apps/api/src/app.module.ts`, one import, one call and the comment in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1390-audit-findings.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Slice B adds `apps/web/src/features/audit-findings/**`, `apps/web/src/app/shipments/[id]/findings/page.tsx`, `apps/web/src/tests/audit-findings.test.ts` and `apps/web/e2e/shipment-findings.interactions.spec.ts`. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-aud-07-b` |
| Implementation checkout | `.worktrees/aud07` from main `138796bc` (A1); `.worktrees/aud07b` from main `4294e57e` (B). |
| Pull Request | A1 merged in #882. Slice B merged in #1000 at `de3507eb240c187cd7cc5ff804d6f29aaf646f88`. |

## Business outcome

A shop's finance team opens one waybill and sees every audit finding recorded for it (none, one or many: weight, freight, surcharge, duplicate charge, COD mismatch, overdue COD, missing from the statement). Each finding names the rule that raised it and the figures that explain it, the shipment's own expected figure against the carrier's observed figure and the statement row it came from, so the shop can accept it or dispute it with the carrier. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-AUD-07: zero to many findings per waybill, each explainable. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Audit findings are kept per waybill and type; a carrier report alone is not proof. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Run/review audit: Owner A, Ops manager V, Finance A. Scope includes branch and warehouse. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | Session-derived tenant, canonical errors with `meta.correlation_id`. |

## Preconditions and dependencies

The foundation `discrepancies` table already stores findings: one row per finding with its shipment, type (`D1_WEIGHT` … `D7_MISSING`), amount, status and an optional cited `statement_rows` row. Nothing reads it per waybill yet. The rules that write findings are FEAT-AUD-02 … FEAT-AUD-06 and the immutable runs FEAT-AUD-08; A1 reads whatever they have stored and writes nothing.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is a read model, with the COD ledger's permission.** `GET /api/v1/shipments/{id}/findings` lists one waybill's findings. Permission `reconciliation:run_review_audit` (Owner, Accountant, Finance hold it; Warehouse and Ops/CS do not); platform sessions are refused. No new permission, write, event, job or migration. Session (every SessionGuard rule), user, role and permissions are re-read with ordinary reads by `readTrackingActor` inside one RepeatableRead snapshot together with the shipment and its findings (`inScopeSnapshot`, retried on serialization aborts); a read takes no FOR UPDATE lock. An invalid session gives 401 SESSION_INVALID with `next_action: LOGIN`.
2. **D2 — Tenant, scope and not-found.** The shipment is read by id and the session `merchant_id`; findings are pinned twice (their own `merchant_id` and their shipment's). Visibility follows the merged FEAT-RBAC-02 order read rule on the shipment's own branch and warehouse, exactly as FEAT-TRK-04 (`orderScopes`, `orderOrigin`, `orderInScope`). Foreign, missing, out-of-scope and malformed ids give the same 404 RESOURCE_NOT_FOUND. Cited statement rows are read in a separate query filtered by their statement's `merchant_id` (a nested relation select cannot carry that filter), so another shop's figures never leave the database. A cited row is shown only when its statement belongs to the session shop and the row is matched to this shipment or carries its tracking code; otherwise the evidence names no row and falls back to the shipment record.
3. **D3 — Explanation.** Each finding carries `rule` (code, Vietnamese title and description from a fixed in-code catalogue, never tenant text) and `evidence`: the metric (`WEIGHT_G`, `FEE_VND`, `COD_VND`, or `STATEMENT_ROW` for a waybill missing from statements), `expected` from the shipment (declared weight, quoted fee or COD amount; null for duplicate and missing), `observed` from the eligible cited row (charged weight, charged fee or collected COD) else the shipment record (charged weight, charged fee or collected COD), for every rule including duplicate (charged fee) and overdue COD (collected COD), `observed_source`, and the cited row's statement id, line number and fee type. The stored free-text `reason`, resolver and evidence file keys are not returned in A1.
4. **D4 — Zero to many, bounded.** Findings are listed oldest first (`created_at`, then id), at most 200; `finding_count` is the total and `findings_truncated` says when more exist. A waybill without findings is a 200 with an empty list.
5. **D5 — Money.** Figures leave as integer VND (grams for weight). `amount_vnd` is the stored signed difference and must be a safe integer; every other figure must be within 0..MAX_SAFE_INTEGER. Anything else fails closed with a non-retryable 500 INTERNAL_ERROR instead of being rounded.
6. **D6 — Errors, path and caching.** The canonical /orders filter (`OrderErrorFilter`, catch-all) is reused. An undecodable id segment (`%FF`) is rewritten to a fixed unknown value by a path guard registered in `applyBodyParsers` (after the tracking and recovery path guards), so it reaches the session guards and then the canonical 404, never Express's 400; the same guard drains a GET body unread so the global JSON parser cannot answer it with a non-canonical 400/413/415. Responses are `Cache-Control: private, no-store`, written with `res.end` (no ETag, never 304).

7. **D7 — Slice B is a read-only drill-down screen.** The panel lives at `/shipments/{id}/findings` (the per-waybill drill-down of SCR-AUD-01, which "never collapses findings into one destructive label") and consumes only `listShipmentFindings`. It has no action: accepting, disputing or resolving a finding belongs to cases (FEAT-CAS-01). A link from other screens is not added in B.
8. **D8 — Strict decoding.** The answer is decoded against the closed A1 schemas: exact key sets, the requested shipment id (any hex case), known rule codes, statuses, metrics and carriers, the first `min(finding_count, 200)` unique findings per D4, `finding_count` a nonnegative safe integer, `findings_truncated` exactly when the count exceeds the list, `amount_vnd` a safe integer, figures null or safe integers ≥ 0, `observed_source` null exactly when `observed` is null, timestamps RFC 3339 (the tracking feature's parser). Anything else is shown as "unavailable", never partially. The title and description shown come from the server's fixed catalogue; tenant text (fee type) is rendered as text only.
9. **D9 — States.** Loading (skeleton), empty ("no findings", a 200 with an empty list), list (oldest first as served, one card per finding, never merged by type), truncated (says 200 of N are shown), 403 forbidden (names `reconciliation:run_review_audit`), 404 not found (one text for foreign, missing, out-of-scope and malformed ids), 401 (sign-in panel with the correlation id, reusing the FEAT-TRK-04 `session-end` sign-in generation so a late 401 of an older sign-in or another tab's session is dropped), session changed in another tab, and unavailable (network, 5xx, other status or off-contract body) with retry. Failures are decided on the status line before any body is read; server text is never shown. Refresh keeps the shown list until the new answer arrives.
10. **D10 — Figures.** Money is shown as integer VND with Vietnamese grouping (`1.234.567 ₫`), weight in grams (`1.250 g`), the signed amount with an explicit sign; a null figure is "—". The observed source is named (statement row with its line number and fee type, or the shipment record). Times are Vietnam time (UTC+07:00) via the tracking feature's formatter.

## Author boundary and scope

In scope: the read operation, OpenAPI and generated contract types, unit tests and HTTP + PostgreSQL tests.

Out of scope: producing findings (FEAT-AUD-02 … 06), audit runs and rule snapshots (FEAT-AUD-08), status changes, reasons and evidence files (cases FEAT-CAS-01), lists across waybills. Slice B adds the per-waybill findings panel (D7–D10); links to it from the tracking and audit-run screens are deferred to the screens that own them (FEAT-AUD-08, SCR-AUD-01).

## Business rules and edge cases

- The tenant comes only from the session; another shop's statement row cited by a finding is never shown.
- A waybill can have several findings of the same type (for example two duplicate charges); each is listed separately.
- Error bodies never echo the submitted id.

## API, event and data impact

New operation `listShipmentFindings` and schemas `AuditFindingRuleCode`, `AuditFindingStatus`, `AuditFindingMetric`, `AuditFindingRule`, `AuditFindingStatementRow`, `AuditFindingEvidence`, `AuditFinding`, `ShipmentFindings`, `ShipmentFindingsResponse`; generated types exported from `@shipde/contracts`. No migration, outbox event, job or change to an existing operation.

## WHERE (key files)

- `apps/api/src/audit-findings/findings.controller.ts:26` — route, guards, permission, session tenant, no-store response.
- `apps/api/src/audit-findings/findings.service.ts:69` — snapshot read: re-authorization, shipment, scope, findings and total.
- `apps/api/src/audit-findings/findings-view.ts:14` — rule catalogue, evidence and safe integers (pure).
- `apps/api/src/audit-findings/findings-path-guard.ts:43` — undecodable id rewrite and GET body drain.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-AUD-07-01 | A1. A waybill with several findings of different types, one with none, one with more than 200. | Every finding listed oldest first with rule code, title, description, status, signed amount and evidence (expected, observed, source, cited row); empty list for none; first 200 listed with the true total and `findings_truncated`. | unit + integration, HTTP + PostgreSQL |
| AC-AUD-07-02 | A1. Another shop's id, another shop's owner, an out-of-scope warehouse reader, malformed and `%FF` ids; a finding citing another shop's or another waybill's statement row. | Same canonical 404 for every refused id; the foreign row is never evidence, the shipment record explains the finding instead. | unit + integration |
| AC-AUD-07-04 | B. The panel for a waybill with several findings, none, and more than 200. | One card per finding in served order with rule title and description, status, signed amount, expected and observed figures with units and the observed source (statement row line and fee type, or shipment record); "no findings" for an empty list; a truncation note with the true total; refresh keeps the list until the new answer. | web unit + interactions |
| AC-AUD-07-05 | B. 401, 403, 404, 5xx, network failure, an off-contract body (wrong shipment, extra key, unsafe figure, count below the list, wrong truncation flag). | Dedicated sign-in, forbidden (names the permission), not-found and unavailable states with the correlation id and no server text; off-contract answers are never shown partially; retry re-reads. | web unit + interactions |
| AC-AUD-07-06 | B. A 401 from an older sign-in or after another tab changed the session. | The stale answer is dropped whole ("session changed"); only the session that got the 401 is signed out. | web unit |
| AC-AUD-07-03 | A1. No session, a role without `reconciliation:run_review_audit`, a platform session, a GET body, a revoked session. | 401 / 403 canonical before any shipment lookup (403 also for `%FF`); body ignored (200); 401 SESSION_INVALID with LOGIN; all `private, no-store`. | unit + integration |

## UI states

No UI in A1. Slice B (`/shipments/{id}/findings`, `ShipmentFindingsScreen`) shows loading, empty, list, truncated, forbidden, not found, signed-out, session-changed and unavailable states (D9).

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Per-waybill findings read model (this branch) | Read API, contract, AC-01…03. About 330 production lines. |
| B — Findings panel (branch `feat/feat-aud-07-b`) | Waybill panel listing findings with rule and evidence, D7–D10, AC-04…06. |

- [x] T01 — Record D1–D6 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on the unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Record D7–D10 and AC-04…06 for Slice B.
- [x] T06 — Implement the panel, decoder and states; web unit rows GREEN; interactions spec in CI.

## Constitution check

- [x] Every query filters by the session `merchant_id` (cited rows through their statement); the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route, re-checked in the read snapshot; cross-tenant negative test.
- [x] Money is integer VND, never rounded; no external calls or writes.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/audit-findings/findings.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-AUD-07-01…03 | `apps/api/src/audit-findings/findings.unit.spec.ts` | RED before the module existed (the import of `./findings.service` fails). GREEN: 9 of 9 pass. |
| AC-AUD-07-02 | `apps/api/src/audit-findings/findings.unit.spec.ts` | RED with the statement tenant check removed from `citedRow`: another shop's row was shown as evidence. GREEN: pass. |
| AC-AUD-07-02 | `apps/api/src/audit-findings/findings.unit.spec.ts` "cited rows are read only through a statement of the session shop" | Round 1 fix. RED on `770b625f` (service restored from that head): no statement-row read pinned to the shop (cited rows came through the unfiltered nested select). GREEN: one `statementRow.findMany` with `statement: { merchant_id }`. |
| D3 | `apps/api/src/audit-findings/findings.unit.spec.ts` "every rule takes observed from the eligible cited row, else from the shipment" | Round 1 fix. RED on `770b625f`: D6 with a cited row (COD 0) gave 240000 `SHIPMENT`; D4 without an eligible row gave `observed: null`. GREEN: 11 of 11 pass. |
| AC-AUD-07-04…06 | `apps/web/src/tests/audit-findings.test.ts` (`bun test` from `apps/web`) | Slice B. RED with the `observed_source`/`observed` pairing check removed from the decoder: the off-contract row fails. GREEN: 5 of 5 pass. |
| AC-AUD-07-04/05 | `apps/web/e2e/shipment-findings.interactions.spec.ts` | Playwright Chromium: 7/7 with one worker. Covers cards, refresh, empty, truncation, errors and retry. |
| AC-AUD-07-01…03 | `apps/api/src/audit-findings/findings.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/1390-audit-findings.txt` in the isolated gate. |

### Slice B acceptance checkout, 2026-12-06

Based on `78b65590eddf60d0ee40fe0bbc14ec05451601aa` in `.worktrees/20261206-aud07-proof-recover`. The register still records `IN_PROGRESS`.

| Scope | Local evidence |
|---|---|
| AC-04/05, page completeness | `bun test src/tests/audit-findings.test.ts` from `apps/web` failed on the original decoder: a reported total of one and zero rows decoded as a valid empty page. After enforcing the A1 page size, 5 tests passed, including both empty and nonempty short pages, the valid empty response, and 200 of 250 rows. |
| AC-04, rule and evidence | Rendered the shipped `FindingCard` for two decoded findings. Checked rule title and description, signed VND, grams, statement line and ID, shipment fallback and null figure. A fee label containing an anchor rendered as text. The panel has no claim action. Shell navigation returned `/?view=claims` only with the additional `claim:verify_submit` grant. |
| AC-05/06, degradation and sessions | The unit suite verified status mapping, network failure, off-contract responses, correlation IDs and suppression of stale answers. |
| Production route and UI audit | The native Next production build passed. The official UI audit reported zero violations. |
| Responsive browser evidence | Real Chromium against the production build with a synthetic API fixture passed 2/2 at 1440×900 and 390×844. Both runs verified that keyboard refresh issued a replacement request, found no horizontal overflow and reported zero Axe violations. Reviewed both PNGs, archived in `shipde-ops/shots/20261206-aud07-roadmap`. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-AUD-07 --file docs/product-spec/work-items/FEAT-AUD-07.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/audit-findings/findings.unit.spec.ts src/audit-findings/findings.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Review rounds

| Round | Head | Verdict | Changes |
|---|---|---|---|
| 1 | `770b625f` | CHANGES_REQUIRED (Codex): P1 cited rows fetched across tenants before filtering; P1 D6 ignored the cited row and D4 had no shipment fallback, contradicting D3. | Cited rows read by id with `statement: { merchant_id }` in the query; D4 falls back to the shipment's charged fee, D6 takes the cited row's collected COD. |
| 2 | pending | pending | |

## Residual limitations

The panel reads the stored findings for the selected waybill. Its A1 response carries the current rule catalogue text and omits run IDs and rule versions. The HTTP + PostgreSQL suite was not executed in this acceptance checkout.
