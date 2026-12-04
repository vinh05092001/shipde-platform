# FEAT-CLM-01 — Compute a claim deadline from the approved policy and the right trigger event

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CLM-01` |
| Feature ID | `FEAT-CLM-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 119, S10, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses the merged claim policy table and vocabularies (`FEAT-CLP-01` A1 #723, B1 #740), sessions and RBAC (`FEAT-RBAC-01`), the carrier alias normaliser (`FEAT-CAR-01`) and the read-only actor recheck and snapshot helpers (`FEAT-ADR-02`, `FEAT-TRK-04`). Approval of policy versions is `FEAT-CLP-01` A2 (open PR); this item reads its `APPROVED` status value only and imports none of its code. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A wrong deadline makes a shop miss its recovery window or promise recovery after it closed; an unapproved policy must never set one. |
| Allowed paths | `apps/api/src/claim-deadlines/**`, one import and one module line in `apps/api/src/app.module.ts`, the claim deadline body guard registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/790-claim-deadline.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-clm-01-a1-deadline-calc` |
| Implementation checkout | `.worktrees/clm01` from main `2aaac0b7` |
| Pull Request | pending, proposed title `[FEAT-CLM-01] Slice A1: compute a claim deadline from the approved policy` |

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

`claim_policy_versions` (FEAT-CLP-01 A1) is on main with carrier, category, trigger event, whole days 1–365, evidence list and an inclusive effective date range. On main its CHECK constraint admits only `DRAFT`; `FEAT-CLP-01` A2 (open PR) adds `PENDING_REVIEW`, `APPROVED` and `REJECTED` and keeps approved ranges of one carrier and category from overlapping. Until A2 merges no version can be `APPROVED`, so this endpoint answers `422 RULE_NOT_APPROVED` for every shop: the safe answer BR-CLM-01 asks for. `Claim.deadline_at` exists without a policy link; persisting it is a later slice.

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

No UI in A1. Slice B adds the SCR-CASE-01 deadline and policy section.

## API, event and data impact

New read operation `getClaimDeadline` (`GET /claims/deadline`) and schemas `ClaimDeadline`, `ClaimDeadlineResponse`; generated types exported from `@shipde/contracts`. Statuses 200, 400, 401, 403, 409, 422, 500, 503. No migration, event, job or change to an existing operation. Safe to retry (read only).

## WHERE (key files)

- `apps/api/src/claim-deadlines/claim-deadline.ts:20` — RFC 3339 parsing, local day, deadline and coverage (D3, D4).
- `apps/api/src/claim-deadlines/claim-deadline-input.ts:32` — strict query (D5).
- `apps/api/src/claim-deadlines/claim-deadlines.service.ts:39` — snapshot, approved effective version, trigger check (D1, D2, D7).
- `apps/api/src/claim-deadlines/claim-deadlines.controller.ts:27` — route, guards, no-store 200.
- `apps/api/src/claim-deadlines/claim-deadline-body-guard.ts:25` — GET body refusal (D6).
- `docs/product-spec/contracts/openapi.yaml` — `/claims/deadline` and `ClaimDeadline*` schemas.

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

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Deadline read (this branch) | `GET /claims/deadline`, contract, AC-01…05. |
| A2 — Claim deadline record | Store `deadline_at` with the policy version on a claim, trigger instant derived from shipment/return/statement records, expired flag for the submission decision. |
| B — Case screen | SCR-CASE-01 deadline and policy section. |

- [x] T01 — Record D1–D8, the golden table and the A1 matrix.
- [x] T02 — Write the golden and unit specs and observe RED (modules missing).
- [x] T03 — Implement the module and contract; golden and unit rows GREEN; causal RED per key rule.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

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
