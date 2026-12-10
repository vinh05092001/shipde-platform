# FEAT-RATE-03 — Maker-checker approval of rate versions

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-RATE-03` |
| Feature ID | `FEAT-RATE-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 83, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Builds on `FEAT-RATE-02` A1 (rate versions, branch `feat/feat-rate-02-a1`, PASSed, not yet merged; this branch is stacked on `feat/feat-rate-02-a1`) and follows the merged `FEAT-CLP-01` A2 review pattern. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04; Slice B1, 2026-12-04; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. An approved rate version later decides that a carrier charge is wrong (BR-RATE-01); if its author could approve it, one person could make the audit call a correct charge wrong, or hide a real overcharge. |
| Allowed paths | `apps/api/src/rate-versions/**`, `apps/api/test-manifest/1030-rate-version-review.txt`, `apps/api/test-manifest/1031-rate-version-catalog-check.txt` (A2), `prisma/schema.prisma` (five RateContractVersion columns), `prisma/migrations/20261203170000_feat_rate_03_rate_version_review/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, B1: `apps/web/src/features/rate-versions/**`, `apps/web/src/app/reconciliation/rates/versions/page.tsx`, one tab entry in `apps/web/src/components/rates/RatesTabs.tsx`, the parameter type of `actionsFor` in `apps/web/src/features/settlement-policies/review-rules.ts` (widened to the three fields it reads, settlement behaviour unchanged), `apps/web/src/tests/rate-versions-*.ts` and `apps/web/e2e/rate-versions*.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | `Codex — fresh independent task` |
| Branch | `feat/feat-rate-03-b1` |
| Pull Request | A1 #849 and A2 #894 (merged); B1 pending, proposed title `[FEAT-RATE-03] Slice B1: open a rate version on the rates screen and submit, approve or reject it, with the author locked out of review` |

## Business outcome

A rate version typed by one person only becomes approved when a second person with the approve grant checks it. The author (and whoever submitted it) can never approve or reject it, so no single person can make Ship Dễ treat their own numbers as the contract. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-RATE-01](../docs/02-business/USE-CASES.md) · [SCR-RATE-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-RATE-03: maker-checker approval; author cannot approve own version. |
| [UC-RATE-01](../docs/02-business/USE-CASES.md) | Approved version is immutable; ambiguity stays explicit. |
| [BR-RATE-01/02](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Only approved effective rules can declare a charge wrong. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Author rate/policy; approve by a reviewer different from the author. |
| [FEAT-RATE-02](FEAT-RATE-02.md) | The rate version aggregate, its scope rule (D2), errors and transport (D7, D9). |
| [FEAT-CLP-01](FEAT-CLP-01.md) | Merged A2: submit, approve or reject by a different reviewer. |

## Preconditions and dependencies

`rate_contract_versions` and its create/get API come from FEAT-RATE-02 A1 (stacked base). The permissions `reconciliation:author_rate_policy` and `reconciliation:approve_rate_policy` are already in the RBAC seed (FINANCE holds approve, OWNER holds both). No new permission or role change.

## Ambiguity and clarification markers

No open `[NEEDS CLARIFICATION]` marker. Decisions taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — Lifecycle and grants.** `DRAFT -> PENDING_REVIEW` (submit, author grant) `-> APPROVED | REJECTED` (approve or reject, approve grant). No edit, withdraw or re-open route: a rejected version stays rejected and the author records a new version.
2. **D2 — Maker-checker.** The approver or rejecter must be neither `created_by` nor `submitted_by` (compared case-insensitively); otherwise 403 `SELF_REVIEW_FORBIDDEN` and nothing is written. An owner holds both grants but still cannot review a version they authored or submitted, so a one-person shop cannot approve its own rates. A CHECK constraint repeats the rule in the database as a backstop.
3. **D3 — Review columns.** `submitted_by/at`, `reviewed_by/at`, `review_note` on `rate_contract_versions`, with a CHECK fixing which are set per status (`review_note` only on REJECTED, not blank). The A1 value CHECK is recreated with the four statuses and every other A1 bound unchanged. "Blank" in the database means what it means in the API: the value holds only characters JavaScript's `String.prototype.trim()` removes (tab, line feed, vertical tab, form feed, carriage return, space, U+00A0, U+1680, U+2000–U+200A, U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF). Both CHECKs (`review_note` and `source_reference`) require at least one character outside that explicit list, so the rule does not depend on the database locale; `btrim` alone strips spaces only and let a tab-only note through (review round 2). Upgrade safety (review round 3): the recreated value CHECK is added `NOT VALID`, so a FEAT-RATE-02 row whose source reference passed `btrim` but is blank under `trim()` (for example a lone U+00A0, only possible through direct SQL because the API stores the trimmed value) does not fail the migration and is not rewritten. PostgreSQL still checks every insert and every update against it. Such a grandfathered row stays readable (GET and list are unchanged); submitting it is refused with 409 `INVALID_STATE_TRANSITION` before any write, so it stays DRAFT and the author records a new version. The review CHECK is a new constraint, not a replacement: every existing row is DRAFT with all review columns NULL, so it validates normally.
4. **D4 — Concurrency.** Each transition runs in READ COMMITTED (set explicitly): the actor grant is re-read under row locks (`lockAndAuthorizeActor`), then the version row is locked `FOR UPDATE`; a second transition on the same version waits and then reads the committed status, so it gets 409 `INVALID_STATE_TRANSITION`. The conditional update on the expected status is the backstop. A deadlock or serialization failure is 409 `CONFLICT` (retryable).
5. **D5 — Order of checks.** Shop session (403 before any read), grant (403), session validity with SessionService's inactivity rule (401 `SESSION_INVALID`, `next_action: LOGIN`), carrier-account grant and id (404, FEAT-RATE-02 D9: foreign, out-of-grant, unknown, malformed and `%FF` ids are the same 404), state (409), maker-checker (403).
6. **D6 — Bodies.** Submit and approve accept no body or `{}`; reject takes `{ reason }` only: NFC-normalised, 1–500 code points, not blank, no control characters, stored untrimmed as `review_note`. The route-scoped reader of FEAT-RATE-02 D7 now also reads the three action bodies strictly (identity-encoded UTF-8 JSON, repeated key rejected on `body`, 32 KiB); unknown keys are reported on `body`, never by name. Zero received body bytes means no body whatever the framing headers say (an empty `Transfer-Encoding: chunked` body is only the terminating chunk, review round 3), so it reaches the route's own validator; the JSON media and encoding check then applies only once a byte arrives. The same reader serves create, where an empty body is the validator's 400 on `body`.
7. **D7 — Masked audit.** One audit row per transition (`rate_version.submitted|approved|rejected`) in the same transaction: account, service, version, from/to status, `reason_present` on reject, the correlation id only when it is a UUID. The reject reason and the source reference never enter the audit.
8. **D8 — Not in A1.** Effective-range coverage between approved versions belongs to effective selection (FEAT-RATE-04, "non-overlapping approved coverage"); checking the service code against the carrier service catalog (FEAT-RATE-02 D3) is Slice A2 here, because catalog codes are per catalog revision and carrier code and need a mapping decision.
9. **D9 — Service catalog check on approval (Slice A2).** Approval looks the version's `service_code` up in the platform carrier service catalog (`carrier_services`, FEAT-CAR-01) at the live revision `CATALOG_REVISION` from `@shipde/contracts`, for the `carrier_code` of the version's carrier account (read inside the shop), exact and case-sensitive (both sides are upper-case tokens, e.g. `GHN_STANDARD`), and only an `is_active` service counts. No alias or mapping table: a code of another carrier (`GHTK_STANDARD` on a GHN account) or a generic code (`STANDARD`) is missing. Missing or inactive is 409 `SERVICE_NOT_IN_CATALOG` (not retryable), nothing is written and no audit row is added; the version stays PENDING_REVIEW so the reviewer can reject it and the author records a new version with a catalog code. The check runs after the maker-checker check (D5 order: … state 409, maker-checker 403, catalog 409), inside the same READ COMMITTED transaction after the version row lock. Create and submit do not check the catalog (FEAT-RATE-02 D3 is unchanged: drafts may hold any token); reject never checks it, so a version with a wrong code can always be closed. Only approve is affected; already APPROVED versions are not re-checked.
10. **D10 — B1 rate version tab, read side.** SCR-RATE-01 gets a third tab, "Biểu giá", at `/reconciliation/rates/versions`. No version list exists yet (FEAT-RATE-02 A2 owns the scoped list), so the tab opens one version by its id: a form takes the id (a non-UUID is refused in the browser with no request) and the page reads `GET /rates/versions/{id}`; the id is kept in the page URL (`?id=`) so a link opens the same version. The answer is decoded strictly against the closed `RateVersion` schema (all 21 keys, statuses, UUIDs, dates, timestamps, service-code token, zones as 1–5 objects); any other shape is an error, never partial data. The view shows service code, version, status, carrier account id, effective range, source reference, the number of zones, author, submitter, reviewer and reject reason; the zone and bracket table is the FEAT-RATE-02 B1 structured rules view. States: loading, not opened yet, not found (404, also for another shop or an out-of-grant account), forbidden (dedicated panel), error with retry, signed out after a 401, replaced session, success. Server messages are never shown; each failure kind has fixed Vietnamese text and the correlation id. The feature reuses the claim tab's owner-bound `sessionRequest`, state panels, date formats and status badges, and the settlement tab's `actionsFor`, `reasonProblem` and `postReview`-style request shape; no fetch or session logic is copied.
11. **D11 — B1 review actions and the self-review lock.** As FEAT-SET-01 D16: submit on a DRAFT when the role holds `reconciliation:author_rate_policy`; approve and reject on a PENDING_REVIEW when the role holds `reconciliation:approve_rate_policy` and the signed-in user is neither `created_by` nor `submitted_by` (compared case-insensitively, as D2); otherwise a fixed note says why the review is locked. The API still decides. One action at a time (every action button disabled in flight). Reject needs a reason checked in the browser by the D6 rules and sent untrimmed. Answers: 200 with a decodable version shows it at once; 403 SELF_REVIEW_FORBIDDEN, other 403, 404, 400, 409 SERVICE_NOT_IN_CATALOG (D9), 409 RATE_EXAMPLES_FAILED (FEAT-RATE-05 A2), 409 INVALID_STATE_TRANSITION or CONFLICT each have their own fixed message; a network failure, 5xx or undecodable 200 is "unknown outcome". After every other answer (404, 409, unknown outcome) the version is read again so the shown status is the stored one; 400, 403 and session answers change nothing and read nothing.
12. **D12 — B1 browser tests wait for each answer.** The stubbed interaction spec acts again only after the previous answer has rendered (FEAT-SET-01 D17).

## Author boundary

Claude authors API, data and contract within the allowed paths. No consequential product decision needs human approval beyond D1–D8, which follow the merged FEAT-CLP-01 A2 pattern.

## Slice sizing rule

| Slice | Deliverable |
|---|---|
| A1 — Submit, approve, reject (merged #849) | Review columns, three transitions, contract, AC-01…05. |
| A2 — Service catalog check (this branch) | Approval refuses a service code missing from, or inactive in, the carrier's live catalog (D9, AC-06). No migration; approve contract description only. Deferred: none for the check itself; screen B1. |
| B1 — Review actions on SCR-RATE-01 (this branch) | Rate version tab: open one version by id and submit, approve or reject it with the self-review lock (D10–D12, AC-07…09). Web only; no API, contract or migration change. Deferred: the version list and its account filter (after FEAT-RATE-02 A2), the zone and bracket view and the create form (FEAT-RATE-02 B1), carrier account names. |

## In scope

`POST /api/v1/rates/versions/{id}/submit`, `/approve`, `/reject`; five review columns and CHECKs; review fields in `RateVersion`; OpenAPI and generated types; unit and HTTP + PostgreSQL tests. B1: the SCR-RATE-01 rate version tab with the three review actions (D10–D12).

## Out of scope

Effective selection and overlap, the rate calculation, editing, withdrawing or re-opening a version, notifications. B1 leaves out the version list, the zone and bracket view, the create form and carrier account names.

## Business rules and edge cases

- Tenant from the session only; a platform session or one without a shop is 403 before any read.
- The approved rules are exactly the drafted rules: no route changes rules or header of any version.
- A reviewer limited to carrier account B gets 404 on account A's versions.
- Errors never echo submitted values or client key names.

## Constitution check

- [x] **Tenant scope**: the locked read and the update filter by session `merchant_id`; carrier-account grant applied.
- [x] **RBAC & permissions**: guards plus in-transaction recheck; maker-checker in code and in a CHECK.
- [x] **Audit & sensitive data**: structured masked audit; no reason, source text or non-UUID correlation id.
- [x] **VND integer arithmetic**: no money changes; amounts read through the FEAT-RATE-02 safe-integer reader.
- [x] **Carrier reconciliation**: not applicable, no carrier call.
- [x] **Tests at the lowest useful level, test-first where executable**: see the matrix.

## UI states

No UI in A1 or A2. B1 (`/reconciliation/rates/versions`): not opened yet (id form, local id validation), loading, not found, forbidden (dedicated panel), error with retry, signed out after a 401, replaced session, and success with the version's header, source and review trail; the review actions add in-flight (all actions disabled), the self-review note, reason validation and per-answer outcomes including unknown outcome (D10–D11).

## API, event and data impact

Additive columns and CHECKs on `rate_contract_versions`; new operations `submitRateVersion`, `approveRateVersion`, `rejectRateVersion`; `RateVersion` gains `submitted_by`, `submitted_at`, `reviewed_by`, `reviewed_at`, `review_note` and the four statuses; new schemas `RateVersionEmptyActionInput`, `RateVersionRejectInput`. No outbox event or job.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-RATE-03-01 | The author submits; a different reviewer with the approve grant approves; another rejects with a reason. | 200 PENDING_REVIEW then APPROVED with `reviewed_by`; REJECTED with `review_note`; rules unchanged; one masked audit row per step without reason or source text; `private, no-store`, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-RATE-03-02 | The author, or the submitter who did not author it, approves or rejects. | 403 SELF_REVIEW_FORBIDDEN, status unchanged; an owner who is neither may approve. | unit + integration |
| AC-RATE-03-03 | No session; approve without the approve grant; submit without the author grant; approve a DRAFT or an already reviewed version. | 401, 403 FORBIDDEN, 409 INVALID_STATE_TRANSITION; nothing written. | unit + integration |
| AC-RATE-03-04 | Another shop, a reviewer granted only another carrier account, a malformed or `%FF` id. | The same canonical 404; nothing written. | unit (path rewrite, scope) + integration |
| AC-RATE-03-06 | (Slice A2) A reviewer approves a PENDING_REVIEW version whose service code is not an active service of the account's carrier in the live catalog: a generic code, another carrier's code, or an inactive service. | 409 SERVICE_NOT_IN_CATALOG; status stays PENDING_REVIEW, no audit row; reject still works; a catalog code of the account's carrier approves. | unit + integration |
| AC-RATE-03-07 | (Slice B1) A viewer opens a version by id; a non-UUID id; answers 404, 403, 401, 5xx, a malformed body; another tab replaces the session. | The version's service, version, status, account, range, source, zone count and review trail; a non-UUID sends nothing; not found, forbidden, signed-out, error-with-retry and replaced states with a correlation id and no server message or partial data. | unit (decoder, id check) + e2e interactions |
| AC-RATE-03-08 | (Slice B1) An author submits a draft; a different user with the approve grant approves; a viewer, the author and the submitter see no review buttons. | One POST per click with all actions disabled in flight; the stored version is shown; actions follow D11 permissions, the author and the submitter see the self-review note. | unit (action rules) + e2e interactions |
| AC-RATE-03-09 | (Slice B1) A reviewer rejects with a reason; a blank, too long or control-character reason; answers 403 SELF_REVIEW_FORBIDDEN, 409 SERVICE_NOT_IN_CATALOG, 409 RATE_EXAMPLES_FAILED, 409 INVALID_STATE_TRANSITION, 404, network failure. | Invalid reasons are stopped in the browser with no request; each answer has its fixed message and correlation id; an unknown outcome says so and reads the version again. | unit (reason, outcome mapping) + e2e interactions |
| AC-RATE-03-05 | Unknown keys, a repeated key, a blank, control-character, non-string or over-500-code-point reason. | 400 VALIDATION_ERROR on `body` or `reason` without echoing values. | unit + integration |

## Task breakdown

- [x] `T01` Record D1–D8 and the matrix.
- [x] `T02` Write unit rows and observe RED per key behaviour.
- [x] `T03` Implement migration, service, routes and contract; unit rows GREEN.
- [x] `T04` [P] Write the HTTP + PostgreSQL suite (AC-01…05).
- [ ] `T05` Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] `T06` (A2) Record D9 and AC-RATE-03-06.
- [x] `T07` (A2) Catalog check on approve, unit row, supertest fixtures on catalog codes.
- [x] `T08` (B1) Record D10–D12 and AC-RATE-03-07…09.
- [x] `T09` (B1) Implement the rate version tab and review actions; unit rows GREEN.
- [ ] `T10` (B1) Run the interaction spec in CI.

## Author checklist

- [ ] Run pnpm ai:check (isolated gate) and paste its summary in the PR.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-RATE-03 --file docs/product-spec/work-items/FEAT-RATE-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm --filter @shipde/api lint
pnpm --filter @shipde/api typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/rate-versions/rate-version-review.unit.spec.ts src/rate-versions/rate-version-body-parser.unit.spec.ts src/rate-versions/rate-version-review.supertest.spec.ts
pnpm --filter @shipde/testkit exec tsx --test src/rate-version-review-migration.test.ts
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/rate-versions/rate-version-review.service.ts:117` — locked transition, maker-checker, conditional update and masked audit.
- `apps/api/src/rate-versions/rate-version-catalog.ts:21` — D9 live-catalog lookup for the account's carrier (Slice A2); called on approve only from `rate-version-review.service.ts:149`.
- `apps/api/src/rate-versions/rate-version-review-input.ts:32` — closed review bodies and reason bounds.
- `apps/api/src/rate-versions/rate-version-body-parser.ts:18` — `%FF` rewrite for action paths; `:137` review targets read strictly; `:206` zero received bytes is no body.
- `prisma/migrations/20261203170000_feat_rate_03_rate_version_review/migration.sql:1` — columns and CHECKs; `:15` NOT VALID upgrade note, `:23` and `:47` the trim()-aligned blank tests.
- `apps/web/src/features/rate-versions/rate-versions-api.ts:59` — B1 strict `RateVersion` decode, `:102` the id form's UUID check, `:112` the read and `:139` the review POST.
- `apps/web/src/features/rate-versions/review-outcome.ts:12` — B1 actions and the case-insensitive self-review lock (reuses the settlement tab's `actionsFor`), `:86` fixed outcome per answer.
- `apps/web/src/features/rate-versions/useRateVersion.ts:25` — B1 read, permissions and one-at-a-time review.
- `apps/web/src/features/rate-versions/RateVersionTab.tsx:15` — B1 id form and `?id=` link; `RateVersionView.tsx` states, `RateVersionDetail.tsx` view and buttons.
- `packages/testkit/src/rate-version-review-migration.test.ts:1` — PGlite migration test for the blank-note and blank-source CHECKs, including the upgrade over a RATE-02 row.
- `apps/api/src/rate-versions/rate-version-body-parser.unit.spec.ts:1` — raw-socket tests of the reader's framing (empty chunked body).

## Verify & RED

From `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/rate-versions/rate-version-review.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-RATE-03-02 | `rate-version-review.unit.spec.ts` self-review test | RED with the maker-checker condition disabled (approval by the author passed). GREEN: pass. |
| AC-RATE-03-04 | `rate-version-review.unit.spec.ts` path test | RED with the action suffix removed from the `%FF` rewrite pattern. GREEN: pass. |
| AC-RATE-03-01/03/05 | `rate-version-review.unit.spec.ts` | GREEN: 6 of 6 pass; FEAT-RATE-02 unit rows still 7 of 7. |
| D3, AC-RATE-03-05 | `packages/testkit/src/rate-version-review-migration.test.ts` (PGlite, all migrations) | RED on the round-1 migration: a tab-only `review_note` and a tab-only `source_reference` both passed their CHECKs. GREEN after the trim()-aligned tests: 3 of 3 pass (15 blank variants rejected for each CHECK; visible notes kept untrimmed). |
| D3 upgrade | `rate-version-review-migration.test.ts` TEST-RATE-03-MIG-04 (migrations up to RATE-02, a DRAFT with source `U&'\00A0'`, then RATE-03) | RED on round-2 head `7efb53eb`: applying RATE-03 failed with 23514 (`rate_contract_versions_values_check ... is violated by some row`). GREEN with `NOT VALID`: 4 of 4 pass; the row reads back unchanged; updating it to PENDING_REVIEW and a new blank insert are both still rejected by the CHECK. |
| D3 grandfathered submit | `rate-version-review.unit.spec.ts` grandfathered-DRAFT test | RED: submit of a DRAFT with source U+00A0 was accepted and written. GREEN: 409 INVALID_STATE_TRANSITION, nothing written; 7 of 7 pass. |
| D6 empty chunked body | `rate-version-body-parser.unit.spec.ts` | RED on `7efb53eb`: an empty chunked submit/approve got 400 (INVALID_JSON). GREEN: reaches the route with no body for JSON and non-JSON content types; a chunked `{}` still parses, a chunked non-JSON or broken body is still 400; an empty chunked create reaches the validator. 3 of 3 pass. |
| AC-RATE-03-06 (A2) | `rate-version-catalog.unit.spec.ts` | RED with the approve step's catalog flag off (a generic, other-carrier, lower-case and inactive code were all approved). GREEN: 1 of 1 pass; review unit rows still 7 of 7, FEAT-RATE-02 still 7 of 7. |
| AC-RATE-03-07 (B1) | `apps/web/src/tests/rate-versions-decode.test.ts` | `bun test` from `apps/web`: a stored version decodes; an extra or missing key, unknown status, lower-case service, non-UUID account, impossible date, bad timestamp, 0 or 6 zones, divisor out of range, unknown rounding, numeric note, empty or missing correlation id give null; only a UUID (trimmed, any case) opens a version. GREEN: 2 of 2 pass. |
| AC-RATE-03-08 (B1) | `apps/web/src/tests/rate-versions-review.test.ts` | RED with the case-insensitive compare removed: the author's id in upper case was offered approve (`actual: true, expected: false`). GREEN: pass. |
| AC-RATE-03-09 (B1) | `apps/web/src/tests/rate-versions-review.test.ts` | RED with the SERVICE_NOT_IN_CATALOG mapping removed: `actual: 'stale', expected: 'catalog'`. GREEN: every answer has its kind, reload decision, correlation id and no server message; reason rules. 3 of 3 pass; settlement tab rows still 6 of 6. |
| AC-RATE-03-07…09 (B1) | `apps/web/e2e/rate-versions.interactions.spec.ts` | Stubbed Chromium interaction spec with axe; written and type-checked, not run locally (no Playwright by rule); picked up by name in CI. |
| AC-RATE-03-01…06 | `rate-version-review.supertest.spec.ts` (A2: fixtures use catalog codes `GHN_STANDARD`/`GHN_FAST`, GHN catalog rows seeded idempotently) | Written and type-checked, not run locally (no database by rule); runs in the isolated gate via `apps/api/test-manifest/1030-rate-version-review.txt`. |

## Codex review record

| Review round | Commit | Verdict | Findings resolved |
|---|---|---|---|
| 1 | `5d13a7f2` | PASS (Claude) | — |
| 2 | `5d13a7f2` | CHANGES_REQUIRED (Codex) | P1: the review CHECK used `btrim`, which strips spaces only, so a tab-only reject note passed. Fixed: both blank tests (`review_note`, `source_reference`) now require a character outside the exact `String.prototype.trim()` set; PGlite migration test added. |
| 3 | `7efb53eb` | CHANGES_REQUIRED (Codex) | P1: the recreated value CHECK was validated on upgrade, so a RATE-02 DRAFT with source U+00A0 made the migration fail (23514). Fixed: `NOT VALID` (new writes and updates still checked, old rows readable), submit refuses such a row with 409, upgrade-path PGlite test. P1: an empty chunked submit/approve body reached `JSON.parse` and got 400 INVALID_JSON. Fixed: zero received bytes is no body for every route of the reader. |
| 4 | pending | pending | — |

## PR receipt metrics

- `elapsed READY->merge`: pending
- `repair rounds`: pending
- `gate time`: pending
- `cleanup disposition`: PENDING

## Residual limitations

- Approved versions may overlap in effective dates until FEAT-RATE-04 selects coverage; owner: FEAT-RATE-04; risk LOW because nothing computes from approved versions yet.
- The service code is checked against the carrier catalog on approval only (D9); drafts may hold any token until approval; owner: FEAT-RATE-03 A2 (this branch).
- B1 opens a version by id only: there is no version list until FEAT-RATE-02 A2, and zones are shown as a count until the FEAT-RATE-02 B1 structured rules view; carrier accounts and people are shown by id. Owner: FEAT-RATE-02 A2/B1.
- The B1 interaction spec was not executed locally (no Playwright by rule); CI runs it.
- The HTTP + PostgreSQL suite was not executed locally; the isolated gate runs it. The migration CHECKs were executed locally in PGlite.

## Form error verification

On `/reconciliation/rates/versions`, opening a version with an empty or malformed id keeps the error in a `role="alert"` message, marks the id field `aria-invalid="true"` with `aria-describedby` pointing at that message, and moves keyboard focus to the field. Editing the field clears the mark. No request is sent for a rejected id. The AC-RATE-03-07 interactions test asserts the mark and focus; typecheck, targeted lint and format passed locally, Playwright runs in hosted CI.

- The version workspace uses an icon header, shared lookup bar, white cards, a zone count and status pills.
- Keep the direct ID lookup, review actions and grants unchanged; show identifiers and lookup references under technical disclosures.
- Expand the interaction checks for hidden and revealed technical references without changing the API assertions.
