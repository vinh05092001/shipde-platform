# FEAT-CLM-01 — Compute a claim deadline from the approved policy and the right trigger event

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CLM-01` |
| Feature ID | `FEAT-CLM-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 119, S10, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses the merged claim policy table and vocabularies (`FEAT-CLP-01` A1 #723, B1 #740), sessions and RBAC (`FEAT-RBAC-01`), the carrier alias normaliser (`FEAT-CAR-01`) and the read-only actor recheck and snapshot helpers (`FEAT-ADR-02`, `FEAT-TRK-04`). Approval of policy versions is `FEAT-CLP-01` A2 (open PR); this item reads its `APPROVED` status value only and imports none of its code. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04); `MIMI` (Slice B, 2026-12-05; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A wrong deadline makes a shop miss its recovery window or promise recovery after it closed; an unapproved policy must never set one. |
| Allowed paths | Slice B: `apps/web/src/features/claim-deadlines/**`, `apps/web/src/app/claims/deadline/**`, `apps/web/src/tests/claim-deadline.test.ts`, `apps/web/e2e/claim-deadline.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1/A2 (merged): `apps/api/src/claim-deadlines/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/src/claim-submissions/claim-submissions.service.ts`, `apps/api/test-manifest/790-claim-deadline.txt`, `apps/api/test-manifest/795-claim-deadline-record.txt`, `prisma/migrations/**`, `prisma/schema.prisma`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-clm-01-b-deadline-ui` |
| Implementation checkout | Slice B: `.worktrees/20261205-clm01b-delivery` from `origin/main` at `99a0c52f0`. A1 `.worktrees/clm01` from main `2aaac0b7`; A2 `.worktrees/clm01a2` from main `69a06880` |
| Pull Request | A1 #807 (merged), A2 merged. Slice B pending, proposed title `[FEAT-CLM-01] Slice B: claim deadline calculator and claim record UI (SCR-CASE-01)` |

## Business outcome

A shop's finance user (or the later claim workflow) can ask, for a carrier, claim category and the moment the trigger event happened, until when the claim may be filed and which evidence the carrier asks for. The answer names the exact approved policy version it came from, so a claim can later show why its deadline is what it is. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [PR-06 Manage a claim](../docs/02-business/END-TO-END-PROCESSES.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-CLM-01 Deadline calculation: versioned policy and correct trigger event. |
| [Business rules, BR-CLM-01/02](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | The deadline uses an effective, sourced policy and the correct trigger event; legal periods are not hardcoded. "Within deadline" feeds the claim submission decision table. |
| [Use case UC-CLM-01](../docs/02-business/USE-CASES.md) | classify → deadline → evidence; deadline policy versioned. |
| [PR-06 Manage a claim](../docs/02-business/END-TO-END-PROCESSES.md) | Steps 1–2: select the effective Claim Policy, compute deadline and evidence checklist. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Verify/submit claim" (`claim:verify_submit`); policy approval by a reviewer different from the author. |
| [Domain model](../docs/04-data/DOMAIN-MODEL-ERD.md) | `ClaimPolicyVersion`; timestamps are UTC, business calendar is Asia/Ho_Chi_Minh unless policy says otherwise. |
| [Errors](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | `RULE_NOT_APPROVED` (rule cannot support the conclusion), `VALIDATION_ERROR`, `CONFLICT`. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/claims` resource group, session-derived tenant, canonical errors. |
| [Acceptance AC-CLM-01](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | Expired claims never auto-submit: the deadline computed here is that input. |
| [Open issue OI-004](../docs/09-delivery/RISKS-OPEN-ISSUES.md) | Exact deadlines may change: values come only from sourced, approved policies. |

## Preconditions and dependencies

`claim_policy_versions` (FEAT-CLP-01 A1) is on main with carrier, category, trigger event, whole days 1–365, evidence list and an inclusive effective date range. On main its CHECK constraint admits only `DRAFT`; `FEAT-CLP-01` A2 (open PR) adds `PENDING_REVIEW`, `APPROVED` and `REJECTED` and keeps approved ranges of one carrier and category from overlapping. Until A2 merges no version can be `APPROVED`, so this endpoint answers `422 RULE_NOT_APPROVED` for every shop: the safe answer BR-CLM-01 asks for. `Claim.deadline_at` exists without a policy link; persisting it is a later slice. (A2 update: FEAT-CLP-01 A2 is on main; `APPROVED` versions exist and Slice A2 persists the deadline with its policy link.)

## Ambiguity and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. The catalog names the outcome but not the day arithmetic, the time zone or the trigger rule; the author (Claude) decided them on 2026-12-03 under the Operator's standing authorization, from the domain model and BR-CLM-01. The reviewer may challenge any of them.

1. **D1 — Correct trigger event.** The caller names the trigger event that happened and when. The deadline is computed only when it equals the event the policy counts from; otherwise `400 VALIDATION_ERROR` on `trigger_event` with code `TRIGGER_EVENT_MISMATCH` and a message naming the policy's event (a closed enum value of the caller's own shop, never a submitted value). Deriving the event from shipment, return or statement records is a later slice.
2. **D2 — Effective, approved version.** Only versions with status `APPROVED` (the FEAT-CLP-01 A2 value; read as data, no A2 code imported) whose inclusive `effective_from`…`effective_to` range holds the local trigger day are used. Drafts, versions under review and rejected ones never count. None → `422 RULE_NOT_APPROVED` (non-retryable). Two (A2 forbids it, but the read does not trust that) → `409 CONFLICT` (non-retryable): the deadline is never guessed. The database filter is re-checked in code (`coversDay`).
3. **D3 — Time zone.** Days are Asia/Ho_Chi_Minh calendar days. The zone has been UTC+07:00 without daylight saving since 1975, so a fixed offset is exact; the golden spec checks every example against the platform zone database (`Intl`). Instants before 2000-01-01 local are refused, so the offset is never applied to a period when it differed.
4. **D4 — Day arithmetic.** The local trigger day is day 0; the claim may be filed until the end of local day `deadline_days` (`deadline_local_date`), whose last instant is `deadline_at` = 23:59:59.999 local, returned in UTC. Calendar days only (FEAT-CLP-01 D4); business-day calendars follow when a sourced policy needs one. A sub-millisecond fraction is cut, never rounded, so an instant never moves to the next day.
5. **D5 — Strict query.** `GET /api/v1/claims/deadline` takes exactly `carrier_code`, `claim_category`, `trigger_event`, `trigger_occurred_at`. Unknown, empty-named, repeated or bracketed keys are 400 naming the field without echoing values. The carrier goes through the shared `normalizeCarrierCode` (so `VTP` is accepted) and must then be a member of the claim policy carriers (the alias map is a plain object: `constructor` is refused). `trigger_occurred_at` is strict RFC 3339 with an explicit offset on a real calendar day (no `2026-02-30`, second < 60, offset < 24 h) and at most five minutes ahead of the server clock (`IN_FUTURE`).
6. **D6 — No body, no cache.** A route guard registered in `applyBodyParsers` before the global JSON parser answers any GET/HEAD body (transfer coding or a non-zero decimal Content-Length; `00` is empty) with the canonical 400 `NOT_ALLOWED`, as FEAT-TRK-04 does. The 200 is written with `res.end` and `Cache-Control: private, no-store`, so Express adds no ETag and a policy change is never hidden by a 304.
7. **D7 — Authorization and errors.** `claim:verify_submit` (RBAC "Verify/submit claim"; held by OWNER, ACCOUNTANT and FINANCE) is checked by the guard and re-read with the session, user and role inside one RepeatableRead snapshot with ordinary reads (`readActorPermissions`, `inScopeSnapshot`; no FOR UPDATE on a read). A session ended after the guard is `401 SESSION_INVALID` with `next_action: LOGIN`. A session without a shop is 403 before the query is read. The merged `OrderErrorFilter` writes every error as the canonical envelope with `meta.correlation_id`, no ETag, and logs only the error class with a withheld non-UUID correlation id.
8. **D8 — Read only.** Nothing is written: no audit row, outbox event or `Claim` update. The response carries the evidence checklist and the policy id, version and effective range, not the free-text source reference (readable on the policy itself with the contract-rate grant).

## Author boundary

Claude authors the plan and Slice A1: a read-only computation over merged tables with no external call and no money. It reuses the merged actor recheck, snapshot, error filter and normaliser rather than adding new shared code.

## Slice sizing rule

A1 is one API slice (about 290 production lines including the contract). The screen and persistence are separate later slices of this Work Item, each its own PR.

## In scope

`GET /api/v1/claims/deadline` with the D1–D8 behaviour, its OpenAPI operation and `ClaimDeadline`/`ClaimDeadlineResponse` schemas with generated types, golden and unit specs, and an HTTP + PostgreSQL spec.

## Out of scope

Deriving trigger instants from shipments, returns or statements; storing the deadline on a `Claim` and linking it to the policy version; reminders (`claim_deadline_warning`, FEAT-COM-09); expiry status and the submission decision (FEAT-CLM-03); the SCR-CASE-01 deadline panel; business-day calendars; any change to claim policies.

## Business rules and edge cases

- BR-CLM-01: only approved, effective, sourced versions; never a hardcoded period; the trigger event must be the policy's.
- The tenant is the session's; a `merchant_id` query key is an unknown field (400).
- Trigger instants near local midnight, with any offset, in leap and common years and across a year end follow the golden table.
- A policy whose range ends the day before the trigger day, or starts the day after, is not used.

## Constitution check

- [x] **Tenant scope**: the policy read filters by the session `merchant_id`; the client cannot name a tenant.
- [x] **RBAC & permissions**: guard plus in-snapshot recheck of `claim:verify_submit`; canonical 401/403.
- [x] **Audit & sensitive data**: read only; errors name fields, never values; logs carry the error class only.
- [x] **VND integer arithmetic**: no money.
- [x] **Carrier reconciliation**: no carrier call.
- [x] **Tests at the lowest useful level, test-first where executable**: golden and unit rows were written and observed failing before the implementation.

## UI states

SCR-CASE-01 (`/claims/deadline`, Slice B):
- **Policy calculator form**: carrier (`GHN`/`GHTK`/`VIETTEL_POST`/`JT`), claim category (`LOST`/`DAMAGED`/`FEE`/`COD`), trigger event (`PICKED_UP`/`DELIVERED`/`RETURN_RECEIVED`/`STATEMENT_RECEIVED`), and local VN datetime (`+07:00` RFC 3339 conversion).
- **DRAFT claim deadline recorder**: UUID input calling bodyless `POST /api/v1/claims/{id}/deadline` (D14) to derive the trigger instant from shipment/return/statement records and store the approved policy deadline on the claim.
- **Result card**: local trigger date, calendar days, last filing date (`deadline_local_date`), exact `deadline_at` (VN + UTC), approved policy version & effective range, required evidence checklist, and (when recorded) `expired` badge + `trigger_source` + `changed` state.
- **Error & session states**: `422 RULE_NOT_APPROVED` (with link to `/reconciliation/rates/claims`), `400 TRIGGER_EVENT_MISMATCH`, `409 CLAIM_TRIGGER_NOT_RECORDED`/`INVALID_STATE_TRANSITION`/`CONFLICT`, `404`, `403`, `503` without echoing server text, and `401` login recovery via `SessionScreen`.

## API, event and data impact

New read operation `getClaimDeadline` (`GET /claims/deadline`) and schemas `ClaimDeadline`, `ClaimDeadlineResponse`; generated types exported from `@shipde/contracts`. Statuses 200, 400, 401, 403, 409, 422, 500, 503. No migration, event, job or change to an existing operation. Safe to retry (read only).

## WHERE (key files)

- `apps/api/src/claim-deadlines/claim-deadline.ts:20` — RFC 3339 parsing, local day, deadline and coverage (D3, D4).
- `apps/api/src/claim-deadlines/claim-deadline-input.ts:32` — strict query (D5).
- `apps/api/src/claim-deadlines/claim-deadlines.service.ts:39` — snapshot, approved effective version, trigger check (D1, D2, D7).
- `apps/api/src/claim-deadlines/claim-deadlines.controller.ts:27` — route, guards, no-store 200.
- `apps/api/src/claim-deadlines/claim-deadline-body-guard.ts:25` — GET body refusal (D6).
- `docs/product-spec/contracts/openapi.yaml` — `/claims/deadline`, `/claims/{id}/deadline` and `ClaimDeadline*` schemas.
- `apps/api/src/claim-deadlines/claim-deadline-triggers.ts` — trigger instants from records and version choice (A2 D10, D11).
- `apps/api/src/claim-deadlines/claim-deadline-record.service.ts` — locks, scope, store, audit, expired flag (A2 D9, D12, D13).
- `apps/api/src/claim-deadlines/claim-deadline-record-http.ts` — id rewrite and body refusal after the guards (A2 D14).
- `prisma/migrations/20261205130000_feat_clm_01_claim_deadline_record/migration.sql` — claim deadline source columns (A2 D12).

## Golden examples

Fixed before implementation in `claim-deadline-golden.spec.ts` (Asia/Ho_Chi_Minh, trigger day = day 0):

| Trigger instant | Days | Local trigger day | Last local day | `deadline_at` (UTC) |
|---|---|---|---|---|
| 2026-12-01T10:00:00Z | 30 | 2026-12-01 | 2026-12-31 | 2026-12-31T16:59:59.999Z |
| 2026-11-30T18:30:00Z | 7 | 2026-12-01 | 2026-12-08 | 2026-12-08T16:59:59.999Z |
| 2026-11-30T16:59:59.999Z | 1 | 2026-11-30 | 2026-12-01 | 2026-12-01T16:59:59.999Z |
| 2026-11-30T17:00:00Z | 1 | 2026-12-01 | 2026-12-02 | 2026-12-02T16:59:59.999Z |
| 2026-12-01T23:30:00+07:00 | 10 | 2026-12-01 | 2026-12-11 | 2026-12-11T16:59:59.999Z |
| 2026-12-01T12:30:00-05:00 | 2 | 2026-12-02 | 2026-12-04 | 2026-12-04T16:59:59.999Z |
| 2028-02-28T05:00:00Z | 1 | 2028-02-28 | 2028-02-29 | 2028-02-29T16:59:59.999Z |
| 2027-02-28T05:00:00Z | 1 | 2027-02-28 | 2027-03-01 | 2027-03-01T16:59:59.999Z |
| 2026-12-31T20:00:00Z | 365 | 2027-01-01 | 2028-01-01 | 2028-01-01T16:59:59.999Z |
| 2026-11-30T16:59:59.999999999Z | 3 | 2026-11-30 | 2026-12-03 | 2026-12-03T16:59:59.999Z |

Coverage: a range 2026-12-01…2026-12-31 holds 2026-12-01 and 2026-12-31 but not 2026-11-30 or 2027-01-01; an open end holds 2030-06-15.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CLM-01-01 | A1. An approved version of the shop covers the local trigger day; the golden instants and ranges. | 200 with local trigger day, last local day, `deadline_at`, days, evidence and the policy id, version and range; the read is limited to the shop's APPROVED versions; every golden row matches, also against the zone database. | unit (golden + service) |
| AC-CLM-01-02 | A1. Only a DRAFT covers the day, another shop asks, or the only approved range ends before the day. | 422 RULE_NOT_APPROVED, non-retryable, no data. | unit + integration, HTTP + PostgreSQL |
| AC-CLM-01-03 | A1. The approved version counts from another event, or two approved versions cover the day. | 400 TRIGGER_EVENT_MISMATCH on `trigger_event` naming the policy's event; 409 CONFLICT non-retryable. | unit |
| AC-CLM-01-04 | A1. Unknown, repeated or bracketed keys, an alias or inherited carrier key, an impossible or offset-less instant, a future instant, or a request body. | 400 VALIDATION_ERROR naming the field without echoing values (`VTP` is accepted as VIETTEL_POST); a body gets `NOT_ALLOWED`; `00` Content-Length is empty. | unit + integration, HTTP |
| AC-CLM-01-05 | A1. No session, no `claim:verify_submit`, or a session revoked or a grant removed after the guard. | 401 UNAUTHENTICATED, 403 FORBIDDEN, 401 SESSION_INVALID with LOGIN; canonical envelope with `meta.correlation_id` and `private, no-store`. | unit + integration, HTTP + PostgreSQL |
| AC-CLM-01-06 | A2. The trigger instant of each event is read from the shop's own records (D10). | PICKED_UP = earliest IN_TRANSIT tracking event, DELIVERED = earliest DELIVERED tracking event, RETURN_RECEIVED = the return record's `received_at`, STATEMENT_RECEIVED = earliest import (of the shipment's carrier account) holding a non-ERROR line with the shipment's waybill; every read is pinned to the shop; an event without a record has no instant. | unit |
| AC-CLM-01-07 | A2. A DRAFT claim whose policy event is recorded and whose approved version covers that local day. | 200 with the A1 deadline body for that version, `trigger_source`, `expired` and `evaluated_at`; the claim stores `deadline_at`, `deadline_policy_version_id`, `deadline_trigger_event` and `deadline_trigger_at`; one `CLAIM_DEADLINE_RECORDED` audit row with ids, codes and instants only; an unchanged repeat writes nothing. | unit + integration, HTTP + PostgreSQL |
| AC-CLM-01-08 | A2. The recorded deadline is not after the real time read after the locks. | The deadline is still stored and the answer says `expired: true`; the stored `deadline_at` is what FEAT-CLM-03 judges, so the submission is refused `409 CLAIM_DEADLINE_PASSED`. | unit + integration |
| AC-CLM-01-09 | A2. No approved version for the carrier and category; approved versions whose events are not recorded yet; recorded events no approved range covers; two versions qualify; a claim that is not DRAFT. | 422 RULE_NOT_APPROVED; 409 CLAIM_TRIGGER_NOT_RECORDED; 422 RULE_NOT_APPROVED; 409 CONFLICT; 409 INVALID_STATE_TRANSITION; all non-retryable and nothing written. | unit |
| AC-CLM-01-10 | A2. Another shop's claim, a shipment or claim outside the actor's warehouse/branch grant, a non-UUID or undecodable id, a request body, no session or no grant. | 404 RESOURCE_NOT_FOUND (never 403, nothing revealed); a body is 400 NOT_ALLOWED after 401/403; 401 UNAUTHENTICATED; 403 FORBIDDEN. | unit + integration, HTTP |
| AC-CLM-01-11 | Slice B. Finance user calculates a deadline on `/claims/deadline` (`GET /api/v1/claims/deadline`) and records a deadline on a DRAFT claim (`POST /api/v1/claims/{id}/deadline` with no body). | Displays `deadline_local_date`, `deadline_at`, policy version & range, evidence checklist, and recorded `expired` badge + `trigger_source`; passes axe 0 violations. | unit + Playwright Chromium + axe |
| AC-CLM-01-12 | Slice B. `422 RULE_NOT_APPROVED`, `400 TRIGGER_EVENT_MISMATCH`, `409` conflicts, `403` missing permission, and `401` expired session. | `422` displays safe warning banner with link to `/reconciliation/rates/claims` and correlation id without raw server text; `403` shows safe warning; `401` ends session cleanly via `SessionScreen`. | unit + Playwright Chromium + axe |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Deadline read (merged) | `GET /claims/deadline`, contract, AC-01…05. |
| A2 — Claim deadline record (merged) | `POST /claims/{id}/deadline`: store `deadline_at` with the policy version on a claim, trigger instant derived from shipment/return/statement records, expired flag for the submission decision; AC-06…10. |
| B — Case screen (this branch) | SCR-CASE-01 `/claims/deadline`: policy deadline calculator, evidence checklist viewer, and DRAFT claim deadline recorder (AC-11…12). |

- [x] T01 — Record D1–D8, the golden table and the A1 matrix.
- [x] T02 — Write the golden and unit specs and observe RED (modules missing).
- [x] T03 — Implement the module and contract; golden and unit rows GREEN; causal RED per key rule.
- [x] T04 — Run the HTTP + PostgreSQL suite in the isolated gate (merged in A1).
- [x] T05 — A2: record D9–D14 and AC-06…10.
- [x] T06 — A2: migration, record command, contract, unit specs GREEN; HTTP + PostgreSQL spec merged.
- [x] T07 — Slice B: implement `/claims/deadline` UI (`claim-deadline-api.ts`, `ClaimDeadlinePanel.tsx`, `app/claims/deadline/page.tsx`), unit tests (`claim-deadline.test.ts`), and Playwright Chromium + axe suite (`claim-deadline.interactions.spec.ts`).

## Author checklist

- [ ] Attach the AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-CLM-01 --file docs/product-spec/work-items/FEAT-CLM-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/claim-deadlines/claim-deadline-golden.spec.ts src/claim-deadlines/claim-deadlines.unit.spec.ts src/claim-deadlines/claim-deadlines.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Verify & RED

From `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/claim-deadlines/claim-deadline-golden.spec.ts src/claim-deadlines/claim-deadlines.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-CLM-01-01…05 | both specs, before implementation | RED: `Cannot find module './claim-deadline'` and `'./claim-deadline-body-guard'`, 2 files fail. GREEN after: 19 pass, 0 fail. |
| AC-CLM-01-01 | `claim-deadline-golden.spec.ts` | RED with the offset set to 0: 6 golden rows fail. GREEN: pass. |
| AC-CLM-01-01/02 | `claim-deadlines.unit.spec.ts` | RED with the `APPROVED` filter removed: the policy query check fails. GREEN: pass. |
| AC-CLM-01-03 | `claim-deadlines.unit.spec.ts` | RED with the trigger check removed: the mismatch test fails. GREEN: pass. |
| AC-CLM-01-04 | `claim-deadlines.unit.spec.ts` | RED with the carrier membership check replaced by a truthiness check: `constructor` is accepted. GREEN: pass. |
| AC-CLM-01-02, 04, 05 | `claim-deadlines.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Run with an injected DATABASE_URL in the isolated gate. |
| AC-CLM-01-06, 07, 09 | `claim-deadline-triggers.unit.spec.ts` (`bun test`) | GREEN 4/4. |
| AC-CLM-01-07…10 | `claim-deadline-record.unit.spec.ts` (`bun test`) | GREEN 6/6. RED with the `APPROVED` filter removed from the record service: the AC-07 test fails (1 fail). |
| AC-CLM-01-10 | `claim-deadline-record-http.unit.spec.ts` (`bun test`) | GREEN 3/3. |
| AC-CLM-01-07…10 | `claim-deadline-record.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule); manifest `795-claim-deadline-record.txt`. |
| AC-CLM-01-11…12 | `apps/web/src/tests/claim-deadline.test.ts`, `apps/web/e2e/claim-deadline.interactions.spec.ts` | Unit tests verify VN RFC 3339 formatting and closed-schema `ClaimDeadline`/`ClaimDeadlineRecord` decoding; Playwright Chromium + axe suite verifies deadline calculation, bodyless claim deadline recording, axe 0 violations, `422 RULE_NOT_APPROVED` policy link without raw server text, `403`, and `401` session end. |

## Slice A2 — record a claim's deadline

Status: IN_PROGRESS on `feat/feat-clm-01-a2` (Claude author, 2026-12-04). FEAT-CLP-01 A2 is on main, so `APPROVED` versions exist and the A1 residual limitation is lifted for this command (its HTTP spec seeds an approved version).

A shop's finance user asks Ship Dễ to fix a DRAFT claim's deadline. Ship Dễ finds which approved policy applies, reads when that policy's trigger event happened from the shop's own records, stores the deadline with the policy version on the claim and says whether it has already passed. FEAT-CLM-03 then judges that stored deadline when the claim is submitted.

9. **D9 — Command.** `POST /api/v1/claims/{id}/deadline` (`recordClaimDeadline`), no body, `claim:verify_submit` (D7's grant). The grants are re-read under the actor locks (`lockAndAuthorizeActor`) and the claim row is locked `FOR UPDATE` with its shipment, both pinned to the session shop, as FEAT-CLM-03 does. A write needs a warehouse or branch grant on the shipment and on any dimension the claim names (FEAT-CLM-03's exported `writable`); otherwise, and for another shop's claim or a non-UUID id, `404 RESOURCE_NOT_FOUND`. Only a `DRAFT` claim is recorded: once submitted its deadline is frozen (`409 INVALID_STATE_TRANSITION`).
10. **D10 — Trigger instants from records.** Read in the same transaction, scoped to the shop: PICKED_UP = the earliest `IN_TRANSIT` tracking event of the shipment (the pickup milestone FEAT-AUD-06 D5 uses); DELIVERED = the earliest `DELIVERED` tracking event (`occurred_at` decides, BR-03); RETURN_RECEIVED = the shipment's return record `received_at`; STATEMENT_RECEIVED = the earliest `created_at` of a carrier statement import of the shipment's carrier account (STAGED or BLOCKED: the file was received either way) holding a non-ERROR line whose waybill is the shipment's tracking code. The answer names the source (`SHIPMENT_EVENT`, `RETURN_RECORD`, `STATEMENT_IMPORT`). A caller never supplies the instant.
11. **D11 — Which version.** The shop's `APPROVED` versions for the shipment's carrier and the claim's type as category. Each version counts from its own event: it qualifies when that event is recorded and its inclusive range covers the local day of that instant (A1 `coversDay`). None approved → `422 RULE_NOT_APPROVED`; approved versions exist but none of their events is recorded → `409 CLAIM_TRIGGER_NOT_RECORDED` (try again once the record arrives); events recorded but no range covers them → `422 RULE_NOT_APPROVED`; two qualify → `409 CONFLICT`. All non-retryable; the deadline is never guessed. Day arithmetic is A1's `computeDeadline` (D3, D4).
12. **D12 — What is stored.** New nullable claim columns `deadline_policy_version_id` (FK to `claim_policy_versions`), `deadline_trigger_event` and `deadline_trigger_at`, set together with `deadline_at` (a CHECK keeps the three all set or all null and the event in the closed set). Re-recording a DRAFT claim with the same result writes nothing and adds no audit row; a changed result updates the four columns and adds one `CLAIM_DEADLINE_RECORDED` audit row (old and new deadline, version id, event, instant, correlation id; no free text).
13. **D13 — Expired flag.** After the locks the service reads `clock_timestamp()` once (FEAT-CLM-03 D3: `now()` is frozen at BEGIN); `expired` is true when the deadline is not after that reading, which is returned as `evaluated_at`. An expired deadline is still stored: it is the truth the submission decision needs (AC-CLM-01 "expired claims never auto-submit").
14. **D14 — No body, canonical order.** A route reader registered in `applyBodyParsers` replaces an undecodable id with a fixed unknown one (canonical 404 after the guards) and, for a body (any transfer coding or a non-zero Content-Length), drains it, drops its body headers and records the refusal; the controller raises `400 VALIDATION_ERROR` `body`/`NOT_ALLOWED` only after 401/403 and the shop check (FEAT-CLM-03 D1). The 200 carries `Cache-Control: private, no-store`.

Deferred from A2: deriving instants for events not in the closed vocabulary, business-day calendars, recording a deadline when a claim is created (no claim-create command exists on main yet), recomputing deadlines automatically when records arrive (a job), the SCR-CASE-01 panel (Slice B), and HTTP happy-path rows for the A1 read.

## Codex review record

| Review round | Commit | Verdict | Findings resolved |
|---|---|---|---|
| 1 | `2ff63b68` | CHANGES_REQUIRED (Codex mq1) | P1 `trigger_occurred_at` with a fraction longer than nine digits was 400; RFC 3339 sets no limit → any length is accepted and cut to milliseconds (D4). Golden case added; bun harness RED 0/1 → GREEN 1/1, including a linear-time check on a 100 000-digit fraction. |
| 2 | pending | pending | — |

## PR receipt metrics

Recorded in the PR receipt: elapsed READY→merge, repair rounds, gate time, cleanup disposition.

## Residual limitations

- Until FEAT-CLP-01 A2 merges, main's CHECK constraint admits only DRAFT, so every request is 422 and the HTTP suite cannot insert an APPROVED row; the 200 path is proven by unit specs only. Owner: Claude. Next action: once A2 is on main, add the HTTP happy-path and cross-tenant 200 rows in A2 of this item.
- The trigger instant comes from the caller (D1); deriving it from records is A2. Deadline values are shop-entered and sourced; Ship Dễ does not verify their legal correctness (OI-004).

### UI follow-up
The claim deadline screen uses the shared header, cards, status treatments, and technical reference disclosures.
The calculator and draft recording retain their requests, permissions, and selectors.

### 2026-12-11 — Claim intake, Slice A

Closes the deferred claim-create deadline hookup from A2 (UC-CLM-01 begins by classifying a claim; BR-CLM-01 still forbids guessed periods). This slice adds the shipment-bound DRAFT command, not a carrier submission. There is no complete intake eligibility matrix in the baseline; the conservative rule is matching tracked LOST/DAMAGED, a matching received-return issue (MISSING_ITEM/DAMAGED), or a delivered/returned shipment with an in-scope FEE/COD finding. Do not infer damage from a normal delivery or relabel a wrong item as damage. Deny cancellation. Require the existing claim grant, shop capability and write scope; one open claim per shipment/category (REJECTED can still be supplemented). Positive, safe whole VND; for goods claims enforce a known positive declared value. Record an applicable approved policy and trigger in the creation transaction, otherwise leave the deadline null; null rows remain visible and cannot be submitted. No carrier call or financial action. The opening dialog remains Slice B.

### 2026-12-11 — Shipment claim intake, Slice B

Open the draft sheet from shipment tracking only after the shell confirms the claim grant and the shop's claim capability. Read the already scoped shipment findings only for users with the existing reconciliation read grant. A financial draft names one active finding of a matching rule; without that grant, only loss and damage are offered. No API, grant or deadline rules change. On an uncertain write, freeze the body and key; navigate to the case only when a receipt matches the submitted claim. This intake-only slice touches the tracking action, its shared browser harness, the intake UI and tests, and this decision note.
