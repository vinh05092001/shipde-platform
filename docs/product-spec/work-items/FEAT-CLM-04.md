# FEAT-CLM-04 — Claim tracking: carrier reference, responses and supplements

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CLM-04` |
| Feature ID | `FEAT-CLM-04` |
| Status | `IN_PROGRESS` |
| Delivery order | 122, S10, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses the foundation `claims` table (`carrier_ticket`, `requested_amount`, `accepted_amount`, `ClaimStatusEnum`), sessions and RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` grants), the actor lock (`lockAndAuthorizeActor`), the order scope rule (`FEAT-SRC-01`), the UUID-only audit correlation (`TASK-AI-268`) and the strict JSON reading of `FEAT-IMP-04`. It does not import `FEAT-CLM-03` (submission): it starts from a claim in `SUBMITTED`, whoever moved it there. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, Slice B1 and Slice B2, 2026-12-04; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A wrong outcome misstates what the carrier owes the shop: an accepted amount erased by a later rejection, a claim marked accepted without a carrier reference, or a step recorded twice by a retry. A1 never calls a carrier. |
| Allowed paths | Queue A: paths in [Claims queue follow-up](#claims-queue-follow-up--slice-a-api). B2: `apps/web/src/features/claim-tracking/**`, `apps/web/src/tests/claim-tracking-*.ts` (record tests), this Work Item, its register row and one TRACEABILITY row. B1: `apps/web/src/features/claim-tracking/**`, `apps/web/src/features/claim-submit/ClaimCaseScreen.tsx` (mount the section), the `ClaimTrackingEvent` type export in `packages/contracts/src/index.ts`, `apps/web/src/tests/claim-tracking-*.ts` (three tests and their shared fixture), this Work Item, its register row and one TRACEABILITY row. A2: `apps/api/src/claim-tracking/**`, `prisma/schema.prisma` (`ClaimUnpaidAlert` and its two back-relations), `prisma/migrations/20261205130000_feat_clm_04_claim_unpaid_alerts/**`, `apps/api/test-manifest/1311-claim-tracking-timeline.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts` (type exports), this Work Item, its register row and one TRACEABILITY row. A1: `apps/api/src/claim-tracking/**`, one import and one module line in `apps/api/src/app.module.ts`, one registration in `apps/api/src/body-parsers.ts`, `prisma/schema.prisma` (`ClaimTrackingEvent` and its two back-relations), `prisma/migrations/20261204210100_feat_clm_04_claim_tracking_events/**`, `apps/api/test-manifest/1310-claim-tracking.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-clm-04-b2` |
| Implementation checkout | B2 `.worktrees/clm04b2` from main `61b5d187` |
| Pull Request | A1 #860 (`feat/feat-clm-04-a1`) and A2 #900 (`feat/feat-clm-04-a2`), merged. B1 #996 (`feat/feat-clm-04-b`), merged. B2 pending, proposed title `[FEAT-CLM-04] Slice B2: record the carrier reference, response or a supplement from the claim screen`. |

## Business outcome

After a claim is filed, a finance user records what the carrier did with it: the ticket number the carrier gave, whether it accepted the claim in full, in part or rejected it, and when the shop sends a supplement. ShipDe keeps each step as an append-only record, so the shop knows where every claim stands and how much the carrier has accepted, separate from money actually received. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [PR-06 Manage a claim](../docs/02-business/END-TO-END-PROCESSES.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-CLM-04 Claim tracking: reference, responses, supplements, outcome and aging. |
| [PR-06 Manage a claim](../docs/02-business/END-TO-END-PROCESSES.md) | Step 6 store carrier reference/response; step 7 track full/partial acceptance, rejection, supplement and unpaid state. |
| [State machines, Discrepancy case](../docs/02-business/STATE-MACHINES.md) | SUBMITTED to accepted full/partial or rejected; partial or rejected to supplementing to submitted. |
| [Business rules BR-CAS-02](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Carrier-accepted and actually received values stay separate. |
| [Errors, idempotency and retry](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | Same key and request replays, a different request conflicts. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Verify/submit claim" (`claim:verify_submit`) covers following the claim up. |

## Preconditions and dependencies

`claims` exists on main with `carrier_ticket`, `requested_amount`, `accepted_amount` and the states `DRAFT`, `SUBMITTED`, `IN_REVIEW`, `ACCEPTED`, `REJECTED`, `CLOSED`; no API writes the tracking fields. No carrier claim adapter exists, so every step is entered by a person.

## Decisions and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. The author (Claude) decided the following on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — Authorization and scope.** `claim:verify_submit` (OWNER, ACCOUNTANT, FINANCE; no new grant) is checked by the guard and again under `lockAndAuthorizeActor` inside the write transaction; a session ended meanwhile is 401 `SESSION_INVALID` with `next_action: LOGIN`; a session without a shop is 403 before the id, key or body is read. A write needs a warehouse or branch grant on the claim's shipment and on every branch or warehouse the claim names (merged order scope rule, tenant-wide search switched off); an unscoped grant on both dimensions passes. Foreign, missing, out-of-scope and malformed ids give the same 404 `RESOURCE_NOT_FOUND`.
2. **D2 — Commands.** `POST /api/v1/claims/{id}/tracking-events` takes one closed body per `kind`: `CARRIER_REFERENCE` with `carrier_reference` (1–64 of letters, digits, `.`, `_`, `/`, `-`, starting with a letter or digit), `CARRIER_RESPONSE` with `outcome` `ACCEPTED_FULL` or `REJECTED`, or `ACCEPTED_PARTIAL` with a positive safe-integer VND `accepted_amount`, and `SUPPLEMENT` alone. Unknown keys, a missing or extra amount, and a missing or malformed `Idempotency-Key` (16–128 printable ASCII) are 400 with field names and codes only.
3. **D3 — Transitions.** `CARRIER_REFERENCE`: `SUBMITTED` without a ticket to `IN_REVIEW`, storing the ticket on the claim (a second reference is 409 `CLAIM_REFERENCE_ALREADY_SET` whatever the claim's later status, so the ticket check runs before the status check). `CARRIER_RESPONSE`: `SUBMITTED` or `IN_REVIEW` with a ticket (else 409 `CLAIM_REFERENCE_REQUIRED`) and a positive requested amount (else 409 `CLAIM_INCOMPLETE`) to `ACCEPTED` (full sets the accepted total to the requested amount; a partial total must be below it, else 400 `OUT_OF_RANGE`) or `REJECTED` (total 0). `SUPPLEMENT`: `REJECTED`, or `ACCEPTED` below the requested amount, back to `SUBMITTED` (re-filed with the same ticket). Anything else is 409 `INVALID_STATE_TRANSITION`. The supplement is not deadline-gated: supplement windows are carrier-specific and not in a verified policy yet.
4. **D4 — Idempotency and concurrency.** Each step row is its own idempotency record: shop, key and a SHA-256 hash of the claim and the whole command; `UNIQUE(merchant_id, idempotency_key)`. The same key and command on the same claim replays the recorded step with `meta.replayed: true` and no new row or audit; anything else is 409 `IDEMPOTENCY_CONFLICT`. The decision runs in one RepeatableRead transaction (`inScopeSnapshot`, retried on serialization failure) with the claim row locked `FOR UPDATE`, and the claim update is conditional on the status read. A unique violation reruns the whole decision once, then answers 409 `CONFLICT` (retryable).
5. **D5 — The accepted total never decreases.** Carrier acceptance is not withdrawn by a later step: after a supplement, a response below the total already accepted (including `REJECTED` after a partial acceptance) is 409 `CLAIM_ACCEPTANCE_DECREASE`; the user records the partial total again instead. `recovered_amount` (money received) is never touched (BR-CAS-02).
6. **D6 — Money.** Amounts are integer VND in `BIGINT`; the JSON text must hold plain integer literals (`1.0` and `1e3` are 400), and a stored amount outside 0..2^53-1 fails closed (500 `INTERNAL_ERROR`, not retryable, one structured log, transaction rolled back).
7. **D7 — Route hygiene.** A path guard registered in `applyBodyParsers` turns an undecodable id (`%FF`) into a fixed unknown id (401/403 first, then the canonical 404). A route-scoped 1 KB reader answers non-JSON, invalid UTF-8, a duplicated key, a non-integer number or an oversized body with the canonical 400/413 envelope; an empty body becomes `{}` so auth still answers first.
8. **D8 — Audit and errors.** One `CLAIM_TRACKING_RECORDED` audit row per step with ids and closed codes only (old and new status, event id, kind, outcome, correlation id only when it is a UUID); the key, the carrier reference and amounts stay out. The merged `OrderErrorFilter` writes every error as the canonical envelope with `meta.correlation_id`.
9. **D9 — Timeline read (A2).** `GET /api/v1/claims/{id}/tracking-events` returns the claim's current state (status, carrier reference, requested, carrier-accepted and received amounts, each separate per BR-CAS-02) and its recorded steps oldest first (`recorded_at`, then id), at most 200, with `events_truncated` when more exist. Authorization and scope are D1's (same permission, same scope rule, same 404), read in one RepeatableRead snapshot with ordinary reads (no row locks, `readActorPermissions`). The read takes no query parameter and no body: the A1 path guard and route reader also cover `GET`, so a malformed or oversized body is the canonical 400/413. Responses are `Cache-Control: private, no-store` and carry no ETag.
10. **D10 — Aging.** `as_of` is the database clock. `submitted_at` is the FEAT-CLM-03 submission time (null when the claim reached `SUBMITTED` another way); `last_response_at` is the latest `CARRIER_RESPONSE` step; `days_since_*` are whole elapsed 24-hour days (`floor`), null when the time is null. Whole elapsed days need no time zone, so none is applied.
11. **D11 — Accepted but unpaid.** A claim is accepted-but-unpaid while it is `ACCEPTED` and its received amount is below the carrier-accepted total (`recovered_amount` is written only when money arrives, so no bank receipt covers the total). `accepted_at` is the latest `CARRIER_RESPONSE` step that moved it to `ACCEPTED`; the read returns `accepted_unpaid { accepted_at, days, aging_tier }` or null. `aging_tier` comes from the FEAT-COM-09 governed age-escalation configuration (`NOTIFICATION_ESCALATION_HOURS`, default 4, 12 and 24 hours) through the shared `evaluateRecipientSchedule`; it is null before the first tier. No new constant.
12. **D12 — EVT-COM-09-14 producer.** FEAT-COM-09 makes this Work Item the producer that decides when to emit. A maintenance timer in the API process (every 5 minutes, unref'd, a pass still running skips the next tick, like FEAT-CAR-07) emits, for each accepted-but-unpaid claim whose current tier has no alert yet, one `claim_unpaid_alerts` row and one `NOTIFICATION_EVENT` outbox row in the same transaction: payload `claim_id`, `carrier_account_id` (the shipment's), `accepted_amount_vnd` (the carrier-accepted total, never netted against money received) and `aging_tier`; source `claim` with null branch and warehouse (the event is scoped by carrier account). `UNIQUE(claim_id, aging_tier)` and the outbox key make it at-most-once per claim and tier; tiers skipped while the timer was down are not back-filled. When a claim with open alerts is no longer accepted-but-unpaid (a supplement, money received, or closed), the timer marks each open alert resolved and emits its resolution (`target_group_key` `claim_id:aging_tier`, `resolution_id` the alert id). A pass handles at most 200 claims and 200 alerts, in tenant order, and logs only error classes. A claim accepted again after a resolution does not alert the same tier again (the D6 fingerprint is `claim_id:aging_tier`).
13. **D13 — Money on output.** All amounts leave through D6's fail-closed `vndOut`; the timer does not emit a claim whose accepted total is outside the safe range: that claim fails its own transaction, is counted in the pass's skipped-claims log line and is retried on the next tick.
14. **D14 — Slice B1 is the read part of the SCR-CASE-01 tracking section.** The claim screen `/claims/cases/{id}` (FEAT-CLM-03 Slice B) gets a "Theo dõi với hãng" section below the submission section. It reads `GET /api/v1/claims/{id}/tracking-events` once on mount and on the user's reload action, through the merged claim-policy `sessionRequest` (no body, no query, `Authorization` bound to the stored session and shop), so nothing is sent for, and no answer is used from, a session another tab replaced. Leaving the screen aborts the read. Recording a reference, a response or a supplement from the screen is Slice B2.
15. **D15 — Strict decoding.** A 200 is used only when it matches `ClaimTrackingResponse` exactly: closed `data` and `meta` objects; `data.claim_id` equal to the requested id; status and kinds from the published enums; the three amounts safe non-negative integers; every time through the merged strict RFC 3339 parser; `days_*` non-negative integers that are null exactly when their time is null; `accepted_unpaid` null or closed with a positive tier or null; at most 200 events, each closed, for the same claim, with a step-consistent shape (a reference step carries a reference and no outcome or amount; a response step carries an outcome and an amount; a supplement carries neither). Anything else is an off-contract answer.
16. **D16 — Outcomes.** 200 on contract shows the section. 403 is "forbidden" and 404 "not found": the section is locked with no reload. A 401 for the still-stored session signs out through the screen's existing handler, which keeps the 401's lookup code. A replaced session shows "reload the page". Every other answer (400, 413, 5xx, 409, any other status, a network error, an off-contract 200) is "could not load, try again": the read is safe to repeat, so the reload action sends the same GET. Server `error.message` text is never shown; the lookup code is the body's `meta.correlation_id`, else the `x-correlation-id` header, else a client UUID.
17. **D17 — What the section shows.** The claim status in Vietnamese, the carrier reference (or "not recorded yet"), and the requested, carrier-accepted and received amounts as three separately labelled integer VND figures, never summed or netted (BR-CAS-02). Days since submission and since the last carrier response, each with its time in Vietnam time, or "not yet". When `accepted_unpaid` is set, a warning with the acceptance time, its days and the escalation tier (or "before the first tier"); none otherwise. The recorded steps oldest first, as the API orders them, each with its time in Vietnam time, kind, reference or outcome with the accepted total, and the claim status after it; an empty timeline says no step is recorded yet; `events_truncated` says only the first 200 steps are shown. `as_of` is shown as the time the figures were read.
18. **D18 — Slice B2 records a step from the section.** Once the read is loaded, the section offers only the steps D3 allows for the status it shows: the carrier reference on a `SUBMITTED` claim without one; the carrier response on a `SUBMITTED` or `IN_REVIEW` claim with a reference and a positive requested amount; the supplement on a `REJECTED` claim or an `ACCEPTED` one below the requested amount. Each opens a confirm dialog that shows what will be recorded and sends `POST /api/v1/claims/{id}/tracking-events` through the same `sessionRequest` with one closed body (D2): the reference is checked against D2's pattern and a partial total must be a positive whole VND figure below the requested amount before anything is sent; the API stays the authority. A 200 is used only when it is a closed `ClaimTrackingEventResponse` for this claim whose step matches the command sent (kind, reference, outcome, partial total; the step shape of D15); then the section re-reads the timeline.
19. **D19 — One key per command until a settled answer.** The key (32 hex characters) is created on the confirm and kept, with the command, only while the outcome is unknown (409 `CONFLICT`, 5xx, any other status, a network error, an off-contract 200): the retry action resends the same key and body, so a step is never recorded twice, and no other step can be started meanwhile. Every other answer drops the key. A second confirm while a request is in flight sends nothing (checked synchronously per claim). An answer that arrives after the screen left is not shown, but its 401 still signs out.
20. **D20 — Record outcomes.** Each D3–D5 refusal is its own state with its own message and leaves the claim unchanged: `CLAIM_REFERENCE_ALREADY_SET`, `CLAIM_REFERENCE_REQUIRED`, `CLAIM_INCOMPLETE`, `CLAIM_ACCEPTANCE_DECREASE`, `INVALID_STATE_TRANSITION`, `IDEMPOTENCY_CONFLICT`, and a 400 naming `accepted_amount` `OUT_OF_RANGE`; any other 400 or 413 is "request refused". After each of them the section re-reads the timeline so the offered steps match the claim. A replay says the step was already recorded and is not recorded again. 403 and 404 lock the forms. A 401 for the stored session signs out through the screen's handler; B2 promises no lookup code after that sign-out (the AppShell remount drops screen state). A replaced session asks to reload the page and, when the request may have gone out, to check the timeline before recording again. Server `error.message` text is never shown; the lookup code is D16's.

## Author boundary and scope

In scope (A1): the write operation with D1–D8, the `claim_tracking_events` table, the transition function, the OpenAPI operation and schemas with generated types, unit specs and an HTTP + PostgreSQL spec.

In scope (A2): the timeline and aging read (D9–D11), the `EVT-COM-09-14` producer and its resolution (D12), the `claim_unpaid_alerts` table, the OpenAPI read operation and schemas with generated types, unit specs and an HTTP + PostgreSQL spec.

In scope (B1): the read part of the SCR-CASE-01 tracking section (D14–D17): current status, carrier reference, the three amounts, aging, accepted-but-unpaid warning and the recorded steps, with loading, forbidden, not-found, session-expired, replaced-session and retryable-error states; unit specs.

In scope (B2): recording a carrier reference, a carrier response and a supplement from the section (D18–D20): the steps D3 allows for the shown status, confirm dialogs, one idempotency key per command until a settled answer, every 409 code of D3–D5 as its own state, a re-read after each answer that settles the claim; unit specs.

Out of scope: closing a claim and linking recovery to bank evidence (`FEAT-CAS-03`) and carrier claim adapters.

## Business rules and edge cases

- The tenant is the session's; the claim and its shipment are both read with the session `merchant_id`.
- A replay after the claim moved on still returns the recorded step; it never records again.
- A refused step leaves the claim unchanged with no event row and no audit row.

## API, event and data impact

A2: new read operation `getClaimTracking` and schemas `ClaimTracking`, `ClaimTrackingResponse`, `ClaimAcceptedUnpaid`; migration `20261205130000_feat_clm_04_claim_unpaid_alerts` adds `claim_unpaid_alerts` (additive; positive tier, `UNIQUE(claim_id, aging_tier)`); live producer of `EVT-COM-09-14` and its resolution through `NOTIFICATION_EVENT` outbox rows (D12). A1: new write operation `recordClaimTrackingEvent` and schemas `ClaimTrackingInput` (four closed variants), `ClaimTrackingEvent`, `ClaimTrackingEventResponse` with generated types. Migration `20261204210100_feat_clm_04_claim_tracking_events` adds `claim_tracking_events` (additive; NULL-safe per-kind CHECK where every nullable column is tested with `IS [NOT] NULL` before `IN` or a comparison, non-empty key, hex hash, non-negative amount). No event or job.

## WHERE (key files)

- `apps/api/src/claim-tracking/claim-tracking.controller.ts:32` — route, guards, shop session check.
- `apps/api/src/claim-tracking/claim-tracking.service.ts:130` — transaction, scope, idempotency, write and audit.
- `apps/api/src/claim-tracking/claim-tracking-state.ts:36` — D3 transitions and D5 non-decreasing total.
- `apps/api/src/claim-tracking/claim-tracking-input.ts:66` — closed bodies, key and request hash.
- `apps/api/src/claim-tracking/claim-tracking-http.ts:54` — integer literals, path guard and body reader.
- `prisma/migrations/20261204210100_feat_clm_04_claim_tracking_events/migration.sql:4` — table, unique key, CHECK.
- `apps/web/src/features/claim-tracking/tracking-decode.ts:1` — B1 strict decoding of `ClaimTrackingResponse` (D15).
- `apps/web/src/features/claim-tracking/tracking-api.ts:1` — B1 request and outcome per answer (D14, D16).
- `apps/web/src/features/claim-tracking/tracking-view.ts:1` — B1 labels, amounts and aging lines (D17).
- `apps/web/src/features/claim-tracking/ClaimTrackingPanel.tsx:1` — B1 section and its states, mounted by `claim-submit/ClaimCaseScreen.tsx`.
- `apps/web/src/features/claim-tracking/record-step-api.ts:1` — B2 request, strict decoding of the recorded step and outcome per answer (D18, D20).
- `apps/web/src/features/claim-tracking/record-view.ts:1` — B2 offered steps, input checks, key retention and messages (D18–D20).
- `apps/web/src/features/claim-tracking/useRecordStep.ts:1` and `RecordStepForms.tsx:1` — B2 key per command, in-flight guard and confirm dialogs (D19).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CLM-04-01 | A1. A scoped finance user records the carrier ticket on a SUBMITTED claim; a second ticket; a DRAFT claim. | 200, claim `IN_REVIEW` with the ticket, one event and one audit row without key or ticket; 409 `CLAIM_REFERENCE_ALREADY_SET`; 409 `INVALID_STATE_TRANSITION`. | unit + integration |
| AC-CLM-04-02 | A1. Full, partial and rejected responses; no ticket; a partial total at or above the requested amount. | `ACCEPTED` with the requested or partial total, `REJECTED` with 0; 409 `CLAIM_REFERENCE_REQUIRED`; 400 `VALIDATION_ERROR`; nothing written on refusal. | unit + integration |
| AC-CLM-04-03 | A1. Supplement after a rejection or a partial acceptance; after a full acceptance; a lower total after a supplement. | Back to `SUBMITTED`; 409 `INVALID_STATE_TRANSITION`; 409 `CLAIM_ACCEPTANCE_DECREASE` with the accepted total unchanged. | unit + integration |
| AC-CLM-04-04 | A1. The same key and command again, the same key with another command or claim, two concurrent requests with one key. | Replay with `replayed: true`, no new row; 409 `IDEMPOTENCY_CONFLICT`; exactly one step. | unit + integration |
| AC-CLM-04-05 | A1. Out-of-scope warehouse, another shop, unknown, malformed and undecodable ids. | The same 404; no write. | unit + integration |
| AC-CLM-04-06 | A1. No session, a role without `claim:verify_submit`, a revoked session. | 401, 403, 401 `SESSION_INVALID` with LOGIN; canonical envelope; no write. | integration |
| AC-CLM-04-07 | A1. Missing key, unknown kind or field, a non-integer amount, a duplicated key, malformed or oversized JSON; an amount outside the safe range on output. | 400 or 413 canonical envelope, claim unchanged; 500 fail-closed. | unit + integration |
| AC-CLM-04-08 | A2. A scoped finance user reads a claim with a reference, a partial acceptance and a supplement; a DRAFT claim. | 200 with the current status, reference, the three amounts separate and the steps oldest first; an empty timeline with null times. | unit + integration |
| AC-CLM-04-09 | A2. Days since submission and since the last carrier response; no submission row; no response. | Whole elapsed days from the database clock; null for a missing time. | unit |
| AC-CLM-04-10 | A2. An ACCEPTED claim with nothing received, one fully received, a REJECTED claim. | `accepted_unpaid` with acceptance time, days and the configured tier (null before the first tier); null for the other two. | unit + integration |
| AC-CLM-04-11 | A2. Out-of-scope, foreign, unknown, malformed and undecodable ids; no session; a role without `claim:verify_submit`; a malformed body on the read. | The same 404; 401; 403; 400 canonical envelope. | unit + integration |
| AC-CLM-04-12 | A2. The timer passes an accepted-but-unpaid claim past a tier twice; a claim that is not unpaid; a claim with an open alert that was supplemented. | One alert row and one valid EVT-COM-09-14 outbox row with the frozen payload; nothing; the alert resolved with one resolution row. | unit + integration |
| AC-CLM-04-13 | B1. The section reads a claim with a reference, a partial acceptance and a supplement; a claim with no step. | Status, reference, requested, carrier-accepted and received amounts shown separately, days since submission and since the last response, the steps oldest first in Vietnam time; "no step yet" and "not yet" for the empty claim; the truncation notice when `events_truncated`. | unit |
| AC-CLM-04-14 | B1. An accepted-but-unpaid claim, one before the first tier, one not unpaid. | A warning with the acceptance time, days and tier; "before the first tier"; no warning. | unit |
| AC-CLM-04-15 | B1. An off-contract 200 (extra key, another claim id, unsafe amount, invalid time, a step of the wrong shape, more than 200 steps), 400, 413, 500, a network error. | "Could not load, try again" with the lookup code; the reload sends the same GET; server text never shown. | unit |
| AC-CLM-04-16 | B1. 403, 404, a 401 for the stored session, a session another tab replaced. | Forbidden and not-found lock the section without reload; 401 signs out with its lookup code; replaced asks to reload the page. | unit |
| AC-CLM-04-17 | B2. A SUBMITTED claim without a reference, an IN_REVIEW claim with one, a REJECTED claim, a partially and a fully ACCEPTED claim; an invalid reference, a partial total of 0, not whole, or at or above the requested amount. | Only the steps D3 allows are offered; the closed body of D2 is sent; invalid input sends nothing and names the field. | unit |
| AC-CLM-04-18 | B2. A 200 for the command sent, a replay, an off-contract 200 (another claim, another kind, another reference or total, an extra key). | Recorded (or already recorded) and the timeline is re-read; an off-contract 200 is unknown with retry. | unit |
| AC-CLM-04-19 | B2. 409 `CLAIM_REFERENCE_ALREADY_SET`, `CLAIM_REFERENCE_REQUIRED`, `CLAIM_INCOMPLETE`, `CLAIM_ACCEPTANCE_DECREASE`, `INVALID_STATE_TRANSITION`, `IDEMPOTENCY_CONFLICT`, 400 `OUT_OF_RANGE`, another 400, 413. | Each is its own settled state with its own message; the key is dropped; server text never shown. | unit |
| AC-CLM-04-20 | B2. 409 `CONFLICT`, 500, a network error; a retry; 403, 404, 401, a replaced session. | Unknown keeps the key and command and the retry resends both unchanged; 403 and 404 lock the forms; 401 signs out; replaced asks to reload and check the timeline. | unit |

## UI states

No UI in A1 or A2. Slice B1 (D14–D17) adds the read part of the SCR-CASE-01 tracking section at `/claims/cases/{id}`:

| State | Shown | Actions |
|---|---|---|
| Loading | Skeleton with an accessible label | None |
| Loaded | Status, reference, three separate amounts, aging, accepted-but-unpaid warning, steps oldest first, read time | Reload |
| Empty timeline | "No step recorded yet"; times "not yet" | Reload |
| Forbidden (403) / not found (404) | Locked message with the lookup code | None |
| Session expired (401) | The screen's sign-in panel with the lookup code | Sign in |
| Replaced session | "Reload the page" with the lookup code | None |
| Could not load | Message with the lookup code; server text hidden | Try again (same GET) |

Slice B2 (D18–D20) adds the record actions inside the loaded section:

| State | Shown | Actions |
|---|---|---|
| Steps offered | The steps D3 allows for the shown status, or "no step can be recorded now" | Open the step's confirm dialog |
| Confirm dialog | What will be recorded; field errors before sending | Confirm, cancel |
| Sending | "Recording…"; the dialog stays open, the confirm is disabled | None |
| Recorded / already recorded | Success message with the lookup code; the timeline re-read | Other offered steps |
| Refused (each D3–D5 code, 400, 413) | Its own message, claim unchanged, lookup code; the timeline re-read | Other offered steps |
| Unknown | "May have been recorded"; lookup code | Retry (same key and body) |
| Forbidden / not found / replaced | Locked message with the lookup code | None |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Record steps (merged, #860) | Write API, table, contract, AC-01…07. About 660 TypeScript production lines (module, strict route reader, transitions), 72 schema and migration lines, and the generated contract. |
| A2 — Timeline and aging (this branch) | `GET` of a claim's steps with the current state, days since submission, since the last carrier response and accepted-but-unpaid aging (D9–D11); the `EVT-COM-09-14` producer and its resolution (D12); AC-08…12. About 400 TypeScript production lines, about 30 schema and migration lines, the contract. |
| B1 — Screen, read (this branch) | SCR-CASE-01 tracking section read part, D14–D17, AC-13…16. About 450 production lines in `apps/web/src/features/claim-tracking/`. |
| B2 — Screen, record (this branch) | Record actions for reference, response and supplement in the same section, D18–D20, AC-17…20. About 450 production lines in `apps/web/src/features/claim-tracking/`. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Record D9–D13 and the A2 matrix (AC-08…12).
- [x] T06 — A2 read, aging and producer with unit rows GREEN; HTTP + PostgreSQL spec written for the gate.
- [ ] T07 — Run the A2 HTTP + PostgreSQL suite in the isolated gate.
- [x] T08 — Record D14–D17 and the B1 matrix (AC-13…16).
- [x] T09 — B1 section with unit rows GREEN.
- [x] T10 — Record D18–D20 and the B2 matrix (AC-17…20).
- [x] T11 — B2 record actions with unit rows GREEN.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] Idempotency key with a unique constraint; no external call.
- [x] Audit holds ids and closed codes only; no money value or client text is logged.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/claim-tracking/claim-tracking-rules.unit.spec.ts src/claim-tracking/claim-tracking.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-CLM-04-03 | `apps/api/src/claim-tracking/claim-tracking-rules.unit.spec.ts` | RED with the non-decreasing check removed: a rejection after a partial acceptance set the total to 0. GREEN: 409 `CLAIM_ACCEPTANCE_DECREASE`. |
| AC-CLM-04-05 | `apps/api/src/claim-tracking/claim-tracking.unit.spec.ts` | RED with the shipment scope check removed: an HN-01 user recorded a step on an HCM-01 claim. GREEN: 404. |
| AC-CLM-04-01 | `apps/api/src/claim-tracking/claim-tracking-rules.unit.spec.ts` | Round 2 fix. RED with the status check before the ticket check: a reference on an `IN_REVIEW` claim with a ticket gave 409 `INVALID_STATE_TRANSITION`. GREEN: 409 `CLAIM_REFERENCE_ALREADY_SET` (also for `ACCEPTED`); the supertest now sends a second, different reference after `IN_REVIEW`. |
| D2 / migration CHECK | migration SQL applied to an in-memory PGlite (author scratch check, not a repo test) | Round 2 fix. RED on the round-2 migration: a `CARRIER_RESPONSE` row with `outcome` NULL was accepted (`NULL IN (...)` is unknown). GREEN: rejected; valid reference, response and supplement rows still accepted; a NULL reference or response amount still rejected. |
| AC-CLM-04-01…07 | both unit files | GREEN: 7 of 7 pass. |
| AC-CLM-04-11 | `apps/api/src/claim-tracking/claim-tracking-read.unit.spec.ts` | A2. RED with the read's scope check removed: an HN-01 user read an HCM-01 claim. GREEN: 404. |
| AC-CLM-04-08…12 | `claim-tracking-aging.unit.spec.ts`, `claim-tracking-read.unit.spec.ts`, `claim-unpaid-alerts.unit.spec.ts` | A2. GREEN: 11 of 11 pass with `bun test` from `apps/api`; the A1 unit rows still pass (7 of 7). |
| AC-CLM-04-08…11 | `apps/api/src/claim-tracking/claim-tracking-read.unit.spec.ts` | A2 fixture maintenance. All four cases failed after the fixed session expiry passed. All four pass with session timestamps derived from the current time and claim timeline timestamps fixed. |
| AC-CLM-04-08, 10, 11, 12 | `apps/api/src/claim-tracking/claim-tracking-timeline.supertest.spec.ts` | A2. Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1311-claim-tracking-timeline.txt` for the isolated gate. |
| AC-CLM-04-13…16 | `apps/web/src/tests/claim-tracking-decode.test.ts`, `claim-tracking-outcome.test.ts`, `claim-tracking-view.test.ts` | B1. GREEN with `bun test` from `apps/web`. |
| AC-CLM-04-18 | `apps/web/src/tests/claim-tracking-record-outcome.test.ts` | B2. RED with the command match removed from the 200 decoding: a 200 carrying a carrier response was shown as the recorded reference. GREEN: unknown with retry. |
| AC-CLM-04-19, 20 | `apps/web/src/tests/claim-tracking-record-view.test.ts` | B2. RED with the key kept after every answer: a settled refusal still held the key and locked the forms. GREEN: only unknown keeps the key and command. |
| AC-CLM-04-17…20 | `claim-tracking-record-view.test.ts`, `claim-tracking-record-outcome.test.ts` | B2. GREEN: 8 of 8 with `bun test` from `apps/web`; the B1 rows still pass. |
| AC-CLM-04-17 | Production Chromium on the claim case route | The keyboard-opened carrier response sheet used the old spelling on the base. At 1440 and 390 px the sheet shows Ship Dễ, closes on Escape without a write and keeps the original carrier reference visible. Both screenshots were inspected. Axe and document overflow checks passed. |
| AC-CLM-04-01…07 | `apps/api/src/claim-tracking/claim-tracking.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1310-claim-tracking.txt` for the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-CLM-04 --file docs/product-spec/work-items/FEAT-CLM-04.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/claim-tracking/claim-tracking-rules.unit.spec.ts src/claim-tracking/claim-tracking.unit.spec.ts src/claim-tracking/claim-tracking.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.

| Round | Head | Verdict | Notes |
|---|---|---|---|
| 1 | `041596577c96826805fb07697a9e2ba6ae1bdf07` | PASS (Claude) | No P0/P1. |
| 2 | `4e7557bdb8b1a099bdfe46bec5b33a1e4ab27b5d` | CHANGES_REQUIRED (Codex) | P1 second reference after `IN_REVIEW` gave `INVALID_STATE_TRANSITION`: ticket check moved before the status check. P1 migration CHECK accepted a response with NULL `outcome`: explicit `outcome IS NOT NULL`; other clauses already NULL-safe. |
| 3 | pending | pending | |
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Claims queue follow-up — Slice A (API)

- **D21.** The owner approved a dedicated queue. `GET /api/v1/claims` and `/api/v1/claims/summary` require the live `shipment:track_exceptions` grant (default OWNER, OPS_CSKH, WAREHOUSE, FINANCE). Both read one shop-scoped snapshot per request and apply D1 location grants to the claim and its shipment before counting or paging. D9 continues to govern the individual timeline.
- **D22.** Exact ticket or tracking code, carrier, the four CLM policy types, assignee UUID and inclusive shop-local creation dates filter both reads. The list also accepts one of the six stored statuses, pages of 25 by default (max 100), and update time descending, creation time descending or required deadline ascending, then ID ascending. The summary returns every status including zeros. Requested and carrier-accepted VND remain distinct. Evidence counts active, undeleted claim attachments within the reader's location grants. A nullable same-shop assignee FK supports the filter and D27 display names for active users. Existing claims start unassigned. Creation, assignment commands and recovered amounts are outside these two reads.
- **AC-CLM-04-21…23.** Match an exact ticket across shops and warehouses, exclude a mismatched shipment tenant, and reconcile list and summary totals. Verify stable paging, zero counts, combined filters, both boundaries of a shop-local date, attachment scope and the public field projection. Both routes return canonical 401/403 before invalid-query 400. Evidence: `claim-queue.unit.spec.ts` and `claim-queue.supertest.spec.ts` passed on a freshly migrated PostgreSQL 16 database. Both API typechecks and `bun run contract:check` passed.
- **Allowed paths.** `apps/api/src/claim-tracking/claim-queue*.ts`, `apps/api/src/claim-tracking/claim-tracking.module.ts`, `apps/api/src/exceptions/exceptions.supertest-support.ts` (share the real HTTP fixture), `apps/api/test-manifest/2150-claim-queue.txt`, `prisma/schema.prisma`, `prisma/migrations/20261210180000_feat_clm_04_queue_assignee/migration.sql`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts` and this Work Item. Codex authored the operator-assigned slice in `.worktrees/1210-claims-queue-api` from `402f69f4ebcf236c46e6a9c29b1ecd5b0e76e010`.

## Claims queue follow-up — Slice B (web)

- **D23.** The “Khiếu nại” navigation opens the read-only `/claims` queue for D21 readers. Staff with only `claim:verify_submit` retain the existing case lookup. Each row opens its scoped summary, with a link to the existing case screen for readers who also hold that grant.
- **AC-CLM-04-24.** All six status counts come from the summary, including zeros. Exact search on Enter, carrier and inclusive creation dates apply to both reads. Status and pagination apply only to the list. Show requested and carrier-accepted VND separately, local dates, and one detail action in desktop rows and 390 px cards. Show a retryable error for an inconsistent page, a dedicated denial for either read's 403, and clear the previous shop's details on a session switch.
- **Evidence.** `claim-queue.test.ts` covers grants, query parameters and decoding. An empty first page reporting one claim initially decoded as an empty queue and now fails closed. `claim-queue.interactions.spec.ts` exercises the real route with stubbed HTTP, including filter chips, paging, recovery, keyboard detail and axe at both widths.
- **Allowed paths.** `apps/web/src/app/claims/page.tsx`, `apps/web/src/features/claim-queue/**`, `apps/web/src/components/shell/navigation.ts`, `packages/contracts/src/index.ts` (existing queue schema type exports), the two tests above under `apps/web/src/tests/` and `apps/web/e2e/` respectively, and this Work Item. Operator-assigned checkout `.worktrees/1210-pool-claims-web` from `4f56e10c7d52eb9e1e85f7c989515be3b4e7cd0d`.

## Residual limitations

A2 does not back-fill tiers skipped while the timer was down, and a claim accepted again after a resolution does not alert the same tier again (D12). Closing a claim and recovery receipts belong to `FEAT-CAS-03`. A supplement is not checked against a deadline (D3). Steps are entered by a person; no carrier response is fetched. The HTTP + PostgreSQL suite was not executed locally. The B1 and B2 sections have unit evidence only (no browser run locally). After a 401 the screen signs out, but the AppShell remount drops the screen's state, so the 401 lookup code is not shown on the sign-in panel (B2 does not promise it; B1's AC-CLM-04-16 wording overstates this). The section does not re-read by itself after the submission section records a submission on the same screen; its read time is shown and the reload action fetches the new state.

### Navigation follow-up (2026-12-10)

- The claims queue adds a sixth sidebar section for a shop owner who can track exceptions, so the shell switches to the compact sidebar. In that layout only the active section lists its entries.
- `e2e/shop-capabilities-console.interactions.spec.ts` now opens each section's own page before it checks that section's capability-gated entries.

### Mockup A — claims queue
- Map the queue to four summary tiles, shared filters and a table with stacked mobile rows; the detail view remains read-only.
- Keep requested and carrier-accepted money separate, put technical references behind a disclosure, and preserve read-only access. The optional owner picker reuses the shop-scoped D27 roster; it lists active staff with the tracking grant, not every historical assignee. Type and assignee apply to both reads; sorting affects only the list.
