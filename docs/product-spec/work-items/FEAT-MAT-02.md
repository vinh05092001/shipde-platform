# FEAT-MAT-02 — Match by source order id when the waybill finds nothing, only if one shipment fits

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-MAT-02` |
| Feature ID | `FEAT-MAT-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 95, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Slice A1 is merged (#888) and extends the FEAT-MAT-01 A1 waybill match read (#851). Slice A2 extends the merged FEAT-MAT-01 A2 statement run (#903) and its `waybill_match_results` table, whose CHECKs already admit `SECONDARY_EXACT` and `NO_SOURCE_ORDER_ID`. Uses the same merged sessions, RBAC, carrier-account and order read scope rules, and the foundation `shipments` table. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04); `MIMI` (Slice B secondary waybill match lookup UI, 2026-12-06, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A wrong secondary match attaches a carrier charge or COD to the wrong parcel. The rule therefore only ever matches one exact candidate of the same shop and carrier account and never overrides a primary conflict. A1 is read-only. A2 writes the secondary result into the same immutable per-line row FEAT-MAT-01 A2 stores; no new table, migration or carrier call. |
| Allowed paths | `apps/api/src/waybill-matching/**`, `apps/api/test-manifest/1220-source-order-matching.txt`, A2: `apps/api/test-manifest/1750-statement-source-order-matching.txt`, `apps/web/src/features/secondary-waybill-match/**`, `apps/web/src/app/reconciliation/waybill-matches/page.tsx`, `apps/web/src/tests/secondary-waybill-match.test.ts`, `apps/web/e2e/secondary-waybill-match.interactions.spec.ts`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-mat-02-b-secondary-match-ui` |
| Implementation checkout | `.worktrees/20261206-mimi-delivery` from main `1a0e145da`. |
| Pull Request | A1 #888 (merged). A2 merged (`feat/feat-mat-02-a2`). B pending, proposed title `[FEAT-MAT-02] Slice B: primary and secondary source-order waybill match lookup UI (/reconciliation/waybill-matches)`. |

## Business outcome

Some carrier statement lines carry a waybill Ship Dễ does not know (re-issued, mistyped by the carrier) but also the shop's order id. Finance staff should still get those lines tied to the right parcel when that is certain, and see clearly why a line stays unmatched when it is not. Ship Dễ uses the source order id only after the waybill rule found nothing, and only when exactly one shipment of the same carrier account carries that order code. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [Data lifecycle, imports](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-MAT-02 Secondary exact match: source order ID only if one unique candidate. |
| [Data lifecycle, imports](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md) | Carrier statement fields: carrier/account, waybill, source order ID if present. |
| [FEAT-MAT-01](FEAT-MAT-01.md) | The primary rule, its read, scope (D5, D6) and error handling (D7), reused unchanged. |
| [FEAT-IMP-04](FEAT-IMP-04.md) | Statement lines store `source_order_id` trimmed, at most 128 characters, no control character. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-AUD-03: one waybill has exactly one processing status. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Run/review audit" maps to `reconciliation:run_review_audit`. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | Session-derived tenant, canonical error envelope with `meta.correlation_id`. |

## Preconditions and dependencies

FEAT-MAT-01 A1 (`GET /api/v1/waybill-matches`) must merge first; this branch is stacked on it. `shipments.order_code` (the shop's order code copied onto each shipment) exists on main. No table, migration or index is added.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — Order of rules.** The waybill rule (FEAT-MAT-01) runs first and its MATCHED or AMBIGUOUS answer stands. Only a primary NO_MATCH with a `source_order_id` runs the secondary rule. A primary AMBIGUOUS is never resolved by the order id: two parcels already claim the waybill and a person must decide (FEAT-MAT-03).
2. **D2 — Source order id.** The optional query parameter `source_order_id`: surrounding whitespace dropped (as FEAT-IMP-04 stages it), case kept, 1–128 code points, no C0 control, DEL or lone surrogate. Missing means "none"; empty, too long, malformed or repeated is 400 `VALIDATION_ERROR` on `source_order_id`, echoing nothing.
3. **D3 — Candidates and decision.** Candidates are the session shop's shipments of the same carrier account whose `order_code` equals the id exactly (byte-equal, re-checked in code). Exactly one is MATCHED with rule SECONDARY_EXACT; none is NO_MATCH; two or more, or more than 20 read, is AMBIGUOUS and names no shipment. The account bounds the rule as it bounds the primary one: a shipment on another account carries another carrier's charges, so it is never a candidate. Exact, case-sensitive equality is the strictest reading of "exact" and matches how order codes are unique per shop.
4. **D4 — Explicit reason.** The answer carries `reason`: null when MATCHED; `NO_CANDIDATE` when the deciding rule found nothing; `AMBIGUOUS_CANDIDATES` when two or more fit (either rule); `NO_SOURCE_ORDER_ID` when the waybill found nothing and no source order id was given. It also carries `source_order_id` (the trimmed id or null) and `rule`, the rule that decided. These fields are added to the FEAT-MAT-01 response, which is not merged and has no consumer yet.
5. **D5 — Scope, session, errors.** Unchanged from FEAT-MAT-01 D5–D7: one RepeatableRead snapshot, the account read rule first (same 404), and a secondary MATCHED shipment outside the caller's branch/warehouse scope is the same 404 as a primary one. AMBIGUOUS and NO_MATCH name no shipment. No audit row (read-only, no Restricted data).

### Slice A2 decisions (2026-12-04)

6. **D6 — Both rules in the statement run.** The merged FEAT-MAT-01 A2 command `POST /api/v1/carrier-statements/imports/{id}/waybill-matches` applies the primary rule and then, per D1, the secondary rule to each line of a `STAGED` import. No new endpoint, parameter, table or migration; the run's guards, RepeatableRead transaction, idempotence (201 first run, 200 stored), 409 retry and masked audit are reused unchanged. Results stored by a run before this slice stay as stored (they are a snapshot).
7. **D7 — The line's source order id.** The staged `source_order_id` (FEAT-IMP-04 already trimmed and checked it) is read through the D2 normalizer. Null is "none". A stored value the normalizer rejects or rewrites is corrupt data: 500 `INTERNAL_ERROR`, nothing written, like a staged line without a waybill.
8. **D8 — Bulk secondary read.** Only the lines whose primary answer is NO_MATCH and that carry an id are looked up: the shop's shipments of the import's carrier account whose `order_code` is one of those ids, in chunks of 1000 ids, at most 21 rows per order code (window rank), each re-checked byte-equal in code by `decideSourceOrderMatch`. More than 20 is AMBIGUOUS, as in A1.
9. **D9 — One claim per shipment against the waybill.** A secondary match on a shipment that another line of the same statement already MATCHED through its own waybill is AMBIGUOUS (`AMBIGUOUS_CANDIDATES`, rule SECONDARY_EXACT, no shipment): the carrier reported that parcel twice under two waybills and a person decides (FEAT-MAT-03). The primary match stands (D1). Two lines whose order id both point at one shipment and whose waybill is unknown both match it, as two lines with one repeated waybill both match through the primary rule (FEAT-IMP-04 keeps a repeated line as evidence).
10. **D10 — Reasons, scope, response.** A primary miss with no id is stored as NO_MATCH, `NO_SOURCE_ORDER_ID`, rule PRIMARY_EXACT (replacing FEAT-MAT-01 A2's `NO_CANDIDATE` for that case, as D4 defines); a secondary miss is NO_MATCH, `NO_CANDIDATE`, rule SECONDARY_EXACT. A secondary MATCHED shipment passes the same order read scope as a primary one (FEAT-MAT-01 D11: 403, nothing written). The response contract is unchanged (counts per status); the masked audit row adds the count of secondary matches only.

## Author boundary and scope

In scope: the optional `source_order_id` on `GET /api/v1/waybill-matches`, the secondary rule, the `reason`, `rule` and `source_order_id` response fields, OpenAPI and generated types, unit and HTTP + PostgreSQL tests.

Slice A2 in scope: the secondary rule inside the FEAT-MAT-01 A2 statement run, the D9 claim conflict, the D10 reasons, unit and HTTP + PostgreSQL tests.

Out of scope: lineage through `order_ingestions.external_order_id` (an OMS id, not the code shops give carriers), manual queue (FEAT-MAT-03), processing status (FEAT-MAT-04), any screen.

## Business rules and edge cases

- The tenant comes only from the session; another shop's order with the same code is never a candidate.
- One order shipped twice on the account (re-shipment) has two candidates: AMBIGUOUS, never the newest.
- `dh-1` does not match `DH-1`, and a stored code with padding does not match.
- A waybill the shop knows wins even when a source order id is also given.

## API, event and data impact

`matchWaybill` gains the optional query parameter `source_order_id`; `WaybillMatch` gains required `source_order_id` (string or null) and `reason` (enum or null), and `rule` gains `SECONDARY_EXACT`. Generated types regenerated. No table, migration or event. A2 changes no contract: the statement run's response is unchanged and the stored rows use the vocabulary FEAT-MAT-01 A2 already admits.

## WHERE (key files)

- `apps/api/src/waybill-matching/source-order-match.ts:15` — source order id normalizer (D2).
- `apps/api/src/waybill-matching/source-order-match.ts:43` — secondary decision (D3, D4).
- `apps/api/src/waybill-matching/source-order-match.ts:61` — rule order (D1, D4).
- `apps/api/src/waybill-matching/waybill-match.ts:60` — `source_order_id` query validation (D2).
- `apps/api/src/waybill-matching/waybill-match.service.ts:93` — secondary candidate read for one shop and account (D3).
- `apps/api/src/waybill-matching/waybill-match.service.ts:109` — order read scope on any matched shipment (D5).
- `apps/api/src/waybill-matching/statement-source-order.ts:29` — A2: line source order id (D7); `:44` ids to look up (D1, D8); `:60` per-line decision with the claim conflict (D8–D10).
- `apps/api/src/waybill-matching/statement-match.service.ts:125` — A2: secondary rule in the statement run, scope of every matched shipment (D6, D10); `:157` audit count (D10); `:224` bulk secondary read for the import account (D8).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-MAT-02-01 | A1. The waybill is unknown; the source order id (with spaces) belongs to one shipment of the account. | 200 MATCHED, rule SECONDARY_EXACT, reason null, that shipment; the read is bounded by shop and account; no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-MAT-02-02 | A1. The id fits two shipments of one order; no shipment; another case; only another account's shipment; no id given. | AMBIGUOUS + AMBIGUOUS_CANDIDATES with no shipment; NO_MATCH + NO_CANDIDATE; NO_MATCH + NO_SOURCE_ORDER_ID with rule PRIMARY_EXACT. | unit + integration |
| AC-MAT-02-03 | A1. The waybill matches, or is AMBIGUOUS, while a source order id is also given. | The primary answer stands (rule PRIMARY_EXACT); the secondary rule is not run. | unit + integration |
| AC-MAT-02-04 | A1. Empty, too long, control-character or repeated `source_order_id`. | 400 VALIDATION_ERROR on `source_order_id`, never echoing the value. | unit + integration |
| AC-MAT-02-05 | A1. A secondary match in an ungranted warehouse; another shop; a role without the permission. | 404 RESOURCE_NOT_FOUND for the scoped accountant and the other shop, MATCHED for the owner; 403 FORBIDDEN. | unit + integration |
| AC-MAT-02-06 | A2. A staged statement whose unknown-waybill lines carry: the id of one shipment of the account (padded in the file); the id of a re-shipped order (two shipments); an id in another case; the id of another account's shipment only; no id. | 201; stored per line: MATCHED SECONDARY_EXACT with that shipment; AMBIGUOUS AMBIGUOUS_CANDIDATES with no shipment; NO_MATCH NO_CANDIDATE SECONDARY_EXACT twice; NO_MATCH NO_SOURCE_ORDER_ID PRIMARY_EXACT; counts in the response; audit counts only. | unit + integration |
| AC-MAT-02-07 | A2. Lines whose waybill matches or is AMBIGUOUS also carry an id; a line's id points at a shipment another line matched by its waybill. | The primary answers stand and their ids are never looked up; the claimed shipment's line is AMBIGUOUS SECONDARY_EXACT with no shipment. | unit + integration |
| AC-MAT-02-08 | A2. A warehouse-scoped accountant's statement has a secondary match in an ungranted warehouse; a stored id the normalizer rejects. | 403 FORBIDDEN with nothing written, the owner's run stores it; 500 INTERNAL_ERROR with nothing written. | unit + integration |
| AC-MAT-02-09 | A2. The secondary read is bounded and capped. | One query per 1000 ids, bound to the shop and the import account, at most 21 rows per code; more than 20 candidates is AMBIGUOUS. | unit |
| AC-MAT-02-10 | B. Finance looks up a waybill with optional `source_order_id` on `/reconciliation/waybill-matches`, sees `SECONDARY_EXACT` match or `AMBIGUOUS_CANDIDATES` / `NO_CANDIDATE` / `NO_SOURCE_ORDER_ID` reason, handles 401/403/404 safely, and passes axe WCAG 2.1 AA. | Strict decoder validates `rule`/`status`/`reason`/`shipment` invariants; interactive lookup renders matched shipment links and safe error panels with zero axe violations. | unit (`secondary-waybill-match.test.ts`) + Playwright Chromium & AxeBuilder (`secondary-waybill-match.interactions.spec.ts`) |

## UI states

Slice B (`/reconciliation/waybill-matches`) implements carrier account UUID + waybill + optional `source_order_id` lookup, `MATCHED` (`PRIMARY_EXACT` / `SECONDARY_EXACT`) shipment summary with links to expected-fee and fee-discrepancies, `AMBIGUOUS` / `NO_MATCH` explicit reason cards, 404 scope alert, `ForbiddenPanel` (403), `SessionScreen` (401), and retryable `ErrorPanel`.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Secondary rule on the match read (this branch) | Parameter, rule, reason, contract, AC-01…05. About 110 production lines. |
| A2 — Statement lines (branch `feat/feat-mat-02-a2`) | Apply both rules to each staged FEAT-IMP-04 line and persist rule, status and reason in the FEAT-MAT-01 A2 run (D6–D10, AC-06…09). About 120 production lines. |
| B — Waybill & source-order lookup UI (`/reconciliation/waybill-matches`, this branch) | Interactive primary + secondary `source_order_id` match lookup (`AC-MAT-02-10`). |

- [x] T01 — Record D1–D5 and the A1 matrix.
- [x] T02 — Write the A1 tests; observe RED on unit rows.
- [x] T03 — Implement and regenerate the contract; unit rows GREEN.
- [x] T04 — Run the HTTP + PostgreSQL suite in the isolated gate (A1 merged, #888).
- [x] T05 — Record D6–D10 and the A2 matrix rows AC-06…09.
- [x] T06 — Implement A2 with unit rows GREEN; HTTP suite listed for CI.
- [ ] T07 — Run the A2 HTTP + PostgreSQL suite in CI.

## Constitution check

- [x] Every query filters by the session `merchant_id` and the scoped carrier account; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] Errors and logs echo no submitted value.
- [x] No money field is returned; no external call; no write.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/waybill-matching/source-order-match.unit.spec.ts src/waybill-matching/waybill-match.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-MAT-02-02 | `apps/api/src/waybill-matching/source-order-match.unit.spec.ts` | RED with the `exact.length > 1` check removed: two shipments of one order returned NO_MATCH instead of AMBIGUOUS (2 tests fail). GREEN: pass. |
| AC-MAT-02-03 | `apps/api/src/waybill-matching/source-order-match.unit.spec.ts` | RED with the primary AMBIGUOUS guard disabled: the order id resolved a primary AMBIGUOUS (4 tests fail). GREEN: pass. |
| AC-MAT-02-01…05 | `apps/api/src/waybill-matching/source-order-match.unit.spec.ts` | GREEN: 8 of 8 pass; FEAT-MAT-01 unit rows 6 of 6 still pass. |
| AC-MAT-02-06…09 (A2) | `apps/api/src/waybill-matching/statement-source-order.unit.spec.ts` | `bun test ./src/waybill-matching/statement-source-order.unit.spec.ts` from `apps/api`: GREEN 4 of 4; all waybill-matching unit files 29 of 29. |
| AC-MAT-02-06, 07 (A2) | same file | RED with the D9 claim check disabled: line 8 stored MATCHED on the parcel line 6 already claims (2 tests fail). GREEN after restore. |
| AC-MAT-02-08 (A2) | same file | RED with secondary candidates left out of the scope check: the out-of-grant secondary match was stored instead of 403. GREEN after restore. |
| AC-MAT-02-06…08 (A2) | `apps/api/src/waybill-matching/statement-source-order.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1750-statement-source-order-matching.txt` for CI. The FEAT-MAT-01 A2 HTTP suite now expects `NO_SOURCE_ORDER_ID` for its lines without an id (D10). |
| AC-MAT-02-01…05 | `apps/api/src/waybill-matching/source-order-match.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1220-source-order-matching.txt` for the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-MAT-02 --file docs/product-spec/work-items/FEAT-MAT-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/waybill-matching/source-order-match.unit.spec.ts src/waybill-matching/source-order-match.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

No index covers `shipments(merchant_id, carrier_account_id, order_code)`; one lookup scans the account's shipments of the shop, like the primary read. In A1 a secondary match does not check whether the shipment is already claimed by another statement line through its own waybill; A2 does (D9) within one statement, not across statements (FEAT-MAT-04). A2's bulk order-code read has no index either; it scans the account's shipments of the shop once per 1000 ids. The HTTP + PostgreSQL suite was not executed locally.

## Form error verification

A rejected lookup on `/reconciliation/waybill-matches` now marks the field the validation message names (carrier account, waybill or source order id) with `aria-invalid="true"`, links it to the `role="alert"` message through `aria-describedby` and moves keyboard focus to it, without sending a request. Editing that field clears the mark. Chromium passed the new empty-submit case (account first, then waybill) with the existing three cases; typecheck, targeted lint, format and the unit tests passed.

- **Waybill lookup redesign (2026-12-10).** Use the shared icon header, filter and result cards, with Vietnamese match, rule and shipment badges.
- Keep the scoped account picker, manual-entry fallback and existing query rules. Disclose account and lookup references only on request; field validation routes focus by field rather than message wording.
- Chromium coverage checks desktop and 390 px, exact and ambiguous results, optional source reference, keyboard validation, account fallback, session errors and axe. No API or permission changes.
