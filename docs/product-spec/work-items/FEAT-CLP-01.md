# FEAT-CLP-01 — Record a sourced claim policy per carrier and claim category

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CLP-01` |
| Feature ID | `FEAT-CLP-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 88, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`) and the carrier catalog codes (`FEAT-CAR-01`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-02); `GEMINI` (Slice A2, 2026-12-02, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A wrong or unsourced deadline later costs a shop its recovery window; a leaked policy exposes negotiated contract terms of another shop. |
| Allowed paths | `apps/api/src/claim-policies/**`, one import line in `apps/api/src/app.module.ts`, the claim policy create and review body reader registrations in `apps/api/src/body-parsers.ts`, test registration in `apps/api/package.json` and `apps/api/test-manifest/620-claim-policy-review.txt`, `prisma/schema.prisma` (`ClaimPolicyVersion` model and Merchant relation), `prisma/migrations/20261202150000_feat_clp_01_claim_policies/`, `prisma/migrations/20261203100000_feat_clp_01_claim_policy_review/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-clp-01-a2` |
| Implementation checkout | `.worktrees/clp01-a2` from main `ab248e6e`. |
| Pull Request | Pending. Proposed title `[FEAT-CLP-01] Review and activate claim policy versions`. |

## Business outcome

A shop's finance team can record, for each carrier and claim category, where the claim deadline comes from, which event starts it, how many days it lasts and which evidence the carrier asks for. Each change is a new numbered version, so a later claim can name the exact policy version it was judged against. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-RATE-01 Rate and policy](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-CLP-01: category, source, deadline and evidence version. |
| [Glossary](../docs/00-control/GLOSSARY.md) | Claim policy = claim type, deadline, evidence and submission rules. |
| [Business rules, BR-CLM-01/02](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Deadline uses an effective, sourced policy and the correct trigger event; legal periods are not hardcoded. Auto submission needs verified rules. |
| [PR-06 Manage a claim](../docs/02-business/END-TO-END-PROCESSES.md) | Steps 1–2: select the effective policy, compute deadline and evidence checklist. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | View contract rates; author rate/policy; approve rate/policy by a reviewer different from the author. |
| [Domain model](../docs/04-data/DOMAIN-MODEL-ERD.md) | `ClaimPolicyVersion` entity. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/policies` resource group, session-derived tenant, page pagination, canonical errors. |
| [Open issue OI-004](../docs/09-delivery/RISKS-OPEN-ISSUES.md) | Exact deadlines may change; source effective policies before enabling automation. |

## Preconditions and dependencies

No claim policy storage exists on main. `Claim.deadline_at` exists without a policy link; FEAT-CLM-01 owns that consumer. Concurrent writers own settlement policy (FEAT-SET-01) and rate contracts in their own modules, so this item adds its own module and table and does not share their files.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-02 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is draft authoring only.** A1 creates, lists and reads DRAFT versions. Review/approval with a reviewer different from the author (RBAC approval rule), effective-version selection and deadline computation are later slices. A draft is never used to compute a deadline, which keeps BR-CLM-01 ("effective, sourced policy") safe before approval exists.
2. **D2 — Version key.** Versions are numbered per shop, carrier and claim category, starting at 1. The next number is taken under a lock on the shop row, so two concurrent drafts get distinct numbers; a unique index backs it and a residual collision returns 409 CONFLICT (retryable). After the shop lock the author grant is re-read with `RbacService.lockAndAuthorizeActor` (user, session, role and role-permission rows locked), so a grant revoked while the request waited cannot still create a draft.
3. **D3 — Closed vocabularies.** Carrier codes reuse `CarrierCodeEnum`. Claim categories reuse the existing `Claim.claim_type` set (LOST, DAMAGED, FEE, COD). Trigger events are PICKED_UP, DELIVERED, RETURN_RECEIVED, STATEMENT_RECEIVED. Evidence codes are a closed list of seven checklist items. Database CHECK constraints mirror these sets, including the evidence checklist: NOT NULL, one to seven entries, no NULL entry, only the seven codes and each code at most once (spelled per code, since a CHECK cannot hold a subquery). New values need a contract change.
4. **D4 — Deadline shape.** A deadline is a whole number of calendar days (1–365) after the trigger event, plus an effective date range (`effective_to` ≥ `effective_from`, open-ended allowed). Business-day calendars and hour-level windows are deferred until a carrier source requires them.
5. **D5 — Permissions.** Reading uses `reconciliation:view_contract_rates`; creating a draft uses `reconciliation:author_rate_policy`. No new permission and no role change. Policies are tenant-wide, not branch or warehouse scoped. Platform sessions without a shop are denied. Field names are checked as present (`!== undefined`), so an empty key `""` is still an unknown field; `source_reference` length counts Unicode code points, as OpenAPI `maxLength` and PostgreSQL `VARCHAR(512)` do.
6. **D6 — Masked audit.** Each create writes an `AuditLog` row in the same transaction with the structured fields and the correlation ID when it is a UUID (a client-chosen non-UUID id is stored as `null`), passed through `redactSensitiveData`. The free-text `source_reference` is excluded from audit metadata because it can contain contract or contact details.
7. **D7 — Errors.** The module has its own catch-all filter: only an error object with a string `code` and `message` passes through; other HTTP errors get a generic code (`HTTP_ERROR` unless the status maps to a canonical one, and any 5xx becomes 503 SERVICE_UNAVAILABLE), and any non-HTTP error becomes 500 INTERNAL_ERROR without detail. Every error carries `meta.correlation_id`; a 401 SESSION_INVALID without `next_action` (the shared in-transaction session recheck throws one) gets `next_action: "LOGIN"` as the SessionInvalid contract requires. Responses are `Cache-Control: private, no-store` on error. The create body is read by a route-scoped JSON reader registered in `applyBodyParsers` (`apps/api/src/body-parsers.ts`, used by `main.ts`) before the global JSON parser (the FEAT-ADR-01 pattern): a malformed, non-JSON or over 16 KB body gets the same canonical 400 or 413 envelope before authentication.
8. **D8 — No Idempotency-Key.** Creating a draft has no external effect; a retried POST creates another draft version, which is visible and harmless. The API convention requires the key only for external-effect commands.
9. **D9 — Malformed id.** A malformed, unknown or foreign id returns the same 404, so ids of other shops cannot be probed.
10. **D10 — Paging contract.** `page` is declared inline with maximum 100000 (as FEAT-CAR-07 `listWarehouses` does), matching the validator, and the list response `meta` declares the `page` and `page_size` it returns.
11. **D11 — Test database.** The HTTP + PostgreSQL spec uses the injected `DATABASE_URL`; only when `GITHUB_ACTIONS` is `true` (CI copies `.env.example`, does not export `DATABASE_URL` and starts its own PostgreSQL on localhost:5433) does it fall back to that runner URL. Anywhere else, `CI=1` included, it fails fast with `[FAIL_CLOSED]` when the URL is missing or unparseable, so it never writes fixtures to a developer database.
12. **D12 — A2 review lifecycle and idempotency.** Slice A2 adds `POST /api/v1/policies/claims/{id}/submit`, `POST /api/v1/policies/claims/{id}/approve` and `POST /api/v1/policies/claims/{id}/reject`. Lifecycle is `DRAFT` → `PENDING_REVIEW` → `APPROVED` or `REJECTED`; both `APPROVED` and `REJECTED` are terminal for A2 (changing a policy means creating a new draft version). Every transition uses a state-guarded conditional update (`where: { id, merchant_id, status: <expected> }`); a repeated submit, approve or reject returns 409 `INVALID_STATE_TRANSITION` (`retryable: false`) without mutating state. Because review transitions have no external side effect, no `Idempotency-Key` header is required (consistent with D8).
13. **D13 — Separation of duties and check order.** Per `RBAC-APPROVAL-MATRIX.md`, `approve` and `reject` require `reconciliation:approve_rate_policy` and refuse any actor whose `userId` matches `created_by` or `submitted_by` with 403 `SELF_REVIEW_FORBIDDEN`. The check runs inside the review transaction against the locked row after `RbacService.lockAndAuthorizeActor(tx, actor, [permission])` and after checking that the row is in `PENDING_REVIEW` (so approving a DRAFT or repeating an approval always returns 409 `INVALID_STATE_TRANSITION`).
14. **D14 — Overlap serialization without `btree_gist`.** PostgreSQL exclusion constraints on `(merchant_id, carrier_code, claim_category, daterange(effective_from, effective_to, '[]'))` require the `btree_gist` extension, which is not installed in the Ship Dễ schema. Instead, every transition runs in a `READ COMMITTED` transaction whose first statement locks the shop row (`merchants ... FOR NO KEY UPDATE`, identical lock order to A1), so transitions of one shop run one at a time; it then authorizes the actor, locks all rows for `(merchant_id, carrier_code, claim_category)` in deterministic `id` order (`FOR UPDATE`), and evaluates inclusive date-range overlap against `APPROVED` rows before updating. Each statement after the lock reads a fresh snapshot, so the overlap read sees every approval committed before the lock was granted. `RepeatableRead` is not used: its snapshot is fixed by the lock statement before the wait ends, and a version created, submitted and approved during that wait is neither visible nor locked, so no serialization failure would occur and two overlapping versions could both be approved (review round 1). Deadlocks are retried up to 3 attempts.
15. **D15 — Review input, 4 KB route reader, audit and error logging.** `submit` and `approve` accept an empty body or `{}` and reject any key; `reject` requires `{ "reason": string }` (closed schema via `Object.hasOwn`, NFC-normalized, non-blank after trim, 1–500 Unicode code points after NFC stored untrimmed; the OpenAPI wire `maxLength` is 2000 (4 × 500) so decomposed input that is ≤ 500 code points after NFC is not refused by schema validation, no Unicode control characters `\p{Cc}`). A route-scoped 4 KB JSON reader is registered in `applyBodyParsers` before the global parser so malformed JSON or payloads > 4 KB return the canonical 400/413 envelope with `meta.correlation_id`. Transitions write masked `AuditLog` rows (`CLAIM_POLICY_SUBMITTED`, `CLAIM_POLICY_APPROVED`, `CLAIM_POLICY_REJECTED`) with structured metadata only (`reason_present: true` on reject, never raw `reason` or `source_reference`); `correlation_id` in `new_value` and `reason` is kept only when it is a UUID, else `null`. Unexpected filter errors emit one structured log line via `formatStructuredLog` with class name only and withhold any non-UUID correlation id as `withheld:<randomUUID()>`.

## Author boundary and scope

In scope: A1 table, create/list/get API; A2 additive review columns and CHECK constraints, `POST /api/v1/policies/claims/{id}/submit`, `POST /api/v1/policies/claims/{id}/approve`, `POST /api/v1/policies/claims/{id}/reject`, OpenAPI 3.1 and generated contract types, unit tests and HTTP + PostgreSQL supertests.

Out of scope: editing or deleting a draft, effective-version resolution (A3), deadline computation and reminders (FEAT-CLM-01, FEAT-COM-09), the SCR-RATE-01 claim policy tab (Slice B), document upload of the source contract, and any carrier call.

## Business rules and edge cases

- The tenant comes only from the session. A body carrying `merchant_id` or any unknown key is rejected with 400 and nothing is written.
- Validation errors name the field and never echo submitted values.
- Impossible dates (2026-02-30) and `effective_to` before `effective_from` are rejected.
- Evidence lists are non-empty and duplicate-free.
- `source_reference` is required, trimmed, at most 512 characters and free of control characters (BR-CLM-01: every policy is sourced).
- Listing is bounded (default 50, max 200) and ordered by carrier, category, newest version first.

## API, event and data impact

Table `claim_policy_versions` (A1 table + A2 additive columns `submitted_by`, `submitted_at`, `reviewed_by`, `reviewed_at`, `review_note`, expanded `status` CHECK and state-consistency CHECK). Operations `createClaimPolicy`, `listClaimPolicies`, `getClaimPolicy`, `submitClaimPolicy`, `approveClaimPolicy`, `rejectClaimPolicy` and schemas `ClaimPolicy*` in OpenAPI; generated types exported from `@shipde/contracts`. No outbox event, job or change to an existing operation.

## WHERE (key files)

- `apps/api/src/claim-policies/claim-policies.controller.ts:32` — routes (create, list, get, submit, approve, reject), guards, permission per route and session tenant.
- `apps/api/src/claim-policies/claim-policies.service.ts:61` — versioned create under the shop lock and in-transaction author recheck with masked audit; scoped list and get; `toPolicy` serializer.
- `apps/api/src/claim-policies/claim-policy-review.service.ts` — `READ COMMITTED` submit/approve/reject transitions with the shop lock as first statement, `lockAndAuthorizeActor`, separation of duties, overlap check, conditional update and masked audit.
- `apps/api/src/claim-policies/claim-policy-input.ts:68` — strict create body and list query validation; `:126` UUID-only correlation id for audit rows (`auditCorrelationId`).
- `apps/api/src/claim-policies/claim-policy-review-input.ts` — closed-schema review body validation, NFC reason check and inclusive date-range overlap predicate.
- `apps/api/src/claim-policies/claim-policies.filter.ts:32` — catch-all canonical error envelope and structured error logging with non-UUID correlation withholding.
- `apps/api/src/claim-policies/claim-policy-body-parser.ts:59` — route-scoped create (16 KB) and review (4 KB) JSON readers, registered in `applyBodyParsers` (`apps/api/src/body-parsers.ts`).
- `prisma/migrations/20261202150000_feat_clp_01_claim_policies/migration.sql:1` — A1 table, unique index, CHECK constraints.
- `prisma/migrations/20261203100000_feat_clp_01_claim_policy_review/migration.sql:1` — A2 review columns, expanded status CHECK and consistency CHECK.
- `docs/product-spec/contracts/openapi.yaml` — `/policies/claims` paths (including submit/approve/reject) and `ClaimPolicy*` schemas.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CLP-01-01 | A1. An author creates two policies for the same carrier and category. | 201 with DRAFT versions 1 then 2 and request correlation. One audit row per create holds structured fields and correlation but no source text. | integration, HTTP + PostgreSQL |
| AC-CLP-01-02 | A1. A body has an unknown key such as merchant_id, a bad enum, out-of-range days, empty or duplicate evidence, blank source or bad dates. | 400 VALIDATION_ERROR naming the field without echoing values; no row is written in any shop. | unit table + integration |
| AC-CLP-01-03 | A1. Requests without a session, a create without the author grant, and reads without the view grant. | 401 or 403 canonical error with meta.correlation_id and no data. A reader with the view grant gets 200. | integration, HTTP |
| AC-CLP-01-04 | A1. Another shop's owner reads a policy id of this shop, lists and creates its own. | Foreign, unknown and malformed ids give the same 404; the list holds only its own rows; its versions start at 1 and are invisible to the first shop. | integration, HTTP + PostgreSQL |
| AC-CLP-01-05 | A1. Filtered and paged list, invalid page size or filter, then detail read. | Rows filtered by carrier and category, newest version first; paging honoured; invalid values give 400; detail returns the stored version. | integration, HTTP + PostgreSQL |
| AC-CLP-01-06 | A1. A handler fails with a non-HTTP error such as a database error. | 500 INTERNAL_ERROR with meta.correlation_id and no message, stack or driver detail. | unit, exception filter |
| AC-CLP-01-07 | A2. Author submits a DRAFT; a different user with the approve grant approves it. | 200 PENDING_REVIEW then 200 APPROVED with submitted_*/reviewed_* set; one masked audit row per transition with correlation id and no free text. | HTTP + PostgreSQL |
| AC-CLP-01-08 | A2. Reviewer rejects a PENDING_REVIEW version with a reason; blank/over-long/control-char reason; unknown body key. | 200 REJECTED storing the reason; invalid bodies 400 VALIDATION_ERROR naming the field without echoing values; nothing written. | unit + HTTP |
| AC-CLP-01-09 | A2. The author (or submitter) tries to approve or reject their own version. | 403 SELF_REVIEW_FORBIDDEN; status unchanged; no audit row. | HTTP + PostgreSQL |
| AC-CLP-01-10 | A2. Approve, submit or reject from the wrong state (e.g. approve a DRAFT, approve twice). | 409 INVALID_STATE_TRANSITION; nothing written. | HTTP + PostgreSQL |
| AC-CLP-01-11 | A2. Approving a version whose effective range overlaps an APPROVED version of the same carrier and category (incl. open-ended). Non-overlapping and other-category versions approve fine. | 409 EFFECTIVE_RANGE_OVERLAP; no write. | unit (overlap predicate) + HTTP + PostgreSQL |
| AC-CLP-01-12 | A2. Missing session; missing grant per route; another shop's owner/approver submits, approves or rejects this shop's id; malformed id. | 401 / 403 canonical with meta.correlation_id; foreign, unknown and malformed ids give the same 404; nothing written in either shop. | HTTP + PostgreSQL |

