# FEAT-CLM-03 — Submit a claim only after a person confirms it

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CLM-03` |
| Feature ID | `FEAT-CLM-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 121, S10, Settlement, bank, cases and claims |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses the foundation `claims` table, sessions and RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` grants), the actor lock (`lockAndAuthorizeActor`), the order scope rule (`FEAT-SRC-01`), the UUID-only audit correlation (`TASK-AI-268`) and the strict JSON reading of `FEAT-IMP-04`. `FEAT-CLM-01` (deadline) is not imported. Slice A2 reuses merged `FEAT-CLM-02` A1/A2 (#823, #930: the evidence checklist and its completeness verdict, which reads the merged `FEAT-CLP-01` A3 resolver #904). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice B, 2026-12-04; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A claim sent twice, sent after its deadline, or sent by someone outside the shipment's warehouse misleads the carrier and the shop's recovery figures. A1 never calls a carrier: the carrier step is recorded as manual. |
| Allowed paths | `apps/api/src/claim-submissions/**`, one import and one module line in `apps/api/src/app.module.ts`, one registration in `apps/api/src/body-parsers.ts`, `prisma/schema.prisma` (`ClaimSubmission` and its two back-relations), `prisma/migrations/20261204080000_feat_clm_03_claim_submissions/**`, `apps/api/test-manifest/1180-claim-submission.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, this Work Item, its register row and one TRACEABILITY row. Slice B: `apps/web/src/app/claims/cases/[id]/page.tsx`, `apps/web/src/features/claim-submit/**`, one optional `headers` field in `apps/web/src/features/claim-policies/session-request.ts`, the `ClaimSubmission` type exports in `packages/contracts/src/index.ts`, `apps/web/src/tests/claim-submit-*.test.ts` and `apps/web/e2e/claim-submit*.ts`. Slice A2: `apps/api/src/claim-submissions/**`, `apps/api/src/claim-evidence/claim-evidence.service.ts` and `claim-evidence.module.ts` (export the checklist assembly, no behaviour change), `apps/api/test-manifest/1216-claim-submission-gates.txt`, `docs/product-spec/contracts/openapi.yaml` (the `submitClaim` description), `packages/contracts/src/openapi.ts`, `apps/web/src/features/claim-submit/submit-claim-api.ts`, `apps/web/src/features/claim-submit/submit-view.ts`, `apps/web/src/tests/claim-submit-*.test.ts`. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-clm-03-a2` |
| Implementation checkout | A1 `.worktrees/clm03` from main `5a152e47`; Slice B `.worktrees/clm03b` from main `4d517158` |
| Pull Request | A1 #856 and B #947 (merged). Slice A2 pending, proposed title `[FEAT-CLM-03] Slice A2: a claim is recorded as submitted only when an approved policy applies and its required evidence is all there`. |

## Business outcome

A finance user confirms a drafted claim and ShipDe records it as submitted exactly once, with who confirmed it and when. Since no carrier claim API is connected yet, the submission is marked for manual filing with the carrier, so nobody believes the carrier already received it. Automatic submission stays off. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [PR-06 Manage a claim](../docs/02-business/END-TO-END-PROCESSES.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-CLM-03 Claim submission modes: confirm-first or policy-authorized automatic. |
| [Business rules, BR-CLM-02 and the claim submission decision](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Automatic submission needs shop opt-in, eligible type, verified rules, complete evidence, amount limit, unexpired deadline and idempotency. |
| [DEC-008](../docs/00-control/BASELINE-AND-DECISIONS.md) | Manual-confirmed or policy-authorized automatic; limits and audit are mandatory. |
| [Errors, idempotency and retry](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | Claim submission needs an idempotency key; same key and request replays, a different request conflicts; claim submission is never blindly retried. |
| [Vertical slice plan, Slice 10](../docs/07-ai-build/VERTICAL-SLICE-PLAN.md) | Confirm-first submission; the auto-submit framework stays disabled until carrier capability is confirmed. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Verify/submit claim" (`claim:verify_submit`); enabling automatic submission is Owner plus finance. |

## Preconditions and dependencies

`claims` exists on main (status `DRAFT` by default, a deadline, a requested amount) and no API writes it. No carrier claim adapter exists (`CLAIM_TICKET` is catalogued in FEAT-CAR-06 but has no command). No shop setting for automatic submission exists.

## Decisions and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. The author (Claude) decided the following on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — Authorization and scope.** `claim:verify_submit` (OWNER, ACCOUNTANT, FINANCE) is checked by the guard and again under `lockAndAuthorizeActor` inside the write transaction; a session ended meanwhile is 401 `SESSION_INVALID` with `next_action: LOGIN`, a session without a shop is 403 before the id, key or body is read. A write needs a warehouse or branch grant on the claim's shipment (the merged order scope rule with tenant-wide search switched off, which never grants a write) and on every branch or warehouse the claim itself names. An unscoped grant on both dimensions (the system Owner, or `*` grants) passes. Foreign, missing, out-of-scope and malformed ids give the same 404 `RESOURCE_NOT_FOUND`.
2. **D2 — Confirmation.** The body is exactly `{"confirm": true}`: a missing or non-`true` confirm, any other key (including `mode`) or a non-object body is 400 with field names only. The `Idempotency-Key` header is required, 16–128 printable ASCII characters (0x20–0x7E, space included; control characters and non-ASCII are refused, round 4).
3. **D3 — State checks.** Only a `DRAFT` claim is submitted (else 409 `INVALID_STATE_TRANSITION`); a claim whose deadline has passed by database time is 409 `CLAIM_DEADLINE_PASSED`. That time is `clock_timestamp()` read after the actor and claim locks are held, not `now()` (frozen at transaction start, so a request that waited for a lock past the deadline would still submit); the same reading is the recorded `submitted_at`, so a submission is always before its deadline (decision table: do not promise recovery); a claim without a positive requested amount is 409 `CLAIM_INCOMPLETE`. A claim already submitted under another key is 409 `CLAIM_ALREADY_SUBMITTED`: nothing is ever resent.
4. **D4 — Idempotency and concurrency.** The submission row is also the idempotency record: shop, claim, key and a SHA-256 request hash (the body is fixed, so the hash binds the key to the claim). `UNIQUE(claim_id)` and `UNIQUE(merchant_id, idempotency_key)`. The same key for the same claim replays the recorded result with `meta.replayed: true` and no new row or audit; for another claim it is 409 `IDEMPOTENCY_CONFLICT`. The decision runs in one RepeatableRead transaction (`inScopeSnapshot`, retried on serialization failure) and locks the claim row `FOR UPDATE`; a request that waited for a concurrent submission of the same claim fails with a serialization error and reruns against the committed row. A unique violation (a concurrent request took the key or the claim) reruns the whole decision once, then answers 409 `CONFLICT` (retryable).
5. **D5 — Carrier step.** No carrier adapter is wired, so every submission is recorded with `carrier_status: MANUAL_REQUIRED` and nothing is sent. The claim moves `DRAFT -> SUBMITTED` in the same transaction.
6. **D6 — Automatic submission off by default.** `submissionDecision` implements the decision table; with the default `AUTO_SUBMIT_DISABLED` policy it never returns `AUTO_SUBMIT_ELIGIBLE`, and only an enabled policy naming the claim type, with the amount within its limit, complete evidence, a verified policy and an unexpired deadline does. No route, job or setting can enable it in A1, and the API accepts no mode.
7. **D7 — Route hygiene.** A path guard registered in `applyBodyParsers` turns an undecodable id (`%FF`) into a fixed unknown id (401/403 first, then the canonical 404). A route-scoped 1 KB reader refuses non-JSON, invalid UTF-8, a duplicated key or an oversized body, but never answers itself: it records the reason on the request (an oversized body is drained, not buffered, and its `content-length` / `transfer-encoding` headers are dropped so the global parser never reads it) and the controller raises the canonical 400/413 envelope only after the session, permission and shop checks, so D1's 401/403 always come first (round 2). An empty body becomes `{}`.
8. **D8 — Audit and errors.** One `CLAIM_SUBMITTED` audit row per submission with ids and closed codes only (status, submission id, mode, carrier status, correlation id only when it is a UUID); the key is never stored in the audit. The merged `OrderErrorFilter` writes every error as the canonical envelope with `meta.correlation_id` and logs only the error class.

9. **D9 — Slice B is the submission part of SCR-CASE-01.** A new route `/claims/cases/{id}` (the IA path of SCR-CASE-01) hosts a "Gửi khiếu nại" section. No API reads a claim yet (no `GET /claims/{id}` on main), so the screen shows the claim id from the URL and the confirm dialog only; amounts, deadline, evidence and timeline wait for the slices that publish them (FEAT-CLM-01/02/04 Slice B). The API is the authority for every state: the screen never guesses status, deadline or permission before the answer, and the confirm action is offered to every signed-in user (a role without `claim:verify_submit` gets the 403 state).
10. **D10 — Confirmation and the request.** The dialog (`Sheet`, native modal, named by its title) says what will happen: ShipDe records the claim as submitted once, nothing is sent to the carrier, and someone must still file it with the carrier by hand. The confirm button stays refused until the user ticks that they checked the evidence and the carrier's policy (A1's residual limitation: the person attests to both until A2). Confirm sends `POST /api/v1/claims/{id}/submit` with body exactly `{"confirm":true}`, `Authorization` and an `Idempotency-Key` of 32 lowercase hex characters drawn with `crypto.getRandomValues` (inside D2's 16-128 printable ASCII). Cancel or close sends nothing. Requests go through the merged claim-policy `sessionRequest`, so nothing is sent for, and no answer is used from, a session another tab replaced.
11. **D11 — One key per claim screen, one request at a time.** The key is created on the first confirm and kept by the screen for that claim until a settled answer; every retry resends the same key and body, so a lost answer that committed replays (`meta.replayed: true`) instead of submitting again. A module-level busy flag refuses a second confirm (double click, Enter) before React re-renders. A reload or sign-out loses the key; a new key is still safe because the API never submits a claim twice (409 `CLAIM_ALREADY_SUBMITTED`, D3).
12. **D12 — Outcomes.** 200 decoded strictly against `ClaimSubmissionResponse` (closed envelope, `data` and `meta`; uuid ids; `claim_status` `SUBMITTED`, `mode` `CONFIRMED`, `carrier_status` `MANUAL_REQUIRED`; `submitted_at` through the merged strict RFC 3339 parser; `meta.replayed` boolean; `data.claim_id` equal to the requested id) shows "submitted, file manually with the carrier" with the time in Vietnam time. 409 by `error.code`: `CLAIM_ALREADY_SUBMITTED` and `INVALID_STATE_TRANSITION` (already submitted / no longer a draft), `CLAIM_DEADLINE_PASSED` (expired), `CLAIM_INCOMPLETE` (no requested amount): settled, the confirm action is withdrawn, the key is dropped. 403 forbidden and 404 not found lock the section with no retry. 400 and 413 (the screen's own request was refused) are settled with no write. 401 for the still-stored session signs out and the page shows the sign-in panel with the 401's lookup code. Every other answer (5xx, 409 `CONFLICT` or `IDEMPOTENCY_CONFLICT`, any other 4xx, a network error, an off-contract 200) is "outcome unknown, retry": the claim may or may not have been recorded, and the retry button resends the same key (D11). Server `error.message` text is never shown.
13. **D13 — Lookup code.** Every outcome other than the confirm state shows a lookup code: body `meta.correlation_id`, else the `x-correlation-id` header, else a client fallback (UUID v4) allocated when the request starts. A network error shows the fallback.

14. **D14 — A2 gates on a manual submission.** After the A1 checks (replay, already submitted, state, deadline, amount, in that order), the submission assembles the merged FEAT-CLM-02 checklist for the claim in the same RepeatableRead snapshot, with the submitter's locked grants (`ClaimEvidenceService.assemble`, the code `GET /claims/{id}/evidence` runs after its own actor check; only evidence the submitter may see counts, CLM-02 D10). Verdict `UNKNOWN` (no approved policy in force, two in force, unsupported carrier or claim type, unreadable policy) is 409 `CLAIM_POLICY_NOT_APPROVED` with one field `policy` whose code is the CLM-02 reason. Verdict `INCOMPLETE` is 409 `CLAIM_EVIDENCE_INCOMPLETE` with one field `evidence` per missing code, in checklist order. Only `COMPLETE` is submitted; nothing is written on a refusal. A replay of a recorded submission is never re-gated.
15. **D15 — A2 audit.** The `CLAIM_SUBMITTED` audit row also records the policy version that justified the submission (`policy_id`, `policy_version`); no evidence ids or text. No table change.
16. **D16 — A2 screen.** SCR-CASE-01 maps the two new 409s to settled states: "no approved claim policy applies" and "required evidence is missing"; the confirm action is withdrawn and the key dropped, as for `CLAIM_INCOMPLETE`. Server text and field codes are not shown.

## Author boundary and scope

In scope (A2): D14–D16 only. No new route, permission, table or migration.

In scope: `POST /api/v1/claims/{id}/submit` with D1–D8, the `claim_submissions` table, the decision function, its OpenAPI operation and schemas with generated types, unit specs and an HTTP + PostgreSQL spec.

Out of scope: requiring complete evidence (needs the FEAT-CLM-02 completeness verdict) and an approved effective policy (FEAT-CLP-01 A3) before a manual submission, the shop's automatic-submission setting and its Owner plus finance approval, any carrier claim command, claim tracking (FEAT-CLM-04) and the SCR-CASE-01 confirm dialog.

## Business rules and edge cases

- The tenant is the session's; the claim and its shipment are both read with the session `merchant_id`.
- A replay after the claim moved on still returns the recorded submission; it never submits again.
- An expired, amountless or non-draft claim is left unchanged with no submission row.

## API, event and data impact

New write operation `submitClaim` and schemas `ClaimSubmitInput`, `ClaimSubmission`, `ClaimSubmissionResponse` with generated types. Migration `20261204080000_feat_clm_03_claim_submissions` adds `claim_submissions` (additive; CHECK `mode IN ('CONFIRMED')`, `carrier_status IN ('MANUAL_REQUIRED')`, non-empty key, hex hash). No event or job.

## WHERE (key files)

- `apps/api/src/claim-submissions/claim-submissions.controller.ts:37` — route, guards, shop session check.
- `apps/api/src/claim-submissions/claim-submissions.service.ts:120` — transaction, scope, idempotency, state checks, write and audit.
- `apps/api/src/claim-submissions/claim-submission-input.ts:25` — body and key validation, request hash, decision table.
- `apps/api/src/claim-submissions/claim-submission-http.ts:35` — path guard and body reader.
- `prisma/migrations/20261204080000_feat_clm_03_claim_submissions/migration.sql:4` — table, unique keys, CHECK.
- `apps/web/src/features/claim-submit/submit-claim-api.ts:1` — Slice B request, strict 200 decoding, outcome per answer, lookup code (D10, D12, D13).
- `apps/web/src/features/claim-submit/submit-view.ts:1` — Slice B key retention and every message and action (D11, D12).
- `apps/web/src/features/claim-submit/useClaimSubmit.ts:1` — Slice B one key per screen, one request in flight per claim (D11).
- `apps/web/src/features/claim-submit/ClaimSubmitPanel.tsx:1` — Slice B confirm dialog and states.
- `apps/web/src/app/claims/cases/[id]/page.tsx:1` — Slice B route; `ClaimCaseScreen.tsx` signs out on a 401 and keeps its lookup code.
- `apps/web/src/features/claim-submit/session-handoff.ts:1` — post-merge fix: the 401 lookup code crosses AppShell's remount in module memory, keyed by claim and a session-token fingerprint (D12).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CLM-03-01 | A1. A scoped finance user confirms a DRAFT claim. | 200; claim `SUBMITTED`; one submission `CONFIRMED`/`MANUAL_REQUIRED`; one audit row without the key. | unit + integration |
| AC-CLM-03-02 | A1. The same key again, the same key on another claim, two concurrent requests with one key. | Replay with `replayed: true` and no new row; 409 `IDEMPOTENCY_CONFLICT`; exactly one submission. | unit + integration |
| AC-CLM-03-03 | A1. Another key on a submitted claim; a non-DRAFT, expired or amountless claim. | 409 `CLAIM_ALREADY_SUBMITTED`, `INVALID_STATE_TRANSITION`, `CLAIM_DEADLINE_PASSED`, `CLAIM_INCOMPLETE`; nothing written. | unit + integration |
| AC-CLM-03-04 | A1. Out-of-scope warehouse, another shop, unknown, malformed and undecodable ids. | The same 404; no write. | unit + integration |
| AC-CLM-03-05 | A1. No session, a role without `claim:verify_submit`, a revoked session. | 401, 403, 401 `SESSION_INVALID` with LOGIN, also when the body is malformed, non-JSON or oversized; canonical envelope. | unit + integration |
| AC-CLM-03-06 | A1. Missing key, `confirm` false or missing, an extra key, a duplicated key, malformed or oversized JSON. | 400 or 413 canonical envelope; claim unchanged. | unit + integration |
| AC-CLM-03-07 | A1. The decision table with the default and an enabled policy. | Default never auto-submits; enabled only within type and limit; expired and incomplete never auto-submit. | unit |
| AC-CLM-03-08 | B. A user opens `/claims/cases/{id}` and the confirm dialog; cancels; then ticks the attestation and confirms. | Cancel sends nothing; confirm is refused until ticked; one POST with body `{"confirm":true}`, bearer token and a 32-hex `Idempotency-Key`. | unit + interaction |
| AC-CLM-03-09 | B. The user confirms twice quickly while the request is pending. | Pending status shown, confirm `aria-disabled`; exactly one request. | unit + interaction |
| AC-CLM-03-10 | B. 200 on contract, fresh or `replayed`; 200 off contract. | Submitted-for-manual-filing state with Vietnam time and lookup code (replay note when replayed); off-contract is the retry state. | unit + interaction |
| AC-CLM-03-11 | B. 409 `CLAIM_ALREADY_SUBMITTED` or `INVALID_STATE_TRANSITION`. | Already-submitted state; no confirm or retry action; server text hidden. | unit + interaction |
| AC-CLM-03-12 | B. 409 `CLAIM_DEADLINE_PASSED` or `CLAIM_INCOMPLETE`. | Expired or incomplete state with its reason; no confirm or retry action. | unit + interaction |
| AC-CLM-03-13 | B. 403 or 404. | Forbidden or not-found state with lookup code; section locked. | unit + interaction |
| AC-CLM-03-14 | B. 401 for the stored session; an answer after another tab replaced the session. | Sign-out and sign-in panel with the 401 lookup code; a replaced session shows reload and never signs out. | unit + interaction |
| AC-CLM-03-15 | B. 503, network error, 409 `CONFLICT`; then retry. | Outcome-unknown state with lookup code; retry resends the same key and body; a replayed 200 settles it. | unit + interaction |
| AC-CLM-03-16 | A2. A DRAFT claim with no approved policy in force, two in force, or an unsupported claim type. | 409 `CLAIM_POLICY_NOT_APPROVED`, field `policy` with the reason; claim unchanged, no submission row or audit. | unit + integration |
| AC-CLM-03-17 | A2. An approved policy requires evidence the submitter cannot see or the shop does not hold; then all of it is there. | 409 `CLAIM_EVIDENCE_INCOMPLETE` with one `evidence` field per missing code; nothing written. Complete: 200 and the audit names the policy id and version. | unit + integration |
| AC-CLM-03-18 | A2. SCR-CASE-01 receives either new 409. | Settled policy or evidence state; no confirm or retry action; server text hidden. | unit |

## UI states

No UI in A1. Slice B (D9-D13) adds the confirm dialog to SCR-CASE-01 at `/claims/cases/{id}`:

| State | Shown | Actions |
|---|---|---|
| Confirm | Dialog with the claim id, the manual-filing notice and the attestation checkbox | Confirm (refused until ticked), Cancel |
| Pending | `role=status` "Đang gửi…", confirm button `aria-disabled` | none (a second confirm sends nothing) |
| Submitted for manual filing | `role=status`, submission time (Vietnam time), "file with the carrier by hand", replay note when `replayed` | Close |
| Already submitted / not a draft | `role=alert` | Close |
| Expired / incomplete | `role=alert`, the reason | Close |
| Forbidden / not found | `role=alert`, lookup code, section locked | none |
| Session expired | page sign-in panel with lookup code | Sign in |
| Retryable (outcome unknown) | `role=alert`, "may or may not be recorded", lookup code | Retry with the same key |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Confirmed submission (this branch) | Write API, table, contract, AC-01…07. About 450 production lines including the contract and migration. |
| A2 — Gates (this branch) | Require an approved effective policy and complete evidence before a manual submission (D14–D16), AC-16…18. |
| A3 — Automatic submission | Shop opt-in with Owner plus finance approval, type and amount limits, and a carrier claim adapter once the capability is verified. |
| B — Screen (this branch) | SCR-CASE-01 confirm dialog at `/claims/cases/{id}`, D9-D13, AC-08…15. About 350 production lines. Claim details (amounts, deadline, evidence, timeline) wait for the claim read API. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — A2: D14–D16, gate tests (RED then GREEN), screen states.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] Idempotency key with unique constraints; no blind resend; no external call.
- [x] Audit holds ids and closed codes only; no money value or client text is returned or logged.

## Verify & RED

AC-CLM-03-08, AC-CLM-03-10 and AC-CLM-03-12 use the product name “Ship Dễ” in the submission instructions, confirmation sheet, manual filing reminder and expired deadline notice. The earlier spelling failed the Chromium assertion for the instructions. The case route passed the submitted and expired flows on the production build at 1440px and 390px, with no Axe violations.

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/claim-submissions/claim-submissions.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-CLM-03-04 | `apps/api/src/claim-submissions/claim-submissions.unit.spec.ts` | RED with the shipment scope check removed: the HCM-01 claim was submitted by an HN-01 user. GREEN: 404. |
| AC-CLM-03-03 | same file | RED with the already-submitted check removed: a second key submitted the claim again. GREEN: 409 `CLAIM_ALREADY_SUBMITTED`. |
| AC-CLM-03-01…07 | same file | GREEN: 8 of 8 pass. |
| AC-CLM-03-05, D1/D7 (round 2) | `apps/api/src/claim-submissions/claim-submission-http.unit.spec.ts` | RED on the round-1 reader and controller: a `text/plain`, repeated-key, malformed or over-1 KB body was answered 400/413 by the reader itself (`answered: true`), before the guards; the controller never produced 413 or `INVALID_JSON`. GREEN: 2 of 2; the reader passes the request on with the reason recorded, a shopless session gets 403, a shop session the canonical 400/413, and the service is never called. |
| AC-CLM-03-05, D1/D7 (round 2) | `apps/api/src/claim-submissions/claim-submission-http.unit.spec.ts` (production `applyBodyParsers` chain on a real Express app) | RED on the first round-2 reader: it set `req._body`, which body-parser 2.4.0 ignores, and passed on a refused body while the stream was unfinished, so the global JSON parser still answered 415 (`charset=iso-8859-1`), 400 (malformed) or 413 (beyond its limit) before the guards. GREEN: 3 of 3; a refused body clears `req.body` and drops `content-length` / `transfer-encoding` before passing on, so every case reaches the route with the reason recorded. |
| AC-CLM-03-03, D3 (round 3) | `apps/api/src/claim-submissions/claim-submissions.unit.spec.ts` (the stub answers `now()` with the transaction start and `clock_timestamp()` with the time after a 2 s lock wait) | RED on `d890f2f8`: a claim whose deadline fell between BEGIN and the end of the lock wait was submitted (200), because the claim read compared `deadline_at <= now()`. GREEN: 409 `CLAIM_DEADLINE_PASSED` with no submission, audit or status change; an open claim records `submitted_at` from the same post-lock reading. Unit file 9 of 9, HTTP unit 3 of 3. |
| AC-CLM-03-05, D2 (round 4) | `apps/api/src/claim-submissions/claim-submissions.unit.spec.ts` | RED on `115a7c37`: the key `claim submit 1234` (16–128 printable ASCII) was refused `Idempotency-Key:INVALID_VALUE`, because the pattern started at 0x21. GREEN: the pattern is 0x20–0x7E; a spaced key and a 128-character key ending in a space pass, a tab, DEL, non-ASCII or 129-character key is refused. Unit file 9 of 9, HTTP unit 3 of 3. The supertest submits with a spaced key and replays it (CI). |
| AC-CLM-03-08…15 | `apps/web/src/tests/claim-submit-outcome.test.ts`, `claim-submit-request.test.ts`, `claim-submit-view.test.ts` (`bun test`, auto-discovered by `scripts/run-unit-tests.mjs`) | GREEN: 7, 7 and 6 of 6 pass. Off-contract 200 bodies (extra keys, wrong claim id, wrong enums, impossible date) are the retry state; server text never appears in an outcome. |
| AC-CLM-03-08…15 | `apps/web/e2e/claim-submit.interactions.spec.ts` (Playwright, stubbed HTTP, axe on the open dialog) | Written and type-checked, not run locally (no Playwright locally by rule); runs in CI's interactions suite. |
| AC-CLM-03-01…06 | `apps/api/src/claim-submissions/claim-submissions.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1180-claim-submission.txt` for the isolated gate. |
| AC-CLM-03-16, 17 (A2) | `apps/api/src/claim-submissions/claim-submissions.unit.spec.ts`, `claim-submission-gate.unit.spec.ts` (`bun test`) | RED (Claude, 2026-12-04) with the service not calling the checklist: 9 pass / 3 fail (the three A2 tests: a policy-less claim and an incomplete one were submitted, the audit had no policy). GREEN: 12 of 12 and 1 of 1. CLM-02 unit files unchanged: 20 of 20 with the extracted `assemble`. |
| AC-CLM-03-18 (A2) | `apps/web/src/tests/claim-submit-outcome.test.ts`, `claim-submit-view.test.ts`, `claim-submit-request.test.ts` | GREEN 20 of 20. |
| AC-CLM-03-16, 17 (A2) | `apps/api/src/claim-submissions/claim-submissions.supertest.spec.ts` | Written and spec-typechecked, not run locally (no database by rule). Fixtures now seed an approved GHN LOST policy requiring DELIVERY_PROOF and a DELIVERED event, so the A1 rows still submit. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-CLM-03 --file docs/product-spec/work-items/FEAT-CLM-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/claim-submissions/claim-submissions.unit.spec.ts src/claim-submissions/claim-submissions.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.

| Round | Head | Verdict | Notes |
|---|---|---|---|
| 1 | `10e20da2` | PASS | No P0/P1. |
| 2 | `3d8a3d7f` | CHANGES_REQUIRED | P1: the pre-routing body reader answered 400/413 before 401/403 (D1, AC-CLM-03-05). Fixed: the reader records the reason and passes the request on; the controller raises the same envelope after the guards and the shop check. Supertest adds 401/403 probes with non-JSON, repeated-key and oversized bodies. Same class (found on another branch): body-parser 2.4.0 ignores `req._body`, so a refused body passed on mid-stream still reached the global JSON parser; the reader now drops the body headers and clears `req.body`. |
| 3 | `d890f2f8` | CHANGES_REQUIRED | P1: the deadline was checked with `now()`, fixed at transaction start, so a request that waited for the actor lock could submit an expired claim (D3). Fixed: the claim read returns `deadline_at`; after the locks the service reads `clock_timestamp()` once, answers 409 `CLAIM_DEADLINE_PASSED` if the deadline is not after it, and records that reading as `submitted_at` (the module's only other `now()`, which had the same frozen-time flaw). |
| 4 | `115a7c37` | CHANGES_REQUIRED | P1: the key pattern started at 0x21, so a 16–128 character key with a space was refused although D2 allows printable ASCII (0x20–0x7E). Fixed: the pattern is 0x20–0x7E. Same class checked: the module has no other key or ASCII pattern. `carrier-accounts` on main uses 0x21–0x7E, but its Work Item does not define the key as printable ASCII, so it is left unchanged (out of scope). |
| 5 | pending | pending | |
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

### Post-merge bug fixes

| Branch | Finding | Fix | Evidence |
|---|---|---|---|
| `fix/feat-clm-03-401-lookup-code` | P1 (D12, AC-CLM-03-14; also FEAT-CLM-04 AC-CLM-04-16): `ClaimCaseScreen` kept the 401 lookup code in React state, but logout makes AppShell render the page without its chrome, so the screen remounted and the code was lost; the signed-out view showed sign-in with no lookup code. The interaction spec mounts the screen without AppShell, so it did not catch it. | The code is handed off in module memory (`session-handoff.ts`), keyed by claim id and an FNV-1a fingerprint of the ended token (the token is never kept), taken once by the signed-out view's mount effect, discarded by a signed-in mount under another session, and expired after 5 s. Register status unchanged. | `apps/web/src/tests/claim-submit-session-handoff.test.ts` (RED before the fix: the signed-out view had no handoff; GREEN after). |

## Residual limitations

From Slice A2 a manual submission requires an approved effective policy and complete visible evidence. Evidence codes with no source on main (packing photo or video, invoice, correspondence; CLM-02 D3) can never be met, so a policy requiring one refuses every submission until those uploads exist (FEAT-CLM-02 A3). Automatic submission exists only as the decision function and cannot be enabled. The HTTP + PostgreSQL suite was not executed locally.

### Theo dõi thiết kế màn hình gửi khiếu nại
- Dùng tiêu đề, thẻ nội dung và trạng thái chung; đặt mã tra cứu trong phần chi tiết kỹ thuật.
- Giữ nguyên xác nhận, quyền gửi, khóa chống trùng và quy trình nộp khiếu nại thủ công.
