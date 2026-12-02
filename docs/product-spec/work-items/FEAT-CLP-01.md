# FEAT-CLP-01 — Record a sourced claim policy per carrier and claim category

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CLP-01` |
| Feature ID | `FEAT-CLP-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 88, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`) and the carrier catalog codes (`FEAT-CAR-01`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, then Slice B1, 2026-12-02, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A wrong or unsourced deadline later costs a shop its recovery window; a leaked policy exposes negotiated contract terms of another shop. |
| Allowed paths | `apps/api/src/claim-policies/**`, one import line in `apps/api/src/app.module.ts`, the claim policy body reader registration in `apps/api/src/body-parsers.ts`, test registration in `apps/api/package.json`, `prisma/schema.prisma` (one model and one Merchant relation line), `prisma/migrations/20261202150000_feat_clp_01_claim_policies/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Slice B1 adds `apps/web/src/features/claim-policies/**`, `apps/web/src/app/reconciliation/rates/claims/page.tsx`, the `/reconciliation/rates` entry `apps/web/src/app/reconciliation/rates/page.tsx`, `apps/web/e2e/claim-policies*.ts` and their `testMatch` entry in `apps/web/playwright.interactions.config.ts`. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-clp-01-b1` |
| Implementation checkout | B1: `.worktrees/clp01-b1` from main `d5d495ed`. A1 was `.worktrees/clp01-a1` from main `7beca86c`. |
| Pull Request | A1: #723 (merged from `feat/feat-clp-01-a1`). B1: pending, proposed title `[FEAT-CLP-01] Slice B1: read claim policy versions with source and deadline`. |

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
6. **D6 — Masked audit.** Each create writes an `AuditLog` row in the same transaction with the structured fields and correlation ID, passed through `redactSensitiveData`. The free-text `source_reference` is excluded from audit metadata because it can contain contract or contact details.
7. **D7 — Errors.** The module has its own catch-all filter: only an error object with a string `code` and `message` passes through; other HTTP errors get a generic code (`HTTP_ERROR` unless the status maps to a canonical one, and any 5xx becomes 503 SERVICE_UNAVAILABLE), and any non-HTTP error becomes 500 INTERNAL_ERROR without detail. Every error carries `meta.correlation_id`; a 401 SESSION_INVALID without `next_action` (the shared in-transaction session recheck throws one) gets `next_action: "LOGIN"` as the SessionInvalid contract requires. Responses are `Cache-Control: private, no-store` on error. The create body is read by a route-scoped JSON reader registered in `applyBodyParsers` (`apps/api/src/body-parsers.ts`, used by `main.ts`) before the global JSON parser (the FEAT-ADR-01 pattern): a malformed, non-JSON or over 16 KB body gets the same canonical 400 or 413 envelope before authentication.
8. **D8 — No Idempotency-Key.** Creating a draft has no external effect; a retried POST creates another draft version, which is visible and harmless. The API convention requires the key only for external-effect commands.
9. **D9 — Malformed id.** A malformed, unknown or foreign id returns the same 404, so ids of other shops cannot be probed.
10. **D10 — Paging contract.** `page` is declared inline with maximum 100000 (as FEAT-CAR-07 `listWarehouses` does), matching the validator, and the list response `meta` declares the `page` and `page_size` it returns.
11. **D11 — Test database.** The HTTP + PostgreSQL spec uses the injected `DATABASE_URL`; only when `GITHUB_ACTIONS` is `true` (CI copies `.env.example`, does not export `DATABASE_URL` and starts its own PostgreSQL on localhost:5433) does it fall back to that runner URL. Anywhere else, `CI=1` included, it fails fast with `[FAIL_CLOSED]` when the URL is missing or unparseable, so it never writes fixtures to a developer database.
12. **D12 — B1 is the read part of the screen.** Slice B is split: B1 lists versions with filters, paging and a per-row detail (source, evidence, author, reviewer, status, effective range); B2 adds the create-draft form. B1 never offers a create button, so there is no fake primary action. The route is `/reconciliation/rates/claims`, a sub-route of the SCR-RATE-01 path `/reconciliation/rates`, so concurrent rate and settlement screens can own their own tabs without sharing a file. No rates screen exists on main, so `/reconciliation/rates` redirects to the Claim policy tab, the only tab built; the first other tab replaces that redirect with the tab shell.
13. **D13 — Errors show fixed text.** The client maps 400, 401, 403 and every other failure to fixed Vietnamese text and never shows the server message. The correlation ID shown comes from `meta.correlation_id`, then the `x-correlation-id` header, else a client-generated request ID (the API's CORS list does not allow sending one, so it is only shown for support). A 401 of any code, including `SESSION_INVALID`, calls `useAuth().logout()` first and then shows the sign-in panel; the page keeps that 401's correlation ID and shows it under the panel, because the list unmounts with the session. A 403 is a dedicated forbidden panel.
14. **D14 — Strict envelope.** A 200 answer is used only when `meta.correlation_id` is a non-empty string, `meta.page`/`meta.page_size` equal the request and `data` is an array whose every item matches the published closed `ClaimPolicy` shape: exactly its thirteen properties, UUID `id` and `created_by`, closed vocabularies, `status` DRAFT, 1–365 days, one to seven distinct evidence codes, real calendar dates (2026-02-30 fails a round trip) and a full RFC 3339 `created_at`. The day and evidence bounds are what the A1 API and its CHECK constraints enforce, so the `ClaimPolicy` response schema now declares them too (`minimum`/`maximum`, `minItems`/`maxItems`/`uniqueItems`); no row the contract allows is rejected. Anything else is an error state, never partial data.
15. **D15 — Newest query wins.** Every filter, page or retry is a new query; the previous request is aborted and its answer dropped. Paging is disabled while a query loads. The list has no total, so "next" is enabled only when a full page (50) came back; an empty later page offers "back".
16. **D16 — Author shown as user id.** The API returns `created_by` as a user id only. B1 shows it in monospace with the creation time; a name lookup needs a user read the accountant role may not have and is deferred. Reviewer shows "not yet" because every version is a DRAFT until A2.

## Author boundary and scope

In scope: the table and migration, `POST /api/v1/policies/claims`, `GET /api/v1/policies/claims` (filters `carrier_code`, `claim_category`, page/page_size) and `GET /api/v1/policies/claims/{id}`, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

Out of scope: editing or deleting a draft, approval and activation, effective-version resolution, deadline computation and reminders (FEAT-CLM-01, FEAT-COM-09), the SCR-RATE-01 claim policy tab, document upload of the source contract, and any carrier call.

## Business rules and edge cases

- The tenant comes only from the session. A body carrying `merchant_id` or any unknown key is rejected with 400 and nothing is written.
- Validation errors name the field and never echo submitted values.
- Impossible dates (2026-02-30) and `effective_to` before `effective_from` are rejected.
- Evidence lists are non-empty and duplicate-free.
- `source_reference` is required, trimmed, at most 512 characters and free of control characters (BR-CLM-01: every policy is sourced).
- Listing is bounded (default 50, max 200) and ordered by carrier, category, newest version first.

## API, event and data impact

New table `claim_policy_versions` (additive migration, unique `(merchant_id, carrier_code, claim_category, version)` which also serves the list order). New operations `createClaimPolicy`, `listClaimPolicies`, `getClaimPolicy` and schemas `ClaimPolicy*` in OpenAPI; generated types exported from `@shipde/contracts`. No outbox event, job or change to an existing operation.

## WHERE (key files)

- `apps/api/src/claim-policies/claim-policies.controller.ts:32` — routes, guards, permission per route and session tenant.
- `apps/api/src/claim-policies/claim-policies.service.ts:55` — versioned create under the shop lock and in-transaction author recheck with masked audit; scoped list and get.
- `apps/api/src/claim-policies/claim-policy-input.ts:68` — strict body and query validation.
- `apps/api/src/claim-policies/claim-policies.filter.ts:32` — catch-all canonical error envelope.
- `apps/api/src/claim-policies/claim-policy-body-parser.ts:59` — route-scoped create body reader, registered in `applyBodyParsers` (`apps/api/src/body-parsers.ts`).
- `prisma/migrations/20261202150000_feat_clp_01_claim_policies/migration.sql:1` — table, unique index, CHECK constraints.
- `docs/product-spec/contracts/openapi.yaml` — `/policies/claims` paths and `ClaimPolicy*` schemas.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CLP-01-01 | A1. An author creates two policies for the same carrier and category. | 201 with DRAFT versions 1 then 2 and request correlation. One audit row per create holds structured fields and correlation but no source text. | integration, HTTP + PostgreSQL |
| AC-CLP-01-02 | A1. A body has an unknown key such as merchant_id, a bad enum, out-of-range days, empty or duplicate evidence, blank source or bad dates. | 400 VALIDATION_ERROR naming the field without echoing values; no row is written in any shop. | unit table + integration |
| AC-CLP-01-03 | A1. Requests without a session, a create without the author grant, and reads without the view grant. | 401 or 403 canonical error with meta.correlation_id and no data. A reader with the view grant gets 200. | integration, HTTP |
| AC-CLP-01-04 | A1. Another shop's owner reads a policy id of this shop, lists and creates its own. | Foreign, unknown and malformed ids give the same 404; the list holds only its own rows; its versions start at 1 and are invisible to the first shop. | integration, HTTP + PostgreSQL |
| AC-CLP-01-05 | A1. Filtered and paged list, invalid page size or filter, then detail read. | Rows filtered by carrier and category, newest version first; paging honoured; invalid values give 400; detail returns the stored version. | integration, HTTP + PostgreSQL |
| AC-CLP-01-06 | A1. A handler fails with a non-HTTP error such as a database error. | 500 INTERNAL_ERROR with meta.correlation_id and no message, stack or driver detail. | unit, exception filter |
| AC-CLP-01-07 | B1. A reader opens the claim policy screen, filters by carrier and category, pages and opens a row. | Rows show carrier, category, version, DRAFT status, deadline after trigger and effective range; the detail shows source, evidence, author and no reviewer; filters and page go to the API; an empty filtered or later page offers clear or back. Keyboard and axe clean. | e2e, browser with stubbed API |
| AC-CLP-01-08 | B1. The API answers 400, 401 SESSION_INVALID, 403, 503 or 500, with or without meta. | Validation, sign-in (stored session dropped first), dedicated forbidden and retryable error states with fixed text and the meta, header or client correlation ID; server text never shown. | e2e, browser with stubbed API |
| AC-CLP-01-09 | B1. A 200 has a malformed item or mismatched page, or an older filter's answer arrives late. | Error state with no partial rows; the late answer never replaces the newest query. | e2e, browser with stubbed API |

## UI states

No UI in A1. B1 (`/reconciliation/rates/claims`, SCR-RATE-01 claim policy tab) covers loading (skeleton), empty (none yet, filtered, page past the end), data with an expandable detail per version, validation, forbidden, session expired and retryable error with correlation ID. The create-draft form is B2.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Draft versions (this branch) | Table, create/list/get API, contract, AC-01…06. About 400 production lines. |
| A2 — Review and activation | Submit, approve by a different user with `reconciliation:approve_rate_policy`, reject; non-overlapping effective ranges per carrier and category; masked audit per transition. |
| A3 — Effective selection | Resolve the effective approved version for a carrier, category and trigger date, and expose the deadline and evidence checklist to FEAT-CLM-01. |
| B1 — Read screen (this branch) | SCR-RATE-01 claim policy tab: list, filters, paging, per-version detail and every error state. AC-07…09. |
| B2 — Create draft | Draft form with field errors, locked while saving, no duplicate submit, 409 retry. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on the unit rows.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — B1: interaction specs, screen, causal RED per key behaviour.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on every route; cross-tenant negative test per endpoint.
- [x] Audit metadata is structured and masked; free text is excluded.
- [x] No money values, external calls or hardcoded legal periods.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/claim-policies/claim-policies.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-CLP-01-02 | `apps/api/src/claim-policies/claim-policies.unit.spec.ts:32` | RED with the unknown-key check removed: `actual: undefined, expected: 'merchant_id'`. GREEN: pass. |
| AC-CLP-01-06 | `apps/api/src/claim-policies/claim-policies.unit.spec.ts:77` | RED with the error text placed in the 500 message: marker found in the body. GREEN: pass. |
| AC-CLP-01-07 | `apps/web/e2e/claim-policies.interactions.spec.ts` | GREEN: 4 passed (axe clean on the opened detail). |
| AC-CLP-01-08 | `apps/web/e2e/claim-policies-errors.interactions.spec.ts` | RED with `logout` not called on 401: sign-in panel missing. RED with the server message used as error text: the 403, 503, 500 and 400 tests fail. RED with the header correlation ignored: the 503 test fails. GREEN: pass. |
| AC-CLP-01-09 | both interaction specs | RED with no abort on cleanup: the late GHN answer replaced GHTK. RED with the item and page checks removed: unknown-status and page-mismatch tests fail. GREEN: pass. |
| Review round 1 (Codex, `b17751f0`) | finding checks, not committed | P1-1 decoder: a scratch check of `decodeListBody` with 11 bodies; at `b17751f0` 8 fail (2026-02-30, `created_at` "yesterday" and date-only, malformed `id` and `created_by`, extra `merchant_id`, missing `meta.correlation_id`, duplicate evidence), all pass after. P1-2 bounds: a check that the response `ClaimPolicy` declares the decoder's day and evidence bounds is RED on the `b17751f0` OpenAPI (no bounds) and GREEN after. P1-3: the 401 interaction test, now asserting `corr-401` beside the sign-in panel (AC-CLP-01-08), is RED with the old page (element not found) and GREEN after. P1-4: importing `/reconciliation/rates/page.tsx` fails with `ERR_MODULE_NOT_FOUND` before and throws `NEXT_REDIRECT;replace;/reconciliation/rates/claims;307` after. |
| Review round 2 (Codex, `6b650e77`) | finding check, not committed | P1 RFC 3339 `created_at`: a scratch check runs `isClaimPolicy` on 6 valid timestamps (lowercase `t`/`z`, a 10-digit and a 12-digit fraction, a one-digit fraction with `+07:00`, a leap day) and 11 invalid ones (2026-02-30, 2025-02-29, month 13, hour 24, minute 60, second 61, no offset, empty fraction, `+24:00`, `+0700`, a space separator), and `formatTimestamp` on the valid ones. At `6b650e77` 4 valid timestamps are rejected (RED); after the fix (case-insensitive `T`/`Z`, any fraction length; `formatTimestamp` upper-cases and trims the fraction to milliseconds before `Date` parsing) all 17 checks pass (GREEN). |
| AC-CLP-01-01…05 | `apps/api/src/claim-policies/claim-policies.supertest.spec.ts` | Written, not run locally (no database by rule). Run: `pnpm exec tsx --tsconfig tsconfig.json --test src/claim-policies/claim-policies.supertest.spec.ts` with an injected DATABASE_URL in the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-CLP-01 --file docs/product-spec/work-items/FEAT-CLP-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/claim-policies/claim-policies.unit.spec.ts src/claim-policies/claim-policies.supertest.spec.ts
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

## Residual limitations

Drafts cannot be edited, approved or used yet (A2/A3). B1 has no create form (B2) and shows the author as a user id (D16); the screen is reached by URL (`/reconciliation/rates` opens it), as the app shell has no reconciliation navigation yet. B1 was verified in Chromium against a stubbed API, not the live API. The HTTP + PostgreSQL suite and the migration were not executed locally. Carrier deadline values themselves are shop-entered and sourced; Ship Dễ verifies nothing about their legal correctness (OI-004).

Cross-module follow-up: `RbacService.lockAndAuthorizeActor` throws 401 SESSION_INVALID without `next_action: "LOGIN"`; this module's filter adds it (D7), but the shared RBAC exception should carry it for every caller.
