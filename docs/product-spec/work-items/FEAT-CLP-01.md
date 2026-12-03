# FEAT-CLP-01 — Record a sourced claim policy per carrier and claim category

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CLP-01` |
| Feature ID | `FEAT-CLP-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 88, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`) and the carrier catalog codes (`FEAT-CAR-01`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, then Slice B1, 2026-12-02; Slice B2, 2026-12-03); `GEMINI` (Slice A2, 2026-12-02, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A wrong or unsourced deadline later costs a shop its recovery window; a leaked policy exposes negotiated contract terms of another shop. |
| Allowed paths | `apps/api/src/claim-policies/**`, one import line in `apps/api/src/app.module.ts`, the claim policy create and review body reader registrations in `apps/api/src/body-parsers.ts`, test registration in `apps/api/package.json` and `apps/api/test-manifest/620-claim-policy-review.txt`, `prisma/schema.prisma` (`ClaimPolicyVersion` model and Merchant relation), `prisma/migrations/20261202150000_feat_clp_01_claim_policies/`, `prisma/migrations/20261203100000_feat_clp_01_claim_policy_review/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Slice B1 adds `apps/web/src/features/claim-policies/**`, `apps/web/src/app/reconciliation/rates/claims/page.tsx`, the `/reconciliation/rates` entry `apps/web/src/app/reconciliation/rates/page.tsx`, `apps/web/e2e/claim-policies*.ts` and their `testMatch` entry in `apps/web/playwright.interactions.config.ts`. Slice A2 touches the B1 files `apps/web/src/features/claim-policies/{claim-policies-api.ts,labels.ts,ClaimPolicyRow.tsx}`, `apps/web/src/app/reconciliation/rates/claims/page.tsx` and `apps/web/e2e/claim-policies*.ts` only so the screen reads the A2 policy shape (D21). Slice B2 adds create-draft files under `apps/web/src/features/claim-policies/**` (exporting the trigger and evidence lists from `claim-policies-api.ts` and mounting the create action in `ClaimPolicyList.tsx`), `apps/web/e2e/claim-policies-create.interactions.spec.ts` and `apps/web/e2e/claim-policies-session.interactions.spec.ts` (review round 1), the request helper `session-request.ts` (review round 2), the stored-token checks in the B1 `useClaimPolicies.ts` and the replaced-session state in `ClaimPolicyList.tsx`, default `/me` and `/roles` stubs in `apps/web/e2e/claim-policies-harness.ts` and their `testMatch` entries. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-clp-01-b2-create-draft` |
| Implementation checkout | B2: `.worktrees/clp01b2` from main `3a5a3a11`. A2 was `.worktrees/clp01-a2` from main `ab248e6e`. B1 was `.worktrees/clp01-b1` from main `d5d495ed`; A1 was `.worktrees/clp01-a1` from main `7beca86c`. |
| Pull Request | A1: #723 (merged from `feat/feat-clp-01-a1`). B1: #740 (merged from `feat/feat-clp-01-b1`). A2: #785 (merged from `feat/feat-clp-01-a2`). B2: pending, proposed title `[FEAT-CLP-01] Slice B2: create a claim policy draft from the claim policy tab`. |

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
12. **D12 — B1 is the read part of the screen.** Slice B is split: B1 lists versions with filters, paging and a per-row detail (source, evidence, author, reviewer, status, effective range); B2 adds the create-draft form. B1 never offers a create button, so there is no fake primary action (B2 adds it under D22). The route is `/reconciliation/rates/claims`, a sub-route of the SCR-RATE-01 path `/reconciliation/rates`, so concurrent rate and settlement screens can own their own tabs without sharing a file. No rates screen exists on main, so `/reconciliation/rates` redirects to the Claim policy tab, the only tab built; the first other tab replaces that redirect with the tab shell.
13. **D13 — Errors show fixed text.** The client maps 400, 401, 403 and every other failure to fixed Vietnamese text and never shows the server message. The correlation ID shown comes from `meta.correlation_id`, then the `x-correlation-id` header, else a client-generated request ID (the API's CORS list does not allow sending one, so it is only shown for support). A 401 of any code, including `SESSION_INVALID`, calls `useAuth().logout()` first and then shows the sign-in panel; the page keeps that 401's correlation ID and shows it under the panel, because the list unmounts with the session. A 403 is a dedicated forbidden panel.
14. **D14 — Strict envelope.** A 200 answer is used only when `meta.correlation_id` is a non-empty string, `meta.page`/`meta.page_size` equal the request and `data` is an array whose every item matches the published closed `ClaimPolicy` shape: exactly its eighteen properties (D21), UUID `id` and `created_by`, closed vocabularies, one of the four `ClaimPolicyStatus` values, 1–365 days, one to seven distinct evidence codes, real calendar dates (2026-02-30 fails a round trip) and a full RFC 3339 `created_at`. The day and evidence bounds are what the A1 API and its CHECK constraints enforce, so the `ClaimPolicy` response schema now declares them too (`minimum`/`maximum`, `minItems`/`maxItems`/`uniqueItems`); no row the contract allows is rejected. Anything else is an error state, never partial data.
15. **D15 — Newest query wins.** Every filter, page or retry is a new query; the previous request is aborted and its answer dropped. Paging is disabled while a query loads. The list has no total, so "next" is enabled only when a full page (50) came back; an empty later page offers "back".
16. **D16 — Author shown as user id.** The API returns `created_by` as a user id only. B1 shows it in monospace with the creation time; a name lookup needs a user read the accountant role may not have and is deferred. Before A2 the reviewer always showed "not yet"; D21 shows the submitter and reviewer ids once set.
17. **D17 — A2 review lifecycle and idempotency.** Slice A2 adds `POST /api/v1/policies/claims/{id}/submit`, `POST /api/v1/policies/claims/{id}/approve` and `POST /api/v1/policies/claims/{id}/reject`. Lifecycle is `DRAFT` → `PENDING_REVIEW` → `APPROVED` or `REJECTED`; both `APPROVED` and `REJECTED` are terminal for A2 (changing a policy means creating a new draft version). Every transition uses a state-guarded conditional update (`where: { id, merchant_id, status: <expected> }`); a repeated submit, approve or reject returns 409 `INVALID_STATE_TRANSITION` (`retryable: false`) without mutating state. Because review transitions have no external side effect, no `Idempotency-Key` header is required (consistent with D8).
18. **D18 — Separation of duties and check order.** Per `RBAC-APPROVAL-MATRIX.md`, `approve` and `reject` require `reconciliation:approve_rate_policy` and refuse any actor whose `userId` matches `created_by` or `submitted_by` with 403 `SELF_REVIEW_FORBIDDEN`. The check runs inside the review transaction against the locked row after `RbacService.lockAndAuthorizeActor(tx, actor, [permission])` and after checking that the row is in `PENDING_REVIEW` (so approving a DRAFT or repeating an approval always returns 409 `INVALID_STATE_TRANSITION`).
19. **D19 — Overlap serialization without `btree_gist`.** PostgreSQL exclusion constraints on `(merchant_id, carrier_code, claim_category, daterange(effective_from, effective_to, '[]'))` require the `btree_gist` extension, which is not installed in the Ship Dễ schema. Instead, every transition runs in a `READ COMMITTED` transaction whose first statement locks the shop row (`merchants ... FOR NO KEY UPDATE`, identical lock order to A1), so transitions of one shop run one at a time; it then authorizes the actor, locks all rows for `(merchant_id, carrier_code, claim_category)` in deterministic `id` order (`FOR UPDATE`), and evaluates inclusive date-range overlap against `APPROVED` rows before updating. Each statement after the lock reads a fresh snapshot, so the overlap read sees every approval committed before the lock was granted. `RepeatableRead` is not used: its snapshot is fixed by the lock statement before the wait ends, and a version created, submitted and approved during that wait is neither visible nor locked, so no serialization failure would occur and two overlapping versions could both be approved (review round 1). Deadlocks are retried up to 3 attempts.
20. **D20 — Review input, 4 KB route reader, audit and error logging.** `submit` and `approve` accept an empty body or `{}` and reject any key; `reject` requires `{ "reason": string }` (closed schema via `Object.hasOwn`, NFC-normalized, non-blank after trim, 1–500 Unicode code points after NFC stored untrimmed; the OpenAPI wire `maxLength` is 2000 (4 × 500) so decomposed input that is ≤ 500 code points after NFC is not refused by schema validation, no Unicode control characters `\p{Cc}`). A route-scoped 4 KB JSON reader is registered in `applyBodyParsers` before the global parser so malformed JSON or payloads > 4 KB return the canonical 400/413 envelope with `meta.correlation_id`. Transitions write masked `AuditLog` rows (`CLAIM_POLICY_SUBMITTED`, `CLAIM_POLICY_APPROVED`, `CLAIM_POLICY_REJECTED`) with structured metadata only (`reason_present: true` on reject, never raw `reason` or `source_reference`); `correlation_id` in `new_value` and `reason` is kept only when it is a UUID, else `null`. Unexpected filter errors emit one structured log line via `formatStructuredLog` with class name only and withhold any non-UUID correlation id as `withheld:<randomUUID()>`.

22. **D22 — B2 create-draft form and retry rules.** The claim policy tab offers "Tạo bản nháp" only when `reconciliation:author_rate_policy` is granted, resolved as the app shell does (GET `/me` and `/roles`, then `resolveRolePermissions`, strictly decoded); a 403 hides it, an unreadable answer offers a re-check, and the API still decides. The form opens in the shared `Sheet`, checks the A1 create rules before sending (closed selects, 1–365 whole days, at least one evidence code, a trimmed source of 1–512 code points without control characters, real dates, `effective_to` empty or not before `effective_from`) and shows fixed Vietnamese text per field, focusing the first invalid one; a 400 marks the fields the API names with the same fixed text and never shows the server message. Pressing save freezes the body into a command; while it is sending or its outcome is unknown, every field and the save button are disabled, and a ref refuses a second submit (Enter) before React re-renders. Only 400 and 409 settle a command (nothing was written); a 409 `CONFLICT` (the D2 version race) also reloads the list, and the next save is a new command. Any other answer (5xx, network loss, 413, or a 201 that is not the closed `ClaimPolicy` DRAFT matching every sent field) keeps the frozen command, reloads the list and offers "Thử lại", which resends the identical body. Per D8 the API takes no `Idempotency-Key`, so none is sent: the unknown-outcome text says the draft may exist and that a retry may add another draft version (visible and harmless, D8). A 403 locks creating for the session as soon as its status line arrives and offers no retry: the open form shows the lock at once, even while the body is still pending, with the `x-correlation-id` header if present (else the client request id), replaced by the body's `meta.correlation_id` when it arrives; a later 403 does not settle an earlier unknown outcome. A 401 logs out (D13) only when this tab's token is still the stored token; a 401 for a token another tab already replaced locks the form with a reload hint and leaves the newer sign-in. The same rule holds for every request on the tab (review round 1): the list read, the list refresh after a create outcome and the create itself never start with a token that is no longer stored (the list shows a replaced-session state with a reload hint, the form locks), and a list 401 logs out only while its token is still the stored one. Since review round 2 every request of the feature (list, refresh, create, permission check `/me` and `/roles`, including "Kiểm tra lại quyền") goes through one helper, `session-request.ts`, which sends nothing unless the token is the stored one, re-checks it when the status line and again when the body arrive (a late answer for a replaced token is never used), and reports a 401 as a logout only for the still-stored token; a replaced token gives a replaced-session state (the list panel, the form lock, or a reload hint in place of the create action). A create answered after the swap keeps the command and says the draft may exist. A permission-check 401 for the stored token logs out. Since review round 3 the permission check judges `/me` and `/roles` one by one as each answers (never `Promise.all`): the first decisive outcome wins, with precedence a 401 for the stored token (logs out at once with its correlation ID, without waiting for the other request) > replaced token > 403 (at its status line) > anything else; while a 401 status line waits for its own body, lower outcomes wait for it. Only when both requests have settled with nothing decisive is the answer the resolved role or `unknown` (re-check offered); the request that lost is aborted. State lives in the list, which mounts with `key={token}`, so nothing is kept in module memory or outlives its session. A confirmed 201 closes the form, empties it, shows the new version with its correlation ID and reloads the list.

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

21. **D21 — B1 reads the A2 shape (merge with main).** B1 (#740) merged first and decoded only the thirteen-property DRAFT shape. With A2 the decoder requires all eighteen `ClaimPolicy` properties and still rejects any other key: `status` one of DRAFT, PENDING_REVIEW, APPROVED, REJECTED; `submitted_by`/`reviewed_by` null or a UUID; `submitted_at`/`reviewed_at` null or a full RFC 3339 date-time on a real day; `review_note` null or a string of at most 500 code points (the contract `maxLength`). The row shows a status badge (Bản nháp warn, Chờ duyệt info, Đã duyệt ok, Bị từ chối risk); the detail shows the submitter and reviewer ids with their times when set, the reject reason when present, and a status-specific "not yet" text otherwise. The screen offers no submit, approve or reject action; those belong to a later slice.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CLP-01-01 | A1. An author creates two policies for the same carrier and category. | 201 with DRAFT versions 1 then 2 and request correlation. One audit row per create holds structured fields and correlation but no source text. | integration, HTTP + PostgreSQL |
| AC-CLP-01-02 | A1. A body has an unknown key such as merchant_id, a bad enum, out-of-range days, empty or duplicate evidence, blank source or bad dates. | 400 VALIDATION_ERROR naming the field without echoing values; no row is written in any shop. | unit table + integration |
| AC-CLP-01-03 | A1. Requests without a session, a create without the author grant, and reads without the view grant. | 401 or 403 canonical error with meta.correlation_id and no data. A reader with the view grant gets 200. | integration, HTTP |
| AC-CLP-01-04 | A1. Another shop's owner reads a policy id of this shop, lists and creates its own. | Foreign, unknown and malformed ids give the same 404; the list holds only its own rows; its versions start at 1 and are invisible to the first shop. | integration, HTTP + PostgreSQL |
| AC-CLP-01-05 | A1. Filtered and paged list, invalid page size or filter, then detail read. | Rows filtered by carrier and category, newest version first; paging honoured; invalid values give 400; detail returns the stored version. | integration, HTTP + PostgreSQL |
| AC-CLP-01-06 | A1. A handler fails with a non-HTTP error such as a database error. | 500 INTERNAL_ERROR with meta.correlation_id and no message, stack or driver detail. | unit, exception filter |
| AC-CLP-01-07 | B1. A reader opens the claim policy screen, filters by carrier and category, pages and opens a row. | Rows show carrier, category, version, status label (DRAFT, PENDING_REVIEW, APPROVED or REJECTED), deadline after trigger and effective range; the detail shows source, evidence, author, submitter and reviewer when set (else "not yet") and any reject reason; filters and page go to the API; an empty filtered or later page offers clear or back. Keyboard and axe clean. | e2e, browser with stubbed API |
| AC-CLP-01-08 | B1. The API answers 400, 401 SESSION_INVALID, 403, 503 or 500, with or without meta. | Validation, sign-in (stored session dropped first), dedicated forbidden and retryable error states with fixed text and the meta, header or client correlation ID; server text never shown. | e2e, browser with stubbed API |
| AC-CLP-01-09 | B1. A 200 has a malformed item or mismatched page, or an older filter's answer arrives late. | Error state with no partial rows; the late answer never replaces the newest query. | e2e, browser with stubbed API |
| AC-CLP-01-10 | A2. Author submits a DRAFT; a different user with the approve grant approves it. | 200 PENDING_REVIEW then 200 APPROVED with submitted_*/reviewed_* set; one masked audit row per transition with correlation id and no free text. | HTTP + PostgreSQL |
| AC-CLP-01-11 | A2. Reviewer rejects a PENDING_REVIEW version with a reason; blank/over-long/control-char reason; unknown body key. | 200 REJECTED storing the reason; invalid bodies 400 VALIDATION_ERROR naming the field without echoing values; nothing written. | unit + HTTP |
| AC-CLP-01-12 | A2. The author (or submitter) tries to approve or reject their own version. | 403 SELF_REVIEW_FORBIDDEN; status unchanged; no audit row. | HTTP + PostgreSQL |
| AC-CLP-01-13 | A2. Approve, submit or reject from the wrong state (e.g. approve a DRAFT, approve twice). | 409 INVALID_STATE_TRANSITION; nothing written. | HTTP + PostgreSQL |
| AC-CLP-01-14 | A2. Approving a version whose effective range overlaps an APPROVED version of the same carrier and category (incl. open-ended). Non-overlapping and other-category versions approve fine. | 409 EFFECTIVE_RANGE_OVERLAP; no write. | unit (overlap predicate) + HTTP + PostgreSQL |
| AC-CLP-01-15 | A2. Missing session; missing grant per route; another shop's owner/approver submits, approves or rejects this shop's id; malformed id. | 401 / 403 canonical with meta.correlation_id; foreign, unknown and malformed ids give the same 404; nothing written in either shop. | HTTP + PostgreSQL |
| AC-CLP-01-16 | B2. A reader without the author grant opens the tab; an author opens the form, saves it empty, fixes the fields and saves. | No create action without the grant (an unreadable check offers a re-check). An empty save lists every invalid field with fixed text and focuses the first; a valid save sends exactly one POST with the trimmed body and evidence in checklist order, locks every field while pending, ignores Enter and a second submit, then closes, shows the new version with its correlation ID and reloads the list. Axe clean. | e2e, browser with stubbed API |
| AC-CLP-01-17 | B2. The create answers 503 without meta, or a 201 that is not the version sent; the user closes, reopens and retries. | Unknown-outcome text with the header or client correlation ID; fields stay locked; the retry sends the identical body and succeeds; server text never shown. | e2e, browser with stubbed API |
| AC-CLP-01-18 | B2. The create answers 400 naming `source_reference`, then 409 CONFLICT. | 400 marks the named field with fixed text and unlocks; editing clears it. 409 says another version was just created, reloads the list and unlocks; the next save is a new POST. | e2e, browser with stubbed API |
| AC-CLP-01-19 | B2. The create answers 403, or 401 for the stored token, or 401 after another tab replaced the stored token. | 403 locks creating for the session with its correlation ID and no retry. A 401 for the stored token drops the session and shows sign-in with its correlation ID; a 401 for a replaced token keeps the newer token and locks with a reload hint. A 403 whose body stalls shows the lock with the header correlation ID at once, then the body's ID. A save, list read or post-create refresh after another tab replaced the token sends nothing and keeps the newer token; a list 401 for a replaced token keeps it too. | e2e, browser with stubbed API |

