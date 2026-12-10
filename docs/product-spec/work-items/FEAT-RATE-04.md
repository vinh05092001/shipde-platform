# FEAT-RATE-04 — Select the approved rate version effective on a date

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-RATE-04` |
| Feature ID | `FEAT-RATE-04` |
| Status | `IN_PROGRESS` |
| Delivery order | 84, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Stacked on `FEAT-RATE-02` A1 (rate versions, branch `feat/feat-rate-02-a1`, PASSed, unmerged). Works with `FEAT-RATE-03` A1 (approval, unmerged) in either merge order (D6). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03); `MIMI` (Slice B effective rate lookup UI, 2026-12-06, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. Two approved versions covering one day, or a draft treated as effective, would make an audit call a correct carrier charge wrong (BR-RATE-01); a wrong time zone moves a shipment handed over near midnight onto the wrong contract. |
| Allowed paths | `apps/api/src/rate-versions/rate-effective*.ts`, the effective route and provider lines in `apps/api/src/rate-versions/rate-versions.{controller,module}.ts`, the `accountFilter` export in `rate-versions.service.ts`, `apps/api/test-manifest/1350-rate-effective-version.txt`, `prisma/migrations/20261206130000_feat_rate_04_approved_coverage/`, the PGlite extension registration in `packages/testkit/src/database.ts` (round-3 review), `apps/web/src/features/effective-rate/**`, `apps/web/src/app/reconciliation/rates/effective/page.tsx`, `apps/web/src/tests/effective-rate.test.ts`, `apps/web/e2e/effective-rate.interactions.spec.ts`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | `Codex — fresh independent task` |
| Branch | `feat/feat-rate-04-b-effective-rate-ui` |
| Pull Request | pending, proposed title `[FEAT-RATE-04] Slice B: effective approved rate version lookup UI (/reconciliation/rates/effective)` |

## Business outcome

Expected-freight calculation (FEAT-RATE-05, FEAT-AUD-01) and the rate screen can ask which approved contract rate version of a carrier account and service applies on a given day, and get exactly one answer or an explicit "uncovered". The database guarantees that approved versions of one account and service never overlap, so the answer never depends on query order. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-RATE-01](../docs/02-business/USE-CASES.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-RATE-04: date basis and non-overlapping approved coverage. |
| [BR-RATE-01/02](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Only approved effective rules can declare a charge wrong; otherwise suspected or data-incomplete. |
| [DEC-004](../docs/00-control/BASELINE-AND-DECISIONS.md) | Store the rate version used for an expected charge. |
| [FEAT-RATE-02](FEAT-RATE-02.md) | Version aggregate, inclusive `effective_from`/`effective_to`, scope rule D2, transport D7, 404 rule D9. |
| FEAT-RATE-03 (branch `feat/feat-rate-03-a1`, unmerged) | Lifecycle `DRAFT → PENDING_REVIEW → APPROVED/REJECTED`; its D8 leaves overlap to this item. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | View contract rates. |

## Preconditions and dependencies

Base: local `feat/feat-rate-02-a1` at `03822186` (origin/main has no rate version tables). Approval routes come from FEAT-RATE-03; until it merges, no route sets `APPROVED`, so in production every date reads UNCOVERED, which is the safe answer (BR-RATE-02).

## Ambiguity and clarification markers

No open `[NEEDS CLARIFICATION]` marker. Decisions taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — Only APPROVED is effective.** Draft, pending and rejected versions are never selected, whatever their range.
2. **D2 — Date basis.** Coverage is decided on one calendar date: either `date` (`YYYY-MM-DD`, the caller's business date such as the handover date) or `at` (strict RFC 3339 instant with offset), whose calendar date in Vietnam (fixed UTC+07:00, no daylight saving) is used, so `2027-06-30T17:00:00Z` is 2027-07-01. Exactly one is required. Ranges are inclusive at both ends; a null `effective_to` is open-ended (FEAT-RATE-02). Impossible dates, hour 24, second 60 and years before 1970 are rejected, never normalized; so is a valid `at` whose Vietnam date falls outside 1970-01-01..9999-12-31 (`9999-12-31T17:00:00Z` would be year 10000), so `date` is always `YYYY-MM-DD` (round-1 review).
3. **D3 — Strict query.** Keys `carrier_account_id`, `service_code`, `date`, `at` only; an unknown key is 400 `UNKNOWN_FIELD` on `query` (its name is never echoed); a repeated or bracketed key is 400 on that field, both as the array/object an extended parser builds and as the literal key (`date[]`, `at[0]`) Express's default simple parser keeps (round-1 review); both bases is 400 `CONFLICTING_DATE_BASIS` on `at`; none is 400 `REQUIRED` on `date`.
4. **D4 — Non-overlapping approved coverage in the database.** An exclusion constraint (`btree_gist`) forbids two `APPROVED` rows of one `(merchant, account, service)` whose `daterange(from, to, '[]')` overlap. It holds under every isolation level and against concurrent approvals (the later commit fails with SQLSTATE 23P01). If two covering rows were ever read, the read fails closed with a non-retryable 500 instead of picking one.
5. **D5 — Order of checks and reads.** Shop session (403 before any read), then in one RepeatableRead transaction with plain reads (read-only, no locks): session validity with SessionService's rule (401 `SESSION_INVALID`, `next_action: LOGIN`), view grant (403), query validation (400), carrier account grant and tenant (404, the FEAT-RATE-02 D9 rule: foreign, out-of-grant and unknown accounts are the same 404), then the coverage read.
6. **D6 — Status vocabulary.** The migration recreates the FEAT-RATE-02 value CHECK with the four FEAT-RATE-03 statuses and exactly FEAT-RATE-03's body, so either migration order ends with the same constraint (including its trim()-equivalent `source_reference` test and `NOT VALID`, round-2 review). FEAT-RATE-03's review CHECK still governs review columns once merged.
7. **D7 — Route and response.** `GET /api/v1/rates/versions/effective`, declared before `/{id}`; the FEAT-RATE-02 reader drains any body. Answer 200 `{carrier_account_id, service_code, date, basis, coverage: COVERED|UNCOVERED, version: {id, version, effective_from, effective_to} | null}`; the rules themselves come from `GET /rates/versions/{id}`. Uncovered is not an error (data-incomplete, BR-RATE-02). `res.end` with `Cache-Control: private, no-store` (no ETag, no 304).

## Author boundary

Claude authors API, data and contract within the allowed paths. No consequential product decision needs human approval beyond D1–D7.

## Slice sizing rule

| Slice | Deliverable |
|---|---|
| A1 — Effective selection (this branch) | Exclusion constraint, effective read, contract, AC-01…05. |
| A2 — Approval conflict answer | Map an overlapping approval (23P01) in FEAT-RATE-03's approve to 409 `COVERAGE_OVERLAP` naming no other version, once both are merged. |
| B1 — Effective lookup on SCR-RATE-01 (`/reconciliation/rates/effective`, this branch) | Query `GET /rates/versions/effective` by `carrier_account_id`, `service_code`, and either `date` (`YYYY-MM-DD`) or `at` (RFC 3339 instant evaluated in UTC+07:00), render `COVERED` version metadata or `UNCOVERED` gap status, strict client-side validation + response decoding, and 401/403/404/400/500 state panels (`AC-RATE-04-06`). |

## In scope

`GET /api/v1/rates/versions/effective`, the exclusion constraint and status CHECK, OpenAPI and generated types, unit and HTTP + PostgreSQL tests.

## Out of scope

Approval routes, the rate calculation, zone resolution, a coverage timeline or gap list, and the screen.

## Business rules and edge cases

- Tenant from the session only; a platform session or one without a shop is 403 before any read.
- Versions of other services, accounts or shops never cover the date.
- An approved version ending 2027-06-30 covers that whole Vietnam day; the next version may start 2027-07-01.
- Errors never echo submitted values or parameter names.

## Constitution check

- [x] **Tenant scope**: every read filters by the session `merchant_id`; the constraint keys on `merchant_id`.
- [x] **RBAC & permissions**: guards plus in-transaction recheck; cross-tenant and cross-grant negative tests.
- [x] **Audit & sensitive data**: read-only, no audit row; no value echoed.
- [x] **VND integer arithmetic**: not applicable, no amounts returned.
- [x] **Carrier reconciliation**: not applicable, no carrier call.
- [x] **Tests at the lowest useful level, test-first where executable**: see the matrix.

## UI states

Slice B (`/reconciliation/rates/effective`) renders:
- Session check via `SessionScreen` (redirects/signs out on 401 `SESSION_INVALID`).
- Query form for `carrier_account_id`, `service_code`, basis switcher (`date` vs `at` instant in UTC+07:00), and validation feedback before hitting the API.
- `COVERED` result card with version number, version UUID, effective range (`effective_from`–`effective_to` or open-ended), basis (`DATE` / `INSTANT_VN`), resolved Vietnam date, and correlation ID.
- `UNCOVERED` coverage-gap state (data-incomplete per BR-RATE-02, not an error) showing the resolved Vietnam date and basis.
- Explicit error states: 400 validation details, 403 `ForbiddenPanel`, 404 account-not-found alert, and 500/network `ErrorPanel` with retry.

## API, event and data impact

New operation `getEffectiveRateVersion` and schemas `RateEffectiveVersion*`. Migration: `CREATE EXTENSION IF NOT EXISTS btree_gist` (trusted contrib extension), the recreated value CHECK and the exclusion constraint `rate_contract_versions_approved_coverage_excl`. No new table, outbox event or job; no change to an existing operation.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-RATE-04-01 | Drafts only, then two approved consecutive versions (one open-ended) and an overlapping draft; dates at both ends, after, before and for another service. | Drafts never selected (UNCOVERED); each date returns the one approved version whose inclusive range holds it; before the first and other services are UNCOVERED; `private, no-store`, no ETag. | unit (query shape) + integration, HTTP + PostgreSQL |
| AC-RATE-04-02 | `at` one second before and at 17:00 UTC on a range boundary; impossible dates and instants. | Decided on the Vietnam date (`INSTANT_VN`); invalid values 400 by field, never normalized. | unit table + integration |
| AC-RATE-04-03 | Unknown, missing, repeated or conflicting query keys. | 400 VALIDATION_ERROR on the documented field and code without echoing values or key names. | unit table |
| AC-RATE-04-04 | Approving a version whose range overlaps an approved one; two covering rows read. | The database refuses the approval and the version stays DRAFT; a double read fails closed 500 non-retryable. | unit + integration, PostgreSQL |
| AC-RATE-04-05 | No session; no view grant with a bad query; another shop; an account outside the caller's grant; unknown account; a GET body. | 401; 403 before query validation; the same 404; the granted account reads 200; the body is drained. | unit (order) + integration, HTTP |
| AC-RATE-04-06 | Slice B UI on `/reconciliation/rates/effective`: look up by `date` (`COVERED` & `UNCOVERED`) and `at` (`INSTANT_VN`), reject invalid/unknown-key responses, handle 400/403/404/401/500 states, and pass axe WCAG 2.1 AA checks. | Strict API decoder + interactive lookup form render covered version details, uncovered gap notice, and error/session states cleanly with zero axe violations. | unit (`effective-rate.test.ts`) + Playwright Chromium & AxeBuilder (`effective-rate.interactions.spec.ts`) |

## Task breakdown

- [x] `T01` Record D1–D7 and the matrix.
- [x] `T02` Write unit rows and observe RED per key behaviour.
- [x] `T03` Implement selection, migration and contract; unit rows GREEN.
- [x] `T04` [P] Write the HTTP + PostgreSQL suite (AC-01, 02, 04, 05).
- [ ] `T05` Run the HTTP + PostgreSQL suite in the isolated gate.

## Author checklist

- [ ] Run pnpm ai:check (isolated gate) and paste its summary in the PR.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-RATE-04 --file docs/product-spec/work-items/FEAT-RATE-04.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm --filter @shipde/api typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/rate-versions/rate-effective.unit.spec.ts src/rate-versions/rate-effective.supertest.spec.ts
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/rate-versions/rate-effective.service.ts:54` — ordered checks and the coverage read.
- `apps/api/src/rate-versions/rate-effective-input.ts:59` — Vietnam date of an instant; `:79` strict query.
- `prisma/migrations/20261206130000_feat_rate_04_approved_coverage/migration.sql:1` — extension, CHECK and exclusion constraint.

## Verify & RED

From `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/rate-versions/rate-effective.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-RATE-04-01 | `rate-effective.unit.spec.ts` query-shape test | RED with the `status: APPROVED` filter removed. GREEN: pass. |
| AC-RATE-04-02 | `rate-effective.unit.spec.ts` date-basis test | RED with the +07:00 shift removed (17:00 UTC stays on the UTC date). GREEN: pass. |
| AC-RATE-04-04 | `rate-effective.unit.spec.ts` fail-closed test | RED with the two-row check removed. GREEN: pass. |
| AC-RATE-04-05 | `rate-effective.unit.spec.ts` order test | RED with query validation moved before the grant check (400 instead of 403). GREEN: pass. |
| AC-RATE-04-02 (round 1) | `rate-effective.unit.spec.ts` impossible-instants test | RED on the pre-fix head: `vietnamDateOf('9999-12-31T17:00:00Z')` returned `+010000-01`. GREEN after the 1970..9999 range check on the Vietnam date. |
| AC-RATE-04-03 (round 1) | `rate-effective.unit.spec.ts` strict-query table | RED on the pre-fix head: `{'date[]': '2027-01-01'}` gave `UNKNOWN_FIELD` on `query`. GREEN: 400 `INVALID_VALUE` on `date`. Supertest adds `date%5B%5D=` and the year-10000 `at` through the real parser (Express 5.2.1, `query parser` = `simple`). |
| AC-RATE-04-01…05 | `rate-effective.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule); runs in the isolated gate via `apps/api/test-manifest/1350-rate-effective-version.txt`. |

## Codex review record

| Review round | Commit | Verdict | Findings resolved |
|---|---|---|---|
| 1 | `9c42972e` | CHANGES_REQUIRED (Codex) | P1 year-10000 `at` gave `+010000-01` → Vietnam date limited to 1970..9999; P1 literal bracketed key reported on `query` → reported on its field. |
| 2 | `68f8c672` / merge `3b5a3ad0` | CHANGES_REQUIRED (Codex mq2) | P1 the recreated value CHECK used `btrim` while FEAT-RATE-03 uses a trim()-equivalent bracket and `NOT VALID`, so applying this migration after RATE-03 let a U+00A0-only source reference in → the CHECK now copies RATE-03's predicate and `NOT VALID` exactly (D6). |
| 3 | `c2194fb8` | CHANGES_REQUIRED (Codex mq3) | P1 `TEST_DB=local` (PGlite) had no `btree_gist`, so a fresh local test database failed at this migration → the testkit registers PGlite's bundled `btree_gist` extension. RED/GREEN under Bun with PGlite 0.3.16: the extension + exclusion constraint fail with `extension "btree_gist" is not available` without it, succeed with it. |
| 4 | pending | pending | — |

## PR receipt metrics

- `elapsed READY->merge`: pending
- `repair rounds`: pending
- `gate time`: pending
- `cleanup disposition`: PENDING

## Residual limitations

- Until FEAT-RATE-03 merges no version can become APPROVED through the API, so every date reads UNCOVERED; owner: FEAT-RATE-03; risk LOW (data-incomplete is the safe answer).
- FEAT-RATE-03's approve answers an overlapping approval with its generic 500 until Slice A2 maps 23P01 to 409; owner: this item A2; risk LOW, nothing is written.
- The HTTP + PostgreSQL suite and the migration (including `btree_gist`) were not executed locally; the isolated gate runs them.

## Form error verification

When the effective rate lookup rejects the form before sending, the first rejected field (carrier account, service code, business date or RFC 3339 instant) now carries `aria-invalid="true"` and `aria-describedby` pointing at the error, which keeps `role="alert"`, and keyboard focus moves to that field. Editing the field clears the mark. A new interactions test submits an empty account and asserts the mark, the description link, the focus and the cleared mark after typing; typecheck, targeted lint and format passed locally.
### Effective rate lookup design follow-up
- Use the shared header, filter form, coverage badge, cards and recovery states.
- Preserve exact requests, validation focus and date conversion; disclose technical references on demand.
