# FEAT-MAT-01 — Match a carrier waybill to exactly one shipment of the same carrier account

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-MAT-01` |
| Feature ID | `FEAT-MAT-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 94, S08, Matching and audit |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`reconciliation:run_review_audit`), the carrier-account read rule (`FEAT-CAR-02`), the order read scope rule (`FEAT-SRC-01`), the non-locking in-snapshot actor reader (`FEAT-TRK-04`) and the foundation `shipments` and `carrier_accounts` tables. Statement lines (`FEAT-IMP-04`) are not on main and are not used by A1. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A wrong match attaches one carrier's charge or COD to another parcel; a match across accounts or shops leaks or corrupts settlement data. A1 is read-only: no write, no carrier call. |
| Allowed paths | `apps/api/src/waybill-matching/**`, one import line in `apps/api/src/app.module.ts`, the body guard registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/890-waybill-matching.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-mat-01-a1-primary-exact-match` |
| Implementation checkout | `.worktrees/mat01` from main `89fca20e`. |
| Pull Request | Pending. Proposed title `[FEAT-MAT-01] Slice A1: match a waybill to exactly one shipment of the same carrier account`. |

## Business outcome

Finance staff reconciling a carrier statement need each carrier line tied to the right parcel. The primary rule is the strictest one: the same carrier account and the same waybill after normalization. Ship Dễ answers MATCHED with the one shipment, NO_MATCH, or AMBIGUOUS when two shipments of the account normalize to the same code, and never guesses. Later slices apply this rule to every staged statement line. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [Glossary, Waybill](../docs/00-control/GLOSSARY.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-MAT-01 Primary exact match: carrier account + normalized waybill. FEAT-MAT-02 (source order id), FEAT-MAT-03 (manual queue) and FEAT-MAT-04 (processing status) follow. |
| [Glossary](../docs/00-control/GLOSSARY.md) | A waybill is a carrier-issued code scoped by carrier account. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | `Shipment.normalized_waybill` is unique with the carrier account. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-AUD-03: one waybill has exactly one processing status; BR-BIL-01 uniqueness key tenant + carrier account + waybill. |
| [State machines, Processing status](../docs/02-business/STATE-MACHINES.md) | MATCHED, SOURCE_ONLY, CARRIER_ONLY, AMBIGUOUS, DATA_INCOMPLETE, owned by FEAT-MAT-04. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Run/review audit": Owner and Finance full; maps to `reconciliation:run_review_audit` (OWNER, ACCOUNTANT, FINANCE). |
| [Vertical slice plan, Slice 8](../docs/07-ai-build/VERTICAL-SLICE-PLAN.md) | Exact matching/manual queue. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | Session-derived tenant, canonical error envelope with `meta.correlation_id`. |

## Preconditions and dependencies

`shipments` (with `carrier_account_id` and `tracking_code`) and `carrier_accounts` exist on main. FEAT-IMP-01 (raw statement files) is merged; FEAT-IMP-04 (staged statement lines with a normalized waybill) is in review on its own branch and is not touched or required. No table and no migration are added.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is the rule as a read.** `GET /api/v1/waybill-matches?carrier_account_id=…&waybill=…` decides one waybill against the shipments of one carrier account. Running the rule over staged statement lines and storing results needs FEAT-IMP-04 and is Slice A2.
2. **D2 — Normalization version 1.** Drop surrounding whitespace (every character `String.prototype.trim` drops: tab, line feed, vertical tab, form feed, carriage return, space, no-break space, the Unicode space separators, line and paragraph separators, BOM), upper-case ASCII letters; nothing inside the code is removed or rewritten. A waybill is 1–64 characters of `A–Z a–z 0–9 . _ / -` starting with a letter or digit after trimming (the OpenAPI parameter therefore carries no `maxLength` on the submitted value), the same shape and rule FEAT-IMP-04 applies to statement waybills. The response states `normalization_version: 1`.
3. **D3 — Input.** Exactly one `carrier_account_id` (UUID) and one `waybill`. Missing, malformed, repeated (array) or unknown parameters give 400 `VALIDATION_ERROR` whose field errors name only the field and a code, never the submitted value. The pairs are read from the raw request target (`URLSearchParams` over `req.originalUrl`), not from Express's parsed `req.query`, whose parser stops at 1000 parameters and would silently drop a later unknown or repeated key.
4. **D4 — Decision.** Candidates are the shop's shipments of that account whose stored code, trimmed by the database of the same character set as D2 (`btrim(tracking_code, WAYBILL_TRIM_CHARS)`) and upper-cased under the C collation (ASCII letters only), equals the normalized waybill, so the read is a superset of v1 and never hides a twin; each candidate is re-checked with the same normalizer in code, so database case rules can never widen a match. One exact candidate is MATCHED; none is NO_MATCH; two or more is AMBIGUOUS with no shipment. At most 20 candidates are read; a 21st makes the answer AMBIGUOUS. No fuzzy, prefix, cross-account or cross-carrier fallback exists.
5. **D5 — Permission and session.** `reconciliation:run_review_audit` (no new permission). `SessionGuard` and `PermissionsGuard` run first, then a shop session is required before any parameter is read. The service re-reads session validity, user, role and permissions with ordinary reads (`readTrackingActor`) in one RepeatableRead snapshot (`inScopeSnapshot`, retried on serialization failure); a session that ended in between gets 401 `SESSION_INVALID` with `next_action: LOGIN`. No `FOR UPDATE` on a read.
6. **D6 — Scope.** The account must pass the merged carrier-account read rule (`accountScope`: Owner unscoped; others need the account and its warehouse in their grants). Foreign, missing and out-of-scope accounts give the same 404 `RESOURCE_NOT_FOUND`. A MATCHED shipment must also pass the merged order read rule on its own branch and warehouse (`orderScopes`, `orderOrigin`, `orderInScope`), else the same 404. AMBIGUOUS and NO_MATCH name no shipment. No audit row is written for this read: it returns no Restricted data and has no write path.
7. **D7 — Errors and caching.** The merged `/orders` catch-all filter (`OrderErrorFilter`) rebuilds canonical payloads, maps other errors by status and logs only the error class. Responses are written with `res.end` and `Cache-Control: private, no-store`, so no ETag or 304 exists. A GET carrying a body (any transfer coding or a non-zero decimal Content-Length) is answered 400 by a route-scoped guard in `applyBodyParsers` before the global JSON parser, without reading it.

## Author boundary and scope

In scope: `GET /api/v1/waybill-matches`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Out of scope: matching statement lines and persisting results (A2, after FEAT-IMP-04), secondary match by source order id (FEAT-MAT-02), manual queue (FEAT-MAT-03), processing status (FEAT-MAT-04), carrier alias handling of the account (the account id fixes the carrier), an expression index for bulk matching (A2), any screen.

## Business rules and edge cases

- The tenant comes only from the session; the account id is looked up only inside the session shop.
- The same waybill on another account of the same shop, or in another shop, is never a candidate.
- A stored code with different case or surrounding whitespace (spaces, tabs, line breaks, no-break spaces) still matches; two such codes in one account are AMBIGUOUS.

## API, event and data impact

New operation `matchWaybill` with schemas `WaybillMatch` and `WaybillMatchResponse`; generated types exported from `@shipde/contracts`. No table, migration, event or change to another operation.

## WHERE (key files)

- `apps/api/src/waybill-matching/waybill-match.ts:14` — D2 trim set shared with the SQL; `:22` normalizer v1 (D2).
- `apps/api/src/waybill-matching/waybill-match.ts:33` — raw query pairs (no 1000-parameter cut); `:61` query validation (D3).
- `apps/api/src/waybill-matching/waybill-match.ts:89` — exact decision (D4).
- `apps/api/src/waybill-matching/waybill-match.service.ts:55` — snapshot, live actor and account scope (D5, D6).
- `apps/api/src/waybill-matching/waybill-match.service.ts:84` — candidate read for one shop and account (D2 trim set, C-collation upper).
- `apps/api/src/waybill-matching/waybill-match.service.ts:97` — order read scope on the matched shipment.
- `apps/api/src/waybill-matching/waybill-match.controller.ts:27` — route, guards, permission, no-ETag response (D7).
- `apps/api/src/waybill-matching/waybill-match-body-guard.ts:25` — GET-with-body guard (D7).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-MAT-01-01 | A1. A waybill typed in lower case with spaces for a shipment of the account. | 200 MATCHED with that shipment, normalized waybill, normalization version 1, rule PRIMARY_EXACT; no-store, no ETag, meta.correlation_id. | unit + integration, HTTP + PostgreSQL |
| AC-MAT-01-02 | A1. No shipment has the code; two shipments of the account normalize to it; the candidate read is capped. | NO_MATCH with no shipment; AMBIGUOUS with no shipment. | unit + integration |
| AC-MAT-01-03 | A1. The same code exists on another account of the shop and in another shop. | Only the requested account's shipment is a candidate; another shop's account is 404; the other shop reads its own. | unit + integration |
| AC-MAT-01-04 | A1. Missing, malformed, repeated or unknown parameters; a body on the GET. | 400 VALIDATION_ERROR naming fields only, never echoing the value; body refused with NOT_ALLOWED. | unit + integration |
| AC-MAT-01-05 | A1. A warehouse-scoped accountant matches a shipment of a warehouse outside the grant. | 404 RESOURCE_NOT_FOUND; the same lookup in scope is MATCHED; the owner sees it. | unit + integration |
| AC-MAT-01-06 | A1. No session, a role without the permission (also with bad parameters), a revoked session. | 401 UNAUTHENTICATED, 403 FORBIDDEN before validation, 401 SESSION_INVALID with next_action LOGIN; all with meta.correlation_id and no-store. | integration |

## UI states

No UI in A1. The reconciliation screens consume the A2 results.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Exact rule as a read (this branch) | Normalizer v1, decision, scoped read, contract, AC-01…06. About 300 production lines. |
| A2 — Statement line matching | Apply the rule to FEAT-IMP-04 staged lines, persist one result per line with rule and normalization version, expression index. |
| B — Screen | Match results on the reconciliation screens. |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] No audit row and no log line carries a submitted value; errors echo nothing.
- [x] No money field is returned; no external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/waybill-matching/waybill-match.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-MAT-01-02 | `apps/api/src/waybill-matching/waybill-match.unit.spec.ts` | RED with the `exact.length > 1` check removed: two codes normalizing alike returned MATCHED. GREEN: pass. |
| AC-MAT-01-05 | `apps/api/src/waybill-matching/waybill-match.unit.spec.ts` | RED with the `orderInScope` check disabled: a shipment of an ungranted warehouse was returned instead of 404. GREEN: pass. |
| AC-MAT-01-01…05 | `apps/api/src/waybill-matching/waybill-match.unit.spec.ts` | GREEN: 6 of 6 pass. |
| AC-MAT-01-02 (round 1 P1) | temporary `bun:test` harness outside the repo that runs `WaybillMatchService` with a `$queryRaw` stub emulating PostgreSQL `btrim`/`upper` over stored rows (the repo spec does not load under Bun) | RED at `7a647788`: stored `GHN1` wrapped in tabs plus `GHN1` answered MATCHED (bare `btrim` strips spaces only). GREEN after the fix: AMBIGUOUS for tab, LF, CRLF, NBSP, U+3000, BOM and U+2028 padding; a lone padded code is MATCHED. |
| AC-MAT-01-01 (round 1 P1) | same harness; new unit test `the SQL trim set is exactly what normalization v1 strips` | RED: `WAYBILL_TRIM_CHARS` did not exist. GREEN: the set equals every code point `String.prototype.trim` strips (scan of U+0000–U+10FFFF). |
| AC-MAT-01-04 (round 1 P1) | same harness reading `openapi.yaml` | RED: the `waybill` parameter schema had `maxLength: 64` on the raw value. GREEN: no raw `maxLength`; the description states the limit applies after trimming. |
| AC-MAT-01-02 (round 1 P1) | `apps/api/src/waybill-matching/waybill-match.supertest.spec.ts` | Adds a tab/newline-wrapped twin that must be AMBIGUOUS; runs in CI with PostgreSQL. |
| AC-MAT-01-04 (round 2 P1) | temporary `bun:test` harness outside the repo (qs 6.17 parse vs `rawQuery`); new unit test `a key past the 1000th pair is still refused`; supertest row `waybill=ABC` + 1000 `&` + `unknown=1` (CI) | RED at `0a6fbf9b`: the Express-parsed query of that URL has no `unknown` key and `matchQuery` accepts it (200). GREEN: `rawQuery` keeps `unknown=1` and `matchQuery` refuses it with `query:UNKNOWN_FIELD`; a repeated `waybill` stays an array (INVALID_FORMAT); `+` still decodes to a space. |
| AC-MAT-01-01…06 | `apps/api/src/waybill-matching/waybill-match.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/890-waybill-matching.txt` for the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-MAT-01 --file docs/product-spec/work-items/FEAT-MAT-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/waybill-matching/waybill-match.unit.spec.ts src/waybill-matching/waybill-match.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Round 1 (Codex, head `7a647788`): CHANGES_REQUIRED. P1 candidate SQL used a bare `btrim` (spaces only) so a tab-wrapped twin was hidden and AMBIGUOUS became MATCHED — fixed by trimming the D2 set (`WAYBILL_TRIM_CHARS`) in SQL with `upper(... COLLATE "C")`, app-side re-check unchanged. P1 OpenAPI `maxLength: 64` on the raw query value rejected a valid padded waybill — removed; the description states the post-trim limit; `openapi.ts` regenerated.
- Round 2 (Codex, head `0a6fbf9b`): CHANGES_REQUIRED. P1 the controller validated Express's parsed `req.query`, whose parser stops at 1000 parameters, so `waybill=ABC` + 1000 `&` + `unknown=1` dropped `unknown=1` and returned 200 — fixed: the controller validates `rawQuery(req.originalUrl)` (`URLSearchParams`, no key limit, repeated keys kept as arrays) instead of `@Query()`; unit and supertest cases added.
- Round 3 (`200cc73e`): CHANGES_REQUIRED — P1 `??carrier_account_id=…` returned 200: `URLSearchParams` strips one leading `?`, so the literal key `?carrier_account_id` was read as `carrier_account_id` — fixed: the query is parsed as `&` + the raw query, so nothing is stripped and the key is refused as unknown (bun RED/GREEN on the parse; unit case added).
- Round 4: pending.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

Candidates are found with an expression over `tracking_code` that no index covers; one lookup scans the account's shipments of the shop. Bulk matching in A2 adds an index. The HTTP + PostgreSQL suite was not executed locally.
