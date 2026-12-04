# FEAT-SET-01 — Record a sourced settlement policy per carrier account

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SET-01` |
| Feature ID | `FEAT-SET-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 86, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`) and carrier accounts (`FEAT-CAR-02`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-02; Slice A2, 2026-12-03; Slice A3, 2026-12-04; Slice B1, 2026-12-04; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A wrong batch schedule or transfer lag later flags paid COD as missing or hides a missing transfer; a leaked policy exposes negotiated contract terms of another shop. |
| Allowed paths | `apps/api/src/settlement-policies/**`, one import and one module line in `apps/api/src/app.module.ts`, test registration in `apps/api/package.json`, one reader registration in `apps/api/src/body-parsers.ts`, the exported `isSessionExpired` helper in `apps/api/src/session/session.service.ts` (no behaviour change), `prisma/schema.prisma` (one model and one CarrierAccount relation line), `prisma/migrations/20261203140200_feat_set_01_settlement_policies/`, A2: five review columns on the same model and `prisma/migrations/20261204201500_feat_set_01_settlement_policy_review/`, the test manifest `apps/api/test-manifest/1640-settlement-policy-review.txt`, A3: `apps/api/src/settlement-policies/effective-settlement-policy*.ts` and the test manifest `apps/api/test-manifest/1645-effective-settlement-policy.txt`, B1: `apps/web/src/features/settlement-policies/**`, `apps/web/src/app/reconciliation/rates/settlement/page.tsx`, the rates tab bar `apps/web/src/components/rates/RatesTabs.tsx` (also placed on the claim policy page), the `permission` argument of `loadAuthorAccess` and the exported date checks in `apps/web/src/features/claim-policies/` (claim behaviour unchanged), `apps/web/src/tests/settlement-policies-*.test.ts` and `apps/web/e2e/settlement-policies*.ts`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-set-01-b` |
| Implementation checkout | `.worktrees/set01b`, from main `4a198983`. |
| Pull Request | A1 #730, A2 #866 and A3 #899 (merged). B1 pending, proposed title `[FEAT-SET-01] Slice B1: see settlement policy versions per carrier account and submit, approve or reject them on the rates screen`. |

## Business outcome

A shop's finance team can record, for each connected carrier account, when delivered COD becomes eligible for settlement, on which weekdays and at what time the carrier closes a batch, which days are holidays and how many business days the carrier takes to transfer. Each change is a new numbered version with its contract source, so the later missing-statement check can name the exact policy version behind each predicted milestone. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-RATE-01 Rate and policy](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SET-01: eligibility, batch schedule, holidays and transfer lag. FEAT-SET-02 owns threshold and carry-forward. |
| [Glossary](../docs/00-control/GLOSSARY.md) | Settlement policy = eligibility, batch, threshold and COD transfer rules. |
| [Business rules, missing statement classification](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Milestones A (eligibility), B (next batch close) and C (carrier transfer) are predicted from the settlement policy; an incalculable milestone is DATA_INCOMPLETE. |
| [PR-05 Audit a settlement](../docs/02-business/END-TO-END-PROCESSES.md) | Step 6: select effective rate/settlement rules. Delivered shipments enter settlement eligibility. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Author rate/policy; approve rate/settlement/claim policy by a reviewer different from the author (DEC-013). |
| [Domain model](../docs/04-data/DOMAIN-MODEL-ERD.md) | `SettlementPolicyVersion`; one carrier account settles zero or more settlement policy versions. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/policies` resource group, session-derived tenant, page pagination, canonical errors. |

## Preconditions and dependencies

No settlement policy storage exists on main. The legacy inventory notes a hardcoded 3-day COD payout SLA in the old prototype; it is not on this API path and is not reused. Concurrent writers own claim policy (FEAT-CLP-01) and rate contracts (FEAT-RATE-01) in their own modules; this item follows the same patterns but adds its own module and table and imports none of their unmerged code.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-02 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is draft authoring only.** A1 creates, lists and reads DRAFT versions. Review/approval by a different user, effective-version selection and milestone prediction are later slices. A draft never feeds milestone A–C, so no missing-COD classification can rest on an unapproved policy.
2. **D2 — Per carrier account, version under an account lock.** The ERD hangs the policy on a carrier account, and settlement terms differ between accounts of the same carrier. Versions are numbered per shop and carrier account from 1. The create first reads the carrier account inside the session `merchant_id` and the caller's grants with a plain read, so an id outside them is denied without taking or waiting on a lock; only then is the account row locked (`FOR NO KEY UPDATE`), which serialises numbering and is narrower than a shop-row lock. Under RepeatableRead a row changed since the grant read fails the lock with a serialization error (503), so the grant decision holds for the locked row. The create runs in the D5 RepeatableRead snapshot, so a create that waited on the lock can still see an old version number; the unique index catches it, the create is retried once in a fresh snapshot, and only a second collision returns 409 CONFLICT (retryable). A composite foreign key `(merchant_id, carrier_account_id)` keeps the row inside the account's tenant at database level.
3. **D3 — Policy shape.** Eligibility is whole calendar days after delivery (0–90). The batch schedule is a set of ISO weekdays (1 = Monday, 1–7 entries) plus one cutoff time `HH:MM` in Asia/Ho_Chi_Minh. Transfer lag is whole business days after batch close (0–30). Holidays are up to 60 distinct dates stored on the version. Weekday and holiday lists are stored sorted; duplicates are rejected, not merged. A business day is Monday–Friday and not a listed holiday; a listed holiday also closes no batch. That rule is recorded now and applied by the milestone slice.
4. **D4 — Threshold and carry-forward stay out.** Minimum remittance threshold and opening carry (`opening_carry_vnd`) belong to FEAT-SET-02 (register row 87), so A1 stores no money values.
5. **D5 — Permissions and carrier-account scope.** Reading uses `reconciliation:view_contract_rates`; creating a draft uses `reconciliation:author_rate_policy`. No new permission and no role change. Platform sessions without a shop are denied. Changed in review round 2: the RBAC matrix evaluates permissions within tenant, branch, warehouse and carrier-account scope, so a policy is visible and writable only for carrier accounts inside the caller's grants. The grant filter is the merged FEAT-CAR-02 `accountScope`: an owner without a custom role sees every account; everyone else sees accounts in `carrier_account_scopes` (or `*`) and within `warehouse_scopes`/`store_scopes`. Permission, tenant and grants are read in one RepeatableRead transaction; the guard check is only a first filter. The create uses `RbacService.lockAndAuthorizeActor` (actor, role and role permissions locked) and reads the scopes from the same locked user row. List and get are read-only and take no row locks (round 2): they read the session, user, permissions (`getActorPermissions`) and grants with ordinary reads in the same snapshot, and a session that ended after the guard is 401 SESSION_INVALID with `next_action: LOGIN`. The session check reuses SessionService's rules through its exported `isSessionExpired` (status ACTIVE, absolute lifetime and inactivity limit), so no limit is copied. A serialization failure is a retryable 503.
6. **D6 — Foreign account.** A carrier account id that is unknown, belongs to another shop or lies outside the caller's grants gives the same 400 `VALIDATION_ERROR` on `carrier_account_id` with code `NOT_FOUND`, so account ids of other shops cannot be probed. A malformed, unknown, foreign or out-of-grant policy id on `GET /{id}` returns the same 404. Changed in A2 review round 1: an undecodable id (`%FF`) on any policy route (`GET /{id}`, `submit`, `approve`, `reject`) would get Express's own 400 when it decodes `:id`, so `registerSettlementPolicyPathGuard`, first in `applyBodyParsers` next to the other path guards, rewrites such a segment to a fixed non-UUID before the reader and routes run (round A2-2: the id is found in the pathname exactly as Express 5 routes on it, `parseurl` semantics including absolute form and `\` normalisation, and only that segment changes; the rest of the path and the query are kept); the session and permission guards still answer 401/403 first and the service gives the same 404. An unknown body key is reported with the fixed field `body` (code `UNKNOWN_FIELD`), never its name, because a property name can carry PII (A1 create and A2 review bodies).
7. **D7 — Masked audit.** Each create writes an `AuditLog` row in the same transaction with the structured fields, holiday count and correlation ID, passed through `redactSensitiveData`. The free-text `source_reference` is excluded because it can contain contract or contact details.
8. **D8 — Errors.** The module has its own catch-all filter. A payload passes through only when its `error` is an object with string `code`, string `message`, boolean `retryable`, an absent or string `next_action` and absent or well-formed `fields` (an array whose entries are rebuilt from `field`, `code` and `message` only); the passed error is rebuilt from those keys, and a 401 SESSION_INVALID without an action (as `lockAndAuthorizeActor` raises it on the create path) gets `next_action: LOGIN`, which the contract requires; any other HTTP error is rebuilt by status (4xx keeps a generic code, 5xx becomes 503 SERVICE_UNAVAILABLE, retryable), and any non-HTTP error becomes 500 INTERNAL_ERROR without detail. Production runs Nest with `logger: false`, so the filter writes one `formatStructuredLog` line to `console.error` with the correlation ID and only the constructor name. A route-scoped body reader, registered in `applyBodyParsers` before the global JSON parser, answers malformed JSON or invalid UTF-8 with 400, a body over 32 KiB with 413, another media type, charset or content encoding with 415, and a body sent to a read route with 400, all before authentication. Every error carries `meta.correlation_id` and `Cache-Control: private, no-store`; success and error bodies are written with `res.end` and the same header, so no ETag or 304 is produced. 503 (RBAC seed not ready or serialization failure) is declared on all three operations.
9. **D9 — No Idempotency-Key.** Creating a draft has no external effect; a retried POST creates another visible draft version. The API convention requires the key only for external-effect commands. The A2 transitions need none either: a repeated call meets the new status and gets 409 INVALID_STATE_TRANSITION.
10. **D10 — A2 lifecycle and maker-checker (DEC-013).** DRAFT → PENDING_REVIEW (`submit`, `reconciliation:author_rate_policy`), PENDING_REVIEW → APPROVED (`approve`) or REJECTED (`reject`, reason required), both with `reconciliation:approve_rate_policy`. The reviewer must differ from `created_by` and from `submitted_by` (403 `SELF_REVIEW_FORBIDDEN`), also enforced by a database CHECK. Every value a CHECK branch requires is spelled `IS NOT NULL` (round A2-1: the REJECTED branch now requires `review_note IS NOT NULL`, since a NULL regex result made the branch NULL and a NULL CHECK passes). Any other start status is 409 `INVALID_STATE_TRANSITION`. APPROVED and REJECTED are final in A2; a correction is a new version. The pattern copies FEAT-CLP-01 A2 (#785).
11. **D11 — Non-overlapping approved ranges per carrier account, under the account lock.** An approval fails with 409 `EFFECTIVE_RANGE_OVERLAP` when an APPROVED version of the same shop and carrier account shares a day with it (inclusive dates, a null `effective_to` is open). Transitions run in READ COMMITTED: after `lockAndAuthorizeActor` and a plain grant read (so an out-of-grant id takes no lock, D6), the carrier account row is locked `FOR NO KEY UPDATE` (the same lock the A1 create takes, so the lock order is actor, account, version on both paths), the grant is re-read, the version row is locked `FOR UPDATE`, and the overlap read runs in SQL on the stored DATE columns. Each statement after the lock sees every approval committed while this call waited; a RepeatableRead snapshot would be fixed before the wait ends. Deadlocks and serialization failures are retried up to three times, then 503 `SERVICE_UNAVAILABLE` (retryable), as in D5.
12. **D12 — A2 bodies, audit and correlation.** Submit and approve take no body or `{}`; reject takes `{ reason }` only: a string, NFC-normalized, 1–500 code points, no control characters, not blank, stored untrimmed as `review_note` (VARCHAR(500)); the wire bound is 2000. The settlement body reader also reads the review routes (none or JSON; 400/413/415 as in D8). Each transition writes one audit row (`settlement_policy.submitted|approved|rejected`) with ids, version, from/to status and `reason_present`, never the reason or `source_reference`. Audit rows keep the correlation id only when it is a UUID, else null, also for the A1 create; the filter logs a non-UUID correlation id as `withheld:<uuid>` and logs every 5xx response, canonical or not, before it is written (round A2-2: a canonical 503 after exhausted deadlock retries was sent without a log line).13. **D13 — A3 effective version per account and delivery day, without a route.** The version in force for a waybill is the APPROVED version of the same shop and carrier account whose inclusive `effective_from`..`effective_to` range (null `effective_to` is open) contains the waybill's delivery date in Asia/Ho_Chi_Minh (UTC+07:00, the zone of the batch cutoff, D3). DRAFT, PENDING_REVIEW and REJECTED versions never apply (D1). No version in force gives `NO_SETTLEMENT_POLICY`, a missing or invalid delivery time gives `NO_DELIVERY_TIME`; both become DATA_INCOMPLETE through FEAT-MIS-01's classifier. Two approved versions in force on the same day cannot exist under D11, but the database has no exclusion constraint, so the resolver fails closed: the result is `AMBIGUOUS_SETTLEMENT_POLICY`, fed to the milestone prediction as `INVALID_SETTLEMENT_POLICY` (DATA_INCOMPLETE), never a guess. The selected row is mapped to FEAT-MIS-01 `SettlementTerms` (holidays as `YYYY-MM-DD`) and predicted with its `predictMilestones`; no milestone arithmetic is copied. A3 adds no route: FEAT-MIS-01 A2 (list) and FEAT-MIS-02 A2 (sweep and triggers) call it inside their own session, permission and carrier-account grant checks.
14. **D14 — A3 loader is tenant-bound and bounded.** `loadApprovedSettlementPolicies(tx, merchantId, carrierAccountIds)` reads only APPROVED rows of the given shop and accounts, selecting only the columns the prediction needs (never `source_reference` or `review_note`); the shop id comes from the caller's session, every id must be a UUID (else a TypeError, nothing is read), the account list is de-duplicated and capped at 500 per call, and an empty list reads nothing. One query serves a whole page of waybills (no per-waybill query). The caller runs it in its own transaction and passes only carrier accounts already inside the actor's grants; the loader does not widen or check grants itself.
15. **D15 — B1 settlement policy tab, read side.** SCR-RATE-01 gets a tab bar (claim policy, settlement policy) and the route `/reconciliation/rates/settlement`. The tab reads `GET /policies/settlement` page by page (`page_size` 50) and shows the versions grouped by carrier account in the API's order (account, newest version first), so each group is that account's version history. Each row shows version, status, eligibility days, batch weekdays and cutoff, transfer lag and the effective range; its detail shows source, holidays, author, submitter, reviewer and reject reason. Every answer is decoded strictly against the closed `SettlementPolicy` schema; any other shape is an error, never partial data. Server messages are never shown: each failure kind has fixed Vietnamese text and the correlation id. The feature reuses the claim policy tab's owner-bound `sessionRequest` (FEAT-CLP-01 D22: token AND shop, no answer used and no 401 logout for a session another tab replaced), its state panels, date formats and status badges; no fetch or session logic is copied. Carrier accounts are shown by id; account names and an account filter are deferred.
16. **D16 — B1 review actions.** Submit is offered on a DRAFT when the role holds `reconciliation:author_rate_policy`; approve and reject on a PENDING_REVIEW when the role holds `reconciliation:approve_rate_policy` and the signed-in user is neither its author nor its submitter (a fixed note says why otherwise). Permissions are resolved as the app shell does (`/me`, `/roles`), through the claim tab's `loadAuthorAccess` with a `permission` argument whose default keeps the claim behaviour. The API still decides. One action runs at a time: every action button is disabled while a request is in flight, so a double click sends one request. Reject needs a reason checked in the browser by the D12 rules (NFC, 1-500 code points, no control characters, not blank) and sent untrimmed. A transition is safe to repeat (a repeat meets 409 INVALID_STATE_TRANSITION, D9), so an unknown outcome (network failure, 5xx, an undecodable 200) holds no command: it says the result is unknown and reloads the list. 403 SELF_REVIEW_FORBIDDEN, other 403, 409 EFFECTIVE_RANGE_OVERLAP, 409 INVALID_STATE_TRANSITION, 404 and 400 each get their own fixed message; after every answer except 400 and 403 the list is reloaded so the shown status is the stored one. A 401 for the stored session signs out; a replaced session keeps the newer sign-in.
17. **D17 — B1 browser tests wait for each answer.** The stubbed interaction specs act again only after the previous answer has rendered (FEAT-CLP-01 #922: acting earlier aborts the in-flight request, which the harness counts as a failure).

## Author boundary and scope

In scope: the table and migration, `POST /api/v1/policies/settlement`, `GET /api/v1/policies/settlement` (filter `carrier_account_id`, page/page_size) and `GET /api/v1/policies/settlement/{id}`, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests. A2: `POST /api/v1/policies/settlement/{id}/submit`, `/approve` and `/reject`, review columns and CHECKs, the overlap rule (D10–D12). A3: the effective-version resolver and the tenant-bound loader that feed FEAT-MIS-01 milestone prediction (D13–D14).

B1: the SCR-RATE-01 settlement policy tab with version history per carrier account and the submit, approve and reject actions (D15-D17).

Out of scope: editing or deleting a draft, withdrawing or superseding an approved version, any route for effective versions or milestones (FEAT-MIS-01 A2), missing-statement listing and re-evaluation triggers (FEAT-MIS-01/MIS-02 A2), threshold and carry-forward (FEAT-SET-02), and any carrier call. B1 leaves out the create-draft form, carrier account names and an account filter (Slice B2).

## Business rules and edge cases

- The tenant comes only from the session. A body carrying `merchant_id` or any unknown key is rejected with 400 and nothing is written.
- Validation errors name the field and never echo submitted values.
- Impossible dates (2026-02-30), `effective_to` before `effective_from`, times such as `24:00`, weekdays outside 1–7, empty or duplicate weekday lists and duplicate holidays are rejected.
- `source_reference` is required; the submitted value is at most 512 Unicode code points (as the contract and the VARCHAR column count) and free of control characters, and only then is it trimmed, which must leave a non-empty value.
- Every body key, including an empty one, is checked against the allowlist, and only own properties are read.
- Listing is bounded (page 1–100000, page_size default 50, max 200, both declared inline in the contract and echoed in `meta`) and ordered by carrier account, newest version first.

## API, event and data impact

A2 adds nullable `submitted_by`, `submitted_at`, `reviewed_by`, `reviewed_at` and `review_note` (additive), widens the status CHECK to DRAFT/PENDING_REVIEW/APPROVED/REJECTED and adds a per-status review CHECK; new operations `submitSettlementPolicy`, `approveSettlementPolicy`, `rejectSettlementPolicy`, schemas `SettlementPolicyEmptyActionInput`, `SettlementPolicyRejectInput`, and the five review fields on `SettlementPolicy` (required, nullable). A1: new table `settlement_policy_versions` (additive migration; unique `(merchant_id, carrier_account_id, version)` which also serves the list order; composite FK to `carrier_accounts(merchant_id, id)` with cascade; CHECK constraints mirror D3: both lists NOT NULL, one-dimensional, free of NULL elements and duplicates through the IMMUTABLE `settlement_policy_list_is_set` function, weekdays within the explicit list 1–7, a non-blank source). New operations `createSettlementPolicy`, `listSettlementPolicies`, `getSettlementPolicy` and schemas `SettlementPolicy*` in OpenAPI; generated types exported from `@shipde/contracts`. No outbox event, job or change to an existing operation.

## WHERE (key files)

- `apps/api/src/settlement-policies/settlement-policies.controller.ts:34` — routes, guards, permission per route and session tenant.
- `apps/api/src/settlement-policies/settlement-policies.service.ts:52` — RepeatableRead snapshot per request; versioned create under the account lock with masked audit; grant-scoped list and get.
- `apps/api/src/settlement-policies/settlement-policy-input.ts:73` — strict body and query validation.
- `apps/api/src/settlement-policies/settlement-policy-scope.ts:62` — permission, tenant and carrier-account grants in one snapshot: locking writer, non-locking reader (D5).
- `apps/api/src/settlement-policies/settlement-policy-body-parser.ts:80` — route-scoped body reader (D8), registered in `apps/api/src/body-parsers.ts`.
- `apps/api/src/settlement-policies/settlement-policies.filter.ts:76` — catch-all canonical error envelope.
- `prisma/migrations/20261203140200_feat_set_01_settlement_policies/migration.sql:1` — table, unique index, composite FK, CHECK constraints.
- `docs/product-spec/contracts/openapi.yaml` — `/policies/settlement` paths and `SettlementPolicy*` schemas.
- `apps/api/src/settlement-policies/settlement-policy-review.service.ts` — A2 transitions: READ COMMITTED, account lock, self-review and overlap checks, masked audit (D10–D12).
- `apps/api/src/settlement-policies/settlement-policy-review-input.ts` — closed review bodies, reject reason rules, UUID-only audit correlation.
- `apps/api/src/settlement-policies/settlement-policy-path-guard.ts` — undecodable policy id rewritten in the pathname Express routes on (parseurl semantics), rest of path and query kept (D6).
- `prisma/migrations/20261204201500_feat_set_01_settlement_policy_review/migration.sql:1` — review columns, widened status CHECK, per-status review CHECK.
- `apps/api/src/settlement-policies/effective-settlement-policy.ts` — A3: version in force on the local delivery date, mapping to FEAT-MIS-01 terms, `predictEffectiveMilestones` (D13).
- `apps/api/src/settlement-policies/effective-settlement-policy.repository.ts` — A3: one tenant-bound, bounded query for APPROVED versions without free text (D14).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SET-01-01 | A1. An author creates two policies for the same carrier account. | 201 with DRAFT versions 1 then 2, sorted weekdays and holidays, request correlation. One audit row per create without source text. | integration, HTTP + PostgreSQL |
| AC-SET-01-02 | A1. A body has an unknown key, bad range, bad time, empty or duplicate list, blank source, bad dates, or another shop's account. | 400 VALIDATION_ERROR naming the field without echoing values; foreign and unknown accounts look the same; no row is written. | unit table + integration |
| AC-SET-01-03 | A1. Requests without a session, a create without the author grant, and reads without the view grant. | 401 or 403 canonical error with meta.correlation_id and no data. A reader with the view grant gets 200. | integration, HTTP |
| AC-SET-01-04 | A1. Another shop's owner reads a policy id of this shop, lists, and creates on its own account. | Foreign, unknown and malformed ids give the same 404; its list holds no rows of this shop; its versions start at 1 and stay invisible to this shop. | integration, HTTP + PostgreSQL |
| AC-SET-01-05 | A1. Filtered and paged list, a reader granted one carrier account, invalid page size or filter, then detail read. | Rows filtered by carrier account and by the reader's grants, newest version first; an out-of-grant id is 404; paging honoured; invalid values give 400; detail returns the stored version. | integration, HTTP + PostgreSQL |
| AC-SET-01-06 | A1. A handler fails with a non-HTTP error such as a database error. | 500 INTERNAL_ERROR with meta.correlation_id and no message, stack or driver detail. | unit, exception filter |
| AC-SET-01-07 | A2. The author submits a draft and a different user with the approve grant approves it. | 200 PENDING_REVIEW with submitter, then 200 APPROVED with reviewer; one audit row per transition with a UUID-only correlation and no source text. | unit + integration, HTTP + PostgreSQL |
| AC-SET-01-08 | A2. A reviewer rejects with a reason; bodies with unknown keys, a blank, too long or control-character reason, malformed JSON, over 32 KiB or another media type. | 200 REJECTED with the untrimmed NFC reason as review_note, kept out of the audit; bad bodies 400/413/415 without echo and no change. | unit + integration |
| AC-SET-01-09 | A2. The author or the submitter tries to approve or reject. | 403 SELF_REVIEW_FORBIDDEN; status unchanged; no review audit row. | unit + integration |
| AC-SET-01-10 | A2. Approve or reject a draft, submit twice, act on an approved version. | 409 INVALID_STATE_TRANSITION; nothing written. | unit + integration |
| AC-SET-01-11 | A2. Approve a version whose range shares a day with an approved version of the same account; open-ended ranges; another account. | 409 EFFECTIVE_RANGE_OVERLAP and the version stays PENDING_REVIEW; another account is independent; the overlap read runs after the account lock in READ COMMITTED. | unit + integration |
| AC-SET-01-12 | A2. No session, missing grant, another shop's owner, unknown or malformed id, a reviewer outside the account's grants. | 401/403 canonical errors; foreign, unknown, malformed and out-of-grant ids give the same 404; nothing changes. | integration, HTTP + PostgreSQL |
| AC-SET-01-13 | A3. Two approved consecutive versions of one account; a waybill delivered on each side of the boundary, at 23:30 and 00:30 local, and on the inclusive last day; an open-ended version. | The version whose range holds the Asia/Ho_Chi_Minh delivery date is selected; A, B and C equal FEAT-MIS-01 `predictMilestones` on that version's terms; the result names its policy version id. | unit |
| AC-SET-01-14 | A3. No approved version in force (before the first, after a closed range, only DRAFT/PENDING_REVIEW/REJECTED, another account), no delivery time, or two approved versions in force on one day. | `NO_SETTLEMENT_POLICY`, `NO_DELIVERY_TIME` or `AMBIGUOUS_SETTLEMENT_POLICY` without terms; the classifier answers DATA_INCOMPLETE and never predicts from a non-approved or guessed version. | unit |
| AC-SET-01-15 | A3. The loader with a shop id, accounts of the shop, duplicates, an empty list, a non-UUID id or more than 500 accounts. | One query filtered by shop, account ids and APPROVED, without source or review text; an empty list reads nothing; a non-UUID id or an oversized list throws before any read. | unit (query shape) + integration, PostgreSQL |
| AC-SET-01-16 | B1. A viewer opens the settlement policy tab with versions of two carrier accounts over two pages. | Versions grouped by account in API order with version, status, eligibility, batch weekdays and cutoff, transfer lag and range; detail shows source, holidays, author, submitter, reviewer and reject reason; paging moves by 50. | unit (decoder) + e2e interactions |
| AC-SET-01-17 | B1. The list answers empty, 403, 401, 5xx, a malformed body, or another tab replaces the session. | Empty, forbidden, signed-out, error-with-retry and replaced states with a correlation id and no server message or partial data. | unit (decoder) + e2e interactions |
| AC-SET-01-18 | B1. An author submits a draft; a different user with the approve grant approves a pending version; a viewer, the author and the submitter see no review buttons. | One POST per click with all actions disabled in flight; the list reloads with the stored status; actions follow D16 permissions and self-review. | unit (action rules) + e2e interactions |
| AC-SET-01-19 | B1. A reviewer rejects with a reason; a blank, too long or control-character reason; answers 403 SELF_REVIEW_FORBIDDEN, 409 EFFECTIVE_RANGE_OVERLAP, 409 INVALID_STATE_TRANSITION, 404, network failure. | Invalid reasons are stopped in the browser with no request; each answer has its fixed message and correlation id; an unknown outcome says so and reloads. | unit (reason, outcome mapping) + e2e interactions |

## UI states

No UI in A1-A3. B1 (`/reconciliation/rates/settlement`): loading, empty (first page, later page), error with retry, forbidden (dedicated panel), signed out after a 401, replaced session, and success with version history per carrier account; the review actions add in-flight (all actions disabled), reason validation, and per-answer outcomes including unknown outcome (D15-D16). The create-draft form is Slice B2.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Draft versions (this branch) | Table, create/list/get API, contract, AC-01…06. About 410 lines in the module. |
| A2 — Review and activation (branch `feat/feat-set-01-a2`) | Submit, approve by a different user with `reconciliation:approve_rate_policy` (DEC-013), reject; non-overlapping approved effective ranges per account; masked audit per transition. AC-07…12. |
| A3 — Milestones (branch `feat/feat-set-01-a3`) | Resolve the effective approved version for an account and delivery date; feed FEAT-MIS-01 `predictMilestones`; DATA_INCOMPLETE when no version applies (D13–D14). AC-13…15. No route; FEAT-MIS-01 A2 and FEAT-MIS-02 A2 consume it. |
| B1 — Screen (branch `feat/feat-set-01-b`) | SCR-RATE-01 settlement policy tab: version history per carrier account, submit, approve and reject (D15-D17). AC-16…19. |
| B2 — Screen | Create-draft form, carrier account names and an account filter. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on the unit rows.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Record D10–D12 and the A2 matrix.
- [x] T06 — Write the A2 unit and HTTP tests; observe causal RED on the unit rows.
- [x] T07 — Implement the A2 transitions, migration and contract; unit rows GREEN.
- [ ] T08 — Run the A2 HTTP + PostgreSQL suite in CI.
- [x] T09 — Record D13–D14 and the A3 matrix.
- [x] T10 — Implement the A3 resolver and loader; unit rows GREEN.
- [ ] T11 — Run the A3 PostgreSQL loader spec in CI.
- [x] T12 — Record D15-D17 and the B1 matrix.
- [x] T13 — Implement the B1 tab and review actions; unit rows GREEN.
- [ ] T14 — Run the B1 interaction specs in CI.

## Constitution check

- [x] Every query filters by the session `merchant_id` and the caller's carrier-account grants; the client cannot supply a tenant; the carrier account is checked inside the tenant and grants.
- [x] Session, RBAC and permission guards on every route; cross-tenant negative test per endpoint.
- [x] Audit metadata is structured and masked; free text is excluded.
- [x] No money values, external calls or hardcoded carrier terms.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/settlement-policies/settlement-policies.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-SET-01-02 | `apps/api/src/settlement-policies/settlement-policies.unit.spec.ts:33` | RED with the unknown-key check removed: `actual: undefined, expected: 'merchant_id'`. GREEN: pass. |
| AC-SET-01-06 | `apps/api/src/settlement-policies/settlement-policies.unit.spec.ts:87` | RED with the error text placed in the 500 message: marker found in the body. GREEN: pass. |
| AC-SET-01-11 | `apps/api/src/settlement-policies/settlement-policy-review.unit.spec.ts:115` | RED with the transaction in RepeatableRead: isolation `['RepeatableRead']` differs from `['ReadCommitted']`. GREEN: pass. |
| AC-SET-01-09 | `apps/api/src/settlement-policies/settlement-policy-review.unit.spec.ts:142` | RED with the submitter check removed: the submitter's approve resolves instead of 403. GREEN: pass. |
| AC-SET-01-07 | `apps/api/src/settlement-policies/settlement-policy-review.unit.spec.ts:178` | RED with the raw correlation id in the audit: `0912345678` kept. GREEN: pass. |
| AC-SET-01-12 | `apps/api/src/settlement-policies/settlement-policy-path-guard.unit.spec.ts:109` | RED without the path guard registered: `settlementPolicyPathGuard` missing from the `applyBodyParsers` chain (`actual: false`). GREEN: pass. |
| AC-SET-01-12 | `apps/api/src/settlement-policies/settlement-policy-path-guard.unit.spec.ts:22` | Round A2-2. RED on the raw-URL regex guard with the exact repro `http://h/api/v1/policies/settlement/%FF\approve`: `actual: 'http://h/api/v1/policies/settlement/invalid'` (action lost), expected `/api/v1/policies/settlement/invalid/approve`. GREEN: pass for every route (GET, submit, approve, reject) in origin and absolute form, `\` separators, trailing slash, query string, fragment and upper case; decodable ids and the list query untouched. |
| AC-SET-01-12 | `apps/api/src/settlement-policies/settlement-policy-path-guard.unit.spec.ts:49` | Round A2-2. RED: `expressTarget` disagrees with the real `parseurl` Express 5 routes on (`pathname: '/api/v1/policies/settlement/%FF\approve?x=1'`, expected the pathname without the query and `search: '?x=1'`). GREEN: equal on the whole corpus (absolute form with credentials and port, `\`, `#`, whitespace, `*`). |
| AC-SET-01-12 | `apps/api/src/settlement-policies/settlement-policy-path-guard.unit.spec.ts:83` | Round A2-2. RED on a real Express 5 app over a raw socket: `POST http://h/api/v1/policies/settlement/%FF\submit` got `status 404` instead of the submit route. GREEN: each review verb reaches its own route with `id = invalid`, also upper case with a query and a trailing slash. |
| D12 | `apps/api/src/settlement-policies/settlement-policies.unit.spec.ts:103` | Round A2-2. RED with the exact repro, a canonical `503 SERVICE_UNAVAILABLE` (deadlock retries exhausted): order `['send']`, expected `['log', 'send']`. GREEN: every 5xx (canonical 503/500, plain `HttpException` 502, non-HTTP error) logs one structured line before the response; 4xx logs nothing. |
| AC-SET-01-08 | `apps/api/src/settlement-policies/settlement-policy-review.unit.spec.ts:201` | RED with the key echoed: `actual: 'status', expected: 'body'` (also `customer@example.com`). GREEN: pass. Same for the A1 create row in `settlement-policies.unit.spec.ts:33` (`actual: 'merchant_id'`). |
| AC-SET-01-08 | `apps/api/src/settlement-policies/settlement-policy-review.unit.spec.ts:251` | RED on the migration as committed: the REJECTED branch has no `"review_note" IS NOT NULL`. GREEN: pass. The database repro (raw UPDATE to REJECTED with a NULL or blank note is refused with 23514, a real note passes) is in `settlement-policies.supertest.spec.ts` and runs in CI. |
| AC-SET-01-13 | `apps/api/src/settlement-policies/effective-settlement-policy.unit.spec.ts` | RED with the Asia/Ho_Chi_Minh offset removed: `actual: '2026-11-30', expected: '2026-12-01'` for a 00:30 local delivery. GREEN: pass. |
| AC-SET-01-14 | `apps/api/src/settlement-policies/effective-settlement-policy.unit.spec.ts` | RED with the APPROVED status filter removed: a DRAFT/PENDING_REVIEW/REJECTED version was selected instead of `NO_SETTLEMENT_POLICY`. GREEN: pass. |
| AC-SET-01-15 | `apps/api/src/settlement-policies/effective-settlement-policy.unit.spec.ts`, `effective-settlement-policy.integration.spec.ts` | Unit query shape GREEN; the PostgreSQL spec is written and type-checked, not run locally (no database by rule); runs in CI from `apps/api/test-manifest/1645-effective-settlement-policy.txt`. |
| AC-SET-01-07…12 | `apps/api/src/settlement-policies/settlement-policy-review.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule); runs in CI from `apps/api/test-manifest/1640-settlement-policy-review.txt`. |
| AC-SET-01-01…05 | `apps/api/src/settlement-policies/settlement-policies.supertest.spec.ts` | Written, not run locally (no database by rule). Run: `pnpm exec tsx --tsconfig tsconfig.json --test src/settlement-policies/settlement-policies.supertest.spec.ts` with an injected DATABASE_URL in the isolated gate. |
| AC-SET-01-16, 17 | `apps/web/src/tests/settlement-policies-decode.test.ts` | B1. `bun test` from `apps/web`: a stored version and list page decode; an extra or missing key, unknown status, weekday 8, empty or duplicate weekdays, cutoff 24:00, out-of-range days, impossible holiday, non-UUID account, bad timestamp, wrong page, page size or empty correlation id give null. GREEN: pass. |
| AC-SET-01-18 | `apps/web/src/tests/settlement-policies-review.test.ts`, `settlement-policies-access.test.ts` | B1. RED with the self-review rule removed (`review: true`): the submitter is offered approve (`actual: true, expected: false`). GREEN: pass. `loadAuthorAccess` with the approve code answers from the role; its default stays the author code. |
| AC-SET-01-19 | `apps/web/src/tests/settlement-policies-review.test.ts` | B1. RED with the 403 code ignored: SELF_REVIEW_FORBIDDEN maps to `forbidden`, expected `self`. GREEN: every answer has its kind, reload decision and correlation id, and no server message. Reason rules (blank, control character, newline, 501 code points; 500 after NFC passes). |
| AC-SET-01-16…19 | `apps/web/e2e/settlement-policies.interactions.spec.ts`, `settlement-policies-review.interactions.spec.ts` | B1. Stubbed Chromium interaction specs with axe; written and type-checked, not run locally (no Playwright by rule); picked up by name in CI. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SET-01 --file docs/product-spec/work-items/FEAT-SET-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/settlement-policies/settlement-policies.unit.spec.ts src/settlement-policies/settlement-policies.supertest.spec.ts
pnpm db:migrate:status
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Review round log

| Round | Head | Verdict | Repair |
|---|---|---|---|
| 1 | `39c8f025` | Codex FAIL, 10 findings | Carrier-account grants (D5 changed); permission, tenant and grants in one RepeatableRead snapshot via `lockAndAuthorizeActor`; supertest DB fallback only on `GITHUB_ACTIONS=true`; filter passes only well-formed payloads and logs the constructor name; route-scoped body reader with 400/413/415; 503 declared; empty-key allowlist with `Object.hasOwn`; NOT NULL, set and explicit-list CHECKs; inline page maximum and list `meta` page/page_size; code-point length. Rebased on main `6ccd8ad0`. |
| 2 | `72c76a16` | Codex FAIL, 4 findings | Structured `console.error` log in the filter (Nest logger is off in production); grant read before the account lock; `fields` validated and rebuilt; source length checked before trimming. Also: read-only list and get no longer take `lockAndAuthorizeActor` row locks; error bodies via `res.end`; supertest viewer fixture uses `ACCOUNTANT` (a `RoleEnum` value). Merged main `10c316ce`. |
| 3 | `0dcc6890` | Codex FAIL, 2 findings | The reader's session check applies SessionService's inactivity limit through the exported `isSessionExpired`; the filter adds `next_action: LOGIN` to a 401 SESSION_INVALID that lacks it. |
| A2-1 | `574ed0a6` | Codex FAIL, 3 P1 | `%FF` policy id: path guard rewrites it before Express decodes `:id`, so submit/approve/reject and `GET /{id}` give the canonical 404 after the guards; REJECTED CHECK branch requires `review_note IS NOT NULL` (other branches audited: every required value already `IS NOT NULL`, `status`/`created_by` are NOT NULL columns); unknown body keys reported as `body` in the A2 review bodies and the A1 create body. |
| A2-2 | `051fad0d` | Codex FAIL, 2 P1 | Path guard derives the pathname and search exactly as Express's `parseurl` (fast path, else `url.parse`: absolute form, `\` to `/`), rewrites only the undecodable id segment and keeps the review action, trailing slash and query (`POST http://h/…/%FF\approve` now reaches approve → 404); filter logs every 5xx before responding, including canonical 503/500 pass-through. Same raw-URL class on main's shipment-draft, weight-check, recovery and tracking guards recorded as a follow-up (not in this slice). |
| A2-3 | pending | Review queued | — |

## Residual limitations

Drafts cannot be edited; approved versions cannot be withdrawn. A3 feeds milestone prediction but no route calls it until FEAT-MIS-01 A2 merges. The HTTP + PostgreSQL suite and the migration were not executed locally. Holidays are entered per version, not shared as a national calendar; a shared calendar can be added when a second consumer needs it. Policy values are shop-entered and sourced; Ship Dễ does not verify them against the carrier.