## UI states

No UI in A1 or A2. B1 (`/reconciliation/rates/claims`, SCR-RATE-01 claim policy tab) covers loading (skeleton), empty (none yet, filtered, page past the end), data with an expandable detail per version, validation, forbidden, session expired and retryable error with correlation ID. B2 adds the create-draft form in a sheet: field errors, saving (locked), unknown outcome with retry, conflict, locked (403) and replaced-session states (D22).

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Draft versions (merged) | Table, create/list/get API, contract, AC-01…06. About 400 production lines. |
| A2 — Review and activation (this branch) | Submit, approve by a different user with `reconciliation:approve_rate_policy`, reject; non-overlapping effective ranges per carrier and category; masked audit per transition; AC-10…15. |
| A3 — Effective selection | Resolve the effective approved version for a carrier, category and trigger date, and expose the deadline and evidence checklist to FEAT-CLM-01. |
| B1 — Read screen (merged, #740) | SCR-RATE-01 claim policy tab: list, filters, paging, per-version detail and every error state. AC-07…09. |
| B2 — Create draft (this branch) | Draft form with field errors, locked while saving, no duplicate submit, frozen-command retry and 409 handling (D22). AC-16…19. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on the unit rows.
- [x] T03 — Implement the A1 module, migration and contract; unit rows GREEN.
- [x] T04 — Merge Slice A1 after isolated gate and review.
- [x] T05 — Record D17–D20 and the A2 matrix (AC-CLP-01-10…15).
- [x] T06 — Add A2 migration, schema, OpenAPI contract and review service/routes/parser/filter.
- [x] T07 — Write A2 unit specs (observe RED then GREEN) and HTTP + PostgreSQL supertest.
- [ ] T08 — Run the A2 HTTP + PostgreSQL suite in the isolated gate.
- [x] T09 — B1: interaction specs, screen, causal RED per key behaviour.
- [x] T10 — B2: record D22 and AC-CLP-01-16…19; create-draft form, interaction spec, causal RED per key behaviour.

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
| AC-CLP-01-07 | `apps/web/e2e/claim-policies.interactions.spec.ts` | GREEN: 4 passed (axe clean on the opened detail). A2 merge (D21): the A2-status test shows Đã duyệt, Chờ duyệt and Bị từ chối, the submitter, reviewer and reject reason, no review action, axe clean; GREEN. |
| AC-CLP-01-08 | `apps/web/e2e/claim-policies-errors.interactions.spec.ts` | RED with `logout` not called on 401: sign-in panel missing. RED with the server message used as error text: the 403, 503, 500 and 400 tests fail. RED with the header correlation ignored: the 503 test fails. GREEN: pass. |
| AC-CLP-01-09 | both interaction specs | RED with no abort on cleanup: the late GHN answer replaced GHTK. RED with the item and page checks removed: unknown-status and page-mismatch tests fail. GREEN: pass. A2 merge (D21): RED with the B1 decoder restored, 7 of 17 claim-policy interaction tests fail (every eighteen-property answer is an error state), and the B1 fixture fails `tsc`; after it, an unknown policy key, a 2026-02-30 `reviewed_at`, a 501-character `review_note` and a missing `review_note` are still error states; GREEN. |
| Review round 1 (Codex, `b17751f0`) | finding checks, not committed | P1-1 decoder: a scratch check of `decodeListBody` with 11 bodies; at `b17751f0` 8 fail (2026-02-30, `created_at` "yesterday" and date-only, malformed `id` and `created_by`, extra `merchant_id`, missing `meta.correlation_id`, duplicate evidence), all pass after. P1-2 bounds: a check that the response `ClaimPolicy` declares the decoder's day and evidence bounds is RED on the `b17751f0` OpenAPI (no bounds) and GREEN after. P1-3: the 401 interaction test, now asserting `corr-401` beside the sign-in panel (AC-CLP-01-08), is RED with the old page (element not found) and GREEN after. P1-4: importing `/reconciliation/rates/page.tsx` fails with `ERR_MODULE_NOT_FOUND` before and throws `NEXT_REDIRECT;replace;/reconciliation/rates/claims;307` after. |
| Review round 2 (Codex, `6b650e77`) | finding check, not committed | P1 RFC 3339 `created_at`: a scratch check runs `isClaimPolicy` on 6 valid timestamps (lowercase `t`/`z`, a 10-digit and a 12-digit fraction, a one-digit fraction with `+07:00`, a leap day) and 11 invalid ones (2026-02-30, 2025-02-29, month 13, hour 24, minute 60, second 61, no offset, empty fraction, `+24:00`, `+0700`, a space separator), and `formatTimestamp` on the valid ones. At `6b650e77` 4 valid timestamps are rejected (RED); after the fix (case-insensitive `T`/`Z`, any fraction length; `formatTimestamp` upper-cases and trims the fraction to milliseconds before `Date` parsing) all 17 checks pass (GREEN). |
| Review round 1 (Codex, `b523696e`, CHANGES_REQUIRED) | `apps/web/e2e/claim-policies-session.interactions.spec.ts` | P1 refresh logout: RED at `b523696e`, the post-create refresh and a list 401 after another tab swapped the token both showed the sign-in panel (newer token wiped); the save-after-swap test sent a POST. P1 stalled 403: RED, the open form kept "Đang lưu bản nháp…" and no `draft-outcome`. Fix: `isStoredToken` guards every list/refresh/create start and every 401 logout; the form shows a lock regardless of `sending`, with the header id from the status line. GREEN: 4 passed; all claim-policies specs 30 passed (`--workers=1`). |
| Review round 2 (Codex, `c3ffe3f6`, CHANGES_REQUIRED) | `apps/web/e2e/claim-policies-session.interactions.spec.ts` | P1 permission re-check: RED at `c3ffe3f6`, with the first `/me` answering 503, the token swapped and "Kiểm tra lại quyền" clicked, `/me` and `/roles` went out with the old token and no replaced-session state appeared (`draft-session-replaced` not found). Fix: every fetch in the feature goes through `sessionRequest` (stored-token check before sending, at the status line and after the body; 401 logs out only for the stored token). GREEN: all claim-policies specs 31 passed (`--workers=1`). |
| Review round 3 (Codex, `14ce300e`, CHANGES_REQUIRED) | `apps/web/e2e/claim-policies-session.interactions.spec.ts` | P1 lost 401: RED at `14ce300e`, with `/me` answering a complete 401 and `/roles` failing at the network layer, or never answering, no sign-in panel appeared (`signed-out` not found; the first showed the re-check, the second stayed checking). Fix: `loadAuthorAccess` judges each request as it answers (`Promise.allSettled` for the final step only, per-request `onStatus`), 401 > replaced > 403 > other. GREEN: both repros pass; all claim-policies specs 33 passed (`--workers=1`). |
| AC-CLP-01-16…19 | `apps/web/e2e/claim-policies-create.interactions.spec.ts` | GREEN: 9 passed; with the B1 specs 26 passed (`--workers=1`). RED, each mutation reverted after: treating 503 as settled fails the unknown-outcome and mismatched-201 tests; logging out on any 401 fails the replaced-token test; accepting any DRAFT 201 fails the mismatched-201 test; removing the in-flight ref and the frozen submit guard sends a second POST on Enter/requestSubmit; keeping the status-line 403 lock showed the client request id instead of `corr-403`. |
| AC-CLP-01-01…05 | `apps/api/src/claim-policies/claim-policies.supertest.spec.ts` | Written, not run locally (no database by rule). Run: `pnpm exec tsx --tsconfig tsconfig.json --test src/claim-policies/claim-policies.supertest.spec.ts` with an injected DATABASE_URL in the isolated gate. |
| AC-CLP-01-11 | `apps/api/src/claim-policies/claim-policy-review.unit.spec.ts:32` | RED with control-character check disabled: `actual: undefined, expected: 'reason'`. GREEN: pass (reason NFC/length/control-char, closed schema, 4 KB body parser). |
| AC-CLP-01-14 | `apps/api/src/claim-policies/claim-policy-review.unit.spec.ts:78` | RED with boundary overlap `<` instead of `<=`: `actual: false, expected: true`. GREEN: pass. |
| AC-CLP-01-12…15 | `apps/api/src/claim-policies/claim-policy-review.unit.spec.ts:154` | GREEN: filter preserves `SELF_REVIEW_FORBIDDEN`, `INVALID_STATE_TRANSITION`, `EFFECTIVE_RANGE_OVERLAP`, adds `next_action: LOGIN` on `SESSION_INVALID`, logs class name only and withholds non-UUID correlation IDs. |
| AC-CLP-01-14 (concurrency) | `apps/api/src/claim-policies/claim-policy-review-tx.unit.spec.ts:83` | Review round 1. RED before the fix: `actual: [ 'RepeatableRead' ], expected: [ 'ReadCommitted' ]`. GREEN: approval runs in READ COMMITTED with the order shop lock, actor lock, target lock, overlap read. |
| AC-CLP-01-12…15 (audit) | `apps/api/src/claim-policies/claim-policy-review-tx.unit.spec.ts:97` | Review round 1. RED before the fix: submit with correlation `0912345678` wrote `actual: '0912345678', expected: null` in `new_value.correlation_id`. GREEN: submit, approve and reject keep `null` (and `reason` null) for a non-UUID id and the UUID for a UUID id. |
| AC-CLP-01-11 (wire bound) | `apps/api/src/claim-policies/claim-policy-review-tx.unit.spec.ts:117` | Review round 1. RED before the fix: OpenAPI reject `maxLength` `actual: 500, expected: 2000`. GREEN: wire bound 2000 with the 500-after-NFC rule described; 1500 code points of conjoining Hangul jamo pass `rejectInput` as 500 NFC code points. |
| AC-CLP-01-10…15 | `apps/api/src/claim-policies/claim-policy-review.supertest.spec.ts` | Written, type-checked and registered in `apps/api/test-manifest/620-claim-policy-review.txt`; not run locally (no database by rule). Run in isolated gate with injected DATABASE_URL. |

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
# Slice B1
pnpm --filter @shipde/web typecheck
pnpm --filter @shipde/web lint
pnpm lint:style-money
pnpm --filter @shipde/web test
pnpm --filter @shipde/web test:interactions --workers=1
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.
- B2 review round 1 (Codex, `b523696e`): CHANGES_REQUIRED, two P1 (a post-create list refresh with a replaced token could log out the newer session; a stalled 403 body kept the open form saving). Both fixed (D22, AC-CLP-01-19).
- B2 review round 2 (Codex, `c3ffe3f6`): CHANGES_REQUIRED, one P1 (the permission re-check sent `/me` and `/roles` with a replaced token). Fixed for the whole class: one request helper for every fetch of the feature (D22).
- B2 review round 3 (Codex, `14ce300e`): CHANGES_REQUIRED, one P1 (`loadAuthorAccess` awaited `/me` and `/roles` with `Promise.all`, so a `/roles` network failure or stall hid a `/me` 401). Fixed: each request is judged as it answers, a 401 for the stored token signs out at once (D22); no other place in the feature combines requests. Round 4: pending.

## Residual limitations

Drafts cannot be edited or deleted, and effective-version selection for claim deadline computation is deferred to Slice A3. The B2 create form was verified in Chromium against a stubbed API only. B1 shows the author as a user id (D16); the screen is reached by URL (`/reconciliation/rates` opens it), as the app shell has no reconciliation navigation yet. B1 was verified in Chromium against a stubbed API, not the live API. The A1 HTTP + PostgreSQL suite and migration, the A2 HTTP + PostgreSQL supertest (`claim-policy-review.supertest.spec.ts`) and the A2 migration (`20261203100000_feat_clp_01_claim_policy_review`) were not executed locally because no local database is used during authoring; they must run in the isolated gate. Carrier deadline values themselves are shop-entered and sourced; Ship Dễ verifies nothing about their legal correctness (OI-004).

Merge note (2026-12-03, A2 merged with main after B1 #740): the B1 decoder and screen now read the A2 `ClaimPolicy` shape (D21); review actions on the screen are a later slice.

Cross-module follow-up: `RbacService.lockAndAuthorizeActor` throws 401 SESSION_INVALID without `next_action: "LOGIN"`; this module's filter adds it (D7), but the shared RBAC exception should carry it for every caller.