## UI states

No UI in A1 or A2. The SCR-RATE-01 claim policy tab (list, create draft, review/approve, version history with source, author and status) is a later slice and consumes these operations.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Draft versions (merged) | Table, create/list/get API, contract, AC-01…06. About 400 production lines. |
| A2 — Review and activation (this branch) | Submit, approve by a different user with `reconciliation:approve_rate_policy`, reject; non-overlapping effective ranges per carrier and category; masked audit per transition; AC-07…12. |
| A3 — Effective selection | Resolve the effective approved version for a carrier, category and trigger date, and expose the deadline and evidence checklist to FEAT-CLM-01. |
| B — Screen | SCR-RATE-01 claim policy tab with version history. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on the unit rows.
- [x] T03 — Implement the A1 module, migration and contract; unit rows GREEN.
- [x] T04 — Merge Slice A1 after isolated gate and review.
- [x] T05 — Record D12–D15 and the A2 matrix (AC-CLP-01-07…12).
- [x] T06 — Add A2 migration, schema, OpenAPI contract and review service/routes/parser/filter.
- [x] T07 — Write A2 unit specs (observe RED then GREEN) and HTTP + PostgreSQL supertest.
- [ ] T08 — Run the A2 HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on every route; cross-tenant negative test per endpoint.
- [x] Audit metadata is structured and masked; free text is excluded.
- [x] No money values, external calls or hardcoded legal periods.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/claim-policies/claim-policy-review.unit.spec.ts src/claim-policies/claim-policy-review-tx.unit.spec.ts src/claim-policies/claim-policies.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-CLP-01-02 | `apps/api/src/claim-policies/claim-policies.unit.spec.ts:32` | RED with the unknown-key check removed: `actual: undefined, expected: 'merchant_id'`. GREEN: pass. |
| AC-CLP-01-06 | `apps/api/src/claim-policies/claim-policies.unit.spec.ts:77` | RED with the error text placed in the 500 message: marker found in the body. GREEN: pass. |
| AC-CLP-01-01…05 | `apps/api/src/claim-policies/claim-policies.supertest.spec.ts` | Written, not run locally (no database by rule). Run: `pnpm exec tsx --tsconfig tsconfig.json --test src/claim-policies/claim-policies.supertest.spec.ts` with an injected DATABASE_URL in the isolated gate. |
| AC-CLP-01-08 | `apps/api/src/claim-policies/claim-policy-review.unit.spec.ts:32` | RED with control-character check disabled: `actual: undefined, expected: 'reason'`. GREEN: pass (reason NFC/length/control-char, closed schema, 4 KB body parser). |
| AC-CLP-01-11 | `apps/api/src/claim-policies/claim-policy-review.unit.spec.ts:78` | RED with boundary overlap `<` instead of `<=`: `actual: false, expected: true`. GREEN: pass. |
| AC-CLP-01-09…12 | `apps/api/src/claim-policies/claim-policy-review.unit.spec.ts:154` | GREEN: filter preserves `SELF_REVIEW_FORBIDDEN`, `INVALID_STATE_TRANSITION`, `EFFECTIVE_RANGE_OVERLAP`, adds `next_action: LOGIN` on `SESSION_INVALID`, logs class name only and withholds non-UUID correlation IDs. |
| AC-CLP-01-11 (concurrency) | `apps/api/src/claim-policies/claim-policy-review-tx.unit.spec.ts:83` | Review round 1. RED before the fix: `actual: [ 'RepeatableRead' ], expected: [ 'ReadCommitted' ]`. GREEN: approval runs in READ COMMITTED with the order shop lock, actor lock, target lock, overlap read. |
| AC-CLP-01-09…12 (audit) | `apps/api/src/claim-policies/claim-policy-review-tx.unit.spec.ts:97` | Review round 1. RED before the fix: submit with correlation `0912345678` wrote `actual: '0912345678', expected: null` in `new_value.correlation_id`. GREEN: submit, approve and reject keep `null` (and `reason` null) for a non-UUID id and the UUID for a UUID id. |
| AC-CLP-01-08 (wire bound) | `apps/api/src/claim-policies/claim-policy-review-tx.unit.spec.ts:117` | Review round 1. RED before the fix: OpenAPI reject `maxLength` `actual: 500, expected: 2000`. GREEN: wire bound 2000 with the 500-after-NFC rule described; 1500 code points of conjoining Hangul jamo pass `rejectInput` as 500 NFC code points. |
| AC-CLP-01-07…12 | `apps/api/src/claim-policies/claim-policy-review.supertest.spec.ts` | Written, type-checked and registered in `apps/api/test-manifest/620-claim-policy-review.txt`; not run locally (no database by rule). Run in isolated gate with injected DATABASE_URL. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-CLP-01 --file docs/product-spec/work-items/FEAT-CLP-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/claim-policies/claim-policies.unit.spec.ts src/claim-policies/claim-policy-review.unit.spec.ts src/claim-policies/claim-policy-review-tx.unit.spec.ts src/claim-policies/claim-policies.supertest.spec.ts src/claim-policies/claim-policy-review.supertest.spec.ts
pnpm db:migrate:status
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

Drafts cannot be edited or deleted, and effective-version selection for claim deadline computation is deferred to Slice A3. The A2 HTTP + PostgreSQL supertest (`claim-policy-review.supertest.spec.ts`) and the A2 migration (`20261203100000_feat_clp_01_claim_policy_review`) were not executed locally because no local database is used during authoring; they must run in the isolated gate. Carrier deadline values themselves are shop-entered and sourced; Ship Dễ verifies nothing about their legal correctness (OI-004).
