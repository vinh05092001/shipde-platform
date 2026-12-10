# FEAT-EXC-04 — Operators request a confirmed redelivery of a failed delivery

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-EXC-04` |
| Feature ID | `FEAT-EXC-04` |
| Status | `IN_PROGRESS` |
| Delivery order | 73, S05, Tracking, recipient and exceptions |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` grants), the order scope rule (`FEAT-SRC-01`), the carrier capability registry (`FEAT-CAR-06`) and the foundation `exception_cases`, `shipments` and `audit_logs` tables. Base: `origin/main` only; FEAT-EXC-01/02/03 are in flight and not needed. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04); `GEMINI` (Slice B, 2026-12-05; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A duplicate or unconfirmed command could ask a carrier to redeliver twice or against the operator's intent; a wrong scope lets a user act on another warehouse's or shop's case. A1 records the command only: no carrier call, no money. A2 records the operator's manual checklist progress and close; still no carrier call. |
| Allowed paths | B: `apps/web/src/app/exceptions/[id]/redelivery/page.tsx`, `apps/web/src/features/exception-redelivery/exception-redelivery-api.ts`, `apps/web/src/features/exception-redelivery/ExceptionRedeliveryPanel.tsx`, `apps/web/src/features/exception-redelivery/ExceptionRedeliveryScreen.tsx`, `apps/web/src/tests/exception-redelivery.test.ts`, `apps/web/e2e/exception-redelivery.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1/A2: `apps/api/src/exception-redelivery/**`, one import and one module line in `apps/api/src/app.module.ts`, the parser registration in `apps/api/src/body-parsers.ts`, `prisma/schema.prisma`, `prisma/migrations/20261204040000_feat_exc_04_redelivery_requests/**`, `prisma/migrations/20261206260000_feat_exc_04_redelivery_checklist/**`, `apps/api/test-manifest/1140-exception-redelivery.txt`, `apps/api/test-manifest/1141-exception-redelivery-checklist.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Self-review P0/P1 at exact pushed SHA (Operator standing waiver, 2026-12-05) |
| Branch | `feat/feat-exc-04-b-redelivery-ui` |
| Implementation checkout | B: `.worktrees/20261205-exc04b-delivery` from `origin/main` `230729345`. |
| Pull Request | A1 merged as #819. A2 merged on main. B pending, proposed title `[FEAT-EXC-04] Slice B: confirmed redelivery and manual checklist UI (SCR-EXC-01)`. |

## Business outcome

When a delivery attempt fails, the agent working the case asks for a redelivery once, deliberately, and gets one clear next step: either the carrier command is recorded for sending (when this carrier account is proven to support redelivery) or a manual checklist tells them how to arrange it by phone. A double click, a retry or a colleague acting at the same time never creates a second request. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-EXC-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-EXC-04: confirmed/idempotent carrier command or manual checklist. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-EXC-02: redelivery requires action permission, confirmation/policy and idempotency. |
| [Baseline decisions](../docs/00-control/BASELINE-AND-DECISIONS.md) | DEC-005: no automatic blind retry for redelivery; reconcile remote state first. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Cancel/redeliver: Owner, Ops manager full; Order operator, CS scoped; Warehouse and Finance none. |
| [Capability matrix](../docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md) | Redelivery O for GHN, P elsewhere; P capabilities use the manual workflow. |
| [Carrier adapter](../docs/05-api-integrations/CARRIER-ADAPTER.md) | `requestRedelivery(input, idem)`; normalized refusals before any call. |
| [State machine](../docs/02-business/STATE-MACHINES.md) | DELIVERY_FAILED → IN_TRANSIT by redelivery. |

## Preconditions and dependencies

`exception_cases` (status, version) and `shipments` (current_status, carrier_account_id) exist on main. `CapabilityRegistry.check` (FEAT-CAR-06 A2) decides a command capability inside the caller's transaction. This slice adds one table.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 records, it does not send.** `POST /api/v1/exceptions/{id}/redelivery` records one request in `exception_redelivery_requests`. The carrier call (adapter `requestRedelivery`, outcome reconciliation under DEC-005, request status after dispatch) is Slice A2; the CARRIER_COMMAND path is stored as `PENDING_DISPATCH` and the response says so, so no success is claimed that has not happened.
2. **D2 — Confirmation and idempotency.** The body is exactly `{ "version": <case version seen>, "confirmed": true }`; anything else is 400 (`CONFIRMATION_REQUIRED` on `confirmed`). `Idempotency-Key` (16..128 code points) is required and scoped to the case; only its SHA-256 is stored. The same key and body replay the stored request with 200 and `replayed: true`; the same key with another body is 409 `IDEMPOTENCY_CONFLICT`. A partial unique index allows one open request per case, so a second key gets 409 `REDELIVERY_ALREADY_OPEN` with `request_id`. A concurrent insert that loses the race surfaces as a unique violation; the decision runs once more in a new snapshot and replays or reports the open request.
3. **D3 — Caller, permission and scope.** `shipment:cancel_redeliver` on the route (`SessionGuard`, `PermissionsGuard`); a session without its own shop or a platform operator gets 403 before any shop read. In one RepeatableRead snapshot `lockAndAuthorizeActor` locks the actor, re-checks the session (401 `SESSION_INVALID`, `next_action: LOGIN`) and re-reads permissions. A case the caller cannot read (order read rule) is 404 like a foreign, missing or malformed id; acting needs branch and warehouse grants (tenant-wide search never grants a write; a case naming no place needs every grant), else 403 `SCOPE_FORBIDDEN`. The case query also requires its shipment to belong to the same shop.
4. **D4 — State checks**, in order after the replay check: only a `DELIVERY_FAIL` case qualifies (409 `REDELIVERY_NOT_APPLICABLE`); RESCUED, RETURNING, RETURNED and UNRESOLVED are 409 `CASE_CLOSED`; an open request, or a case already REATTEMPT_REQUESTED or WAITING_REATTEMPT, is 409 `REDELIVERY_ALREADY_OPEN`; the shipment must still be IN_TRANSIT or OUT_FOR_DELIVERY (the stored enum has no DELIVERY_FAILED; recorded contradiction with the state machine) else 409 `REDELIVERY_NOT_APPLICABLE`; finally `version` must equal the case version, else 409 `VERSION_CONFLICT` with `current_version`.
5. **D5 — Path choice.** The shipment's carrier account (same shop, with an environment) is checked for `REDELIVERY` through `CapabilityRegistry.check` in the same snapshot. Allowed: CARRIER_COMMAND, `PENDING_DISPATCH`, and the case becomes REATTEMPT_REQUESTED with version + 1. Any refusal (UNSUPPORTED, PARTNER_CONFIRMATION_REQUIRED, TEMPORARILY_UNAVAILABLE), or an account without an environment (UNSUPPORTED): MANUAL_CHECKLIST, `CHECKLIST_OPEN`, the refusal stored, the case unchanged (nothing was asked of the carrier yet).
6. **D6 — Manual checklist.** Four fixed steps with stable codes (CONTACT_CARRIER, CONFIRM_RECIPIENT, RECORD_CARRIER_REFERENCE, MONITOR_NEXT_ATTEMPT), derived from the path, not stored. Ticking steps and closing the checklist are A2.
7. **D7 — Audit.** One `EXCEPTION_REDELIVERY_REQUEST` row per new request with ids, path, status, refusal, case status and version only: no idempotency key, free text or client correlation id. A replay writes nothing.
8. **D8 — Transport.** A route-scoped reader before the global JSON parser accepts only uncompressed `application/json` up to 4 KiB and rejects malformed JSON, repeated keys and non-integer number literals (400 naming `body`), oversized bodies (413); Content-Length is read as a decimal; it matches Express's `req.path`, so an absolute-form target is read strictly. An undecodable path id (`%FF`) is rewritten to a fixed non-UUID and reaches the canonical 404. A catch-all filter rebuilds canonical errors from known members only and maps anything else to 503 with one structured log line naming the error class. Responses use `res.end` with `private, no-store`, so no ETag exists. The migration's CHECK lists equal the TypeScript unions `RedeliveryPath`, `RedeliveryStatus` and `CapabilityRefusal`.
9. **D9 — Version maximum.** `exception_cases.version` is a PostgreSQL `integer`. The request accepts `version` 1..2147483647 because a stored case may hold the maximum (the manual path does not change the version). A CARRIER_COMMAND on a case already at 2147483647 cannot take version + 1, so it is refused after the path choice and before any write with 409 `CASE_VERSION_EXHAUSTED` (`retryable: false`, `next_action: CONTACT_SUPPORT`), never an overflow that rolls back as a retryable 503. No module on main handles an optimistic-lock version at the integer maximum (searched `apps/api` and `openapi.yaml`); capping the request at 2147483646 was rejected because a case at the maximum would then answer VERSION_CONFLICT forever and block the manual path too. This is the only version increment in the module.

10. **D10 — A2 scope: checklist progress first, dispatch later (2026-12-04).** No carrier adapter on main implements CARRIER-ADAPTER `requestRedelivery`; the FEAT-SHP-06 cancel port shows the pattern and still has no carrier wired. A dispatch slice today could only answer NOT_SENT, while every production request takes the manual checklist. A2 therefore ships checklist progress and close, the path that can finish a redelivery now. Dispatch of PENDING_DISPATCH requests (port, reconciliation before any retry under DEC-005, outcome states) moves to Slice A3.
11. **D11 — Ticking a step.** `POST /api/v1/exceptions/{id}/redelivery/{request_id}/checklist` with exactly `{ "version": <request version seen>, "step": <code>, "carrier_reference"?: <text> }`. `carrier_reference` is required for RECORD_CARRIER_REFERENCE (1..64 code points after trimming, no control characters) and refused (`NOT_ALLOWED`) for any other step. Steps may be ticked in any order. The request must be a MANUAL_CHECKLIST (else 409 `CHECKLIST_NOT_APPLICABLE`). A step already done is answered from state: 200 with `replayed: true` and nothing written when the reference (if any) is the stored one, 409 `STEP_ALREADY_DONE` when it differs. Otherwise a closed checklist is 409 `CHECKLIST_CLOSED` and `version` must equal the request version, else 409 `VERSION_CONFLICT` with `current_version`. A tick adds the step, stores the trimmed reference and takes request version + 1. No Idempotency-Key: the state and the version make a retry safe.
12. **D12 — Closing the checklist.** `POST /api/v1/exceptions/{id}/redelivery/{request_id}/close` with exactly `{ "version": <request version>, "confirmed": true }`. A request already CHECKLIST_DONE replays with 200 and `replayed: true`. Then, in order: not a MANUAL_CHECKLIST is 409 `CHECKLIST_NOT_APPLICABLE`; a different version is 409 `VERSION_CONFLICT`; a missing step is 409 `CHECKLIST_INCOMPLETE` with `missing_steps`; a RESCUED, RETURNING, RETURNED or UNRESOLVED case is 409 `CASE_CLOSED`. Closing sets CHECKLIST_DONE, `closed_at`, `closed_by` and request version + 1, which frees the one-open-request index. The case becomes REATTEMPT_REQUESTED with version + 1 (the carrier was asked by phone, the same state the carrier path reaches), so A1 keeps refusing a second request; a case already REATTEMPT_REQUESTED or WAITING_REATTEMPT is left unchanged, and a case at version 2147483647 is 409 `CASE_VERSION_EXHAUSTED` before any write (D9).
13. **D13 — Caller and scope for A2.** Both routes reuse D3 unchanged (guards, locked actor, read rule 404, write rule 403) through one shared case loader. A missing, malformed or foreign `request_id`, or one of another case, is 404. The request version is a new integer column starting at 1; a request changes at most five times (four ticks and the close), so it cannot reach the integer maximum.
14. **D14 — Audit for A2.** One `EXCEPTION_REDELIVERY_CHECKLIST_STEP` row per new tick (ids, step, request versions) and one `EXCEPTION_REDELIVERY_CHECKLIST_CLOSE` row per close (ids, request and case states and versions). The carrier reference is free text and never enters the audit; the row says only `carrier_reference_recorded: true`. Replays write nothing.
15. **D15 — Transport and response for A2.** The A1 path guard and strict body reader (D8) cover the two routes, and an undecodable `request_id` segment is rewritten to the fixed non-UUID too. Every A2 success is 200 with the same `ExceptionRedelivery` shape, which gains `version`, `carrier_reference`, `closed_at` and `checklist[].done` (A1 answers carry them as well), and `status` gains CHECKLIST_DONE. Migration `20261206260000` adds the columns and replaces the status and shape CHECKs: a carrier command has no ticked step and no reference; CHECKLIST_DONE holds exactly when `closed_at` and `closed_by` are set; ticked steps are a subset of the four codes.

## Author boundary and scope

In scope: the redelivery command, its table, OpenAPI operation and generated types, unit and HTTP + PostgreSQL tests.

A2 scope: ticking checklist steps with the carrier reference, closing a complete checklist, the columns, two OpenAPI operations and generated types, unit and HTTP + PostgreSQL tests.

Out of scope: the carrier adapter call and its reconciliation (A3, D10), the SCR-EXC-01 "Request redelivery" action (Slice B), recipient-initiated reschedule (FEAT-RECIP-02).

## Business rules and edge cases

- The tenant comes only from the session; an unknown body key such as `merchant_id` is 400 `UNKNOWN_FIELD`.
- Validation errors name the field and never echo submitted values.
- `version` is an integer 1..2^31-1 (the column type); `confirmed` must be the JSON literal `true`.

## API, event and data impact

New operation `requestExceptionRedelivery`; schemas `ExceptionRedeliveryInput`, `ExceptionRedelivery`, `ExceptionRedeliveryResponse`, `ExceptionRedeliveryConflictError`; types `ExceptionRedelivery` and `ExceptionRedeliveryInput` exported from `@shipde/contracts`. New table `exception_redelivery_requests` (additive migration `20261204040000`). Writes `exception_cases.status` and `version` on the carrier path and one `audit_logs` row. No event.

## WHERE (key files)

- `apps/api/src/exception-redelivery/redelivery.controller.ts:48` — route, guards, shop session check, 201/200 no-ETag response.
- `apps/api/src/exception-redelivery/redelivery.service.ts:94` — retry on unique violation; `:108` one snapshot: locked actor, case, scope, replay, state checks, capability, insert, case update, audit; `:223` capability read.
- `apps/api/src/exception-redelivery/redelivery-rules.ts:52` — state checks; `:67` path choice; `:81` write scope rule.
- `apps/api/src/exception-redelivery/redelivery-input.ts:29` — strict command; `:58` key hash.
- `apps/api/src/exception-redelivery/redelivery-body.ts:40` — strict body parse; `:70` path guard; `:121` registration.
- `apps/api/src/exception-redelivery/redelivery.filter.ts:69` — catch-all canonical envelope.
- `prisma/migrations/20261204040000_feat_exc_04_redelivery_requests/migration.sql` — table, partial unique index, CHECKs.
- A2: `apps/api/src/exception-redelivery/checklist.service.ts` — tick and close in one snapshot each; `checklist-rules.ts` — D11/D12 decisions; `checklist-input.ts` — strict tick body; `redelivery-case.ts` — D3 loader shared with A1; `redelivery-view.ts` — the shared response shape; `prisma/migrations/20261206260000_feat_exc_04_redelivery_checklist/migration.sql` — columns and CHECKs.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-EXC-04-01 | A1. The carrier account has REDELIVERY verified; the owner confirms redelivery. | 201; CARRIER_COMMAND, PENDING_DISPATCH, no refusal; case REATTEMPT_REQUESTED, version +1; one audit row without key or correlation id; no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-EXC-04-02 | A1. The capability is refused (production without account proof, or no environment). | 201; MANUAL_CHECKLIST, CHECKLIST_OPEN with the refusal and four checklist steps; case unchanged. | unit + integration |
| AC-EXC-04-03 | A1. Same key and body again; same key with another body; a new key while one is open; a concurrent insert. | 200 replay with the same id and no second row or audit; 409 IDEMPOTENCY_CONFLICT; 409 REDELIVERY_ALREADY_OPEN with request_id. | unit + integration |
| AC-EXC-04-04 | A1. Not DELIVERY_FAIL, closed or returning case, reattempt under way, delivered shipment, stale version; a carrier command on a case at version 2147483647. | 409 REDELIVERY_NOT_APPLICABLE, CASE_CLOSED, REDELIVERY_ALREADY_OPEN, VERSION_CONFLICT with current_version, CASE_VERSION_EXHAUSTED (D9); nothing written. | unit + integration |
| AC-EXC-04-06 | A2. An agent ticks CONTACT_CARRIER, then RECORD_CARRIER_REFERENCE with a reference, on an open checklist. | 200; the step is done, request version + 1, the trimmed reference stored and returned; one audit row naming the step without the reference text. | unit + integration |
| AC-EXC-04-07 | A2. A done step again (same or other reference); a stale version; a carrier-command request; an unknown step, a reference on another step, a missing or blank reference. | 200 replay with nothing written; 409 STEP_ALREADY_DONE; 409 VERSION_CONFLICT with current_version; 409 CHECKLIST_NOT_APPLICABLE; 400 naming the field without echo. | unit + integration |
| AC-EXC-04-08 | A2. Close a checklist with all four steps done; close it again. | 200 CHECKLIST_DONE with closed_at; case REATTEMPT_REQUESTED, version + 1; one audit row; a new A1 request is refused REDELIVERY_ALREADY_OPEN; the second close replays with nothing written. | unit + integration |
| AC-EXC-04-09 | A2. Close with a step missing, unconfirmed, on a closed case, on a case at version 2147483647. | 409 CHECKLIST_INCOMPLETE with missing_steps; 400 CONFIRMATION_REQUIRED; 409 CASE_CLOSED; 409 CASE_VERSION_EXHAUSTED; nothing written. | unit + integration |
| AC-EXC-04-10 | A2. Unknown, malformed or foreign request id, a request of another case, an undecodable request id segment, a scoped user outside the case's warehouse, no permission. | 404, 404 after the guards, 403 SCOPE_FORBIDDEN, 403; canonical with meta.correlation_id. | unit + integration |
| AC-EXC-04-05 | A1. Other shop, unreadable or placeless case for a scoped user, malformed ids, no permission, no session, unconfirmed, bad key, repeated keys, `1.0`, malformed or oversized JSON, unknown key, revoked session. | 404, 403, 401, 400 naming the field without echo, 413, 401 SESSION_INVALID with LOGIN; all canonical with meta.correlation_id. | unit + integration |
| AC-EXC-04-11 | B. Strict closed-schema decoder for `CARRIER_COMMAND` and `MANUAL_CHECKLIST` redelivery payloads and positive 32-bit version parser. | Valid command and checklist responses decode; mismatched path/status/closed_at shapes return null. | unit |
| AC-EXC-04-12 | B. Real Chromium screen requires explicit confirmation, sends `Idempotency-Key`, ticks all 4 manual checklist steps with carrier reference, closes checklist, syncs `409 VERSION_CONFLICT` and handles `401`. | 0 axe violations; manual checklist completes to `CHECKLIST_DONE`; version conflict offers one-click sync without leaking server text; 401 ends session cleanly. | interaction, Chromium |

## UI states

Slice B ships `/exceptions/[id]/redelivery` (SCR-EXC-01 redelivery action) inside `SessionScreen`: confirmation form with version guard and `Idempotency-Key`, `CARRIER_COMMAND` `PENDING_DISPATCH` state, interactive 4-step `MANUAL_CHECKLIST` with carrier reference input and confirmed close, `409 VERSION_CONFLICT` one-click version sync, `403`/`404` inline notices, and `401` signed-out recovery.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Confirmed request (merged, #819) | Command record with idempotency, state checks and audit, manual checklist fallback. |
| A2 — Checklist progress and close (merged) | Tick steps with the carrier reference, close a complete checklist and move the case to REATTEMPT_REQUESTED (D10-D15). |
| A3 — Dispatch | Carrier adapter `requestRedelivery` with reconciliation before any retry (DEC-005) and request outcome states for PENDING_DISPATCH requests. |
| B — Workbox action (this branch) | `/exceptions/[id]/redelivery` confirm form, carrier/manual outcome, checklist ticks & close, unit tests and Chromium specs. AC-11…12. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — A2: record D10-D15 and AC-EXC-04-06…10.
- [x] T06 — A2: checklist tick and close, shared case loader, columns, contract; unit rows RED then GREEN.
- [ ] T07 — A2: run the extended HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] Audit row with ids, states and versions only; the idempotency key is stored hashed.
- [x] No money and no external call in A1.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/exception-redelivery/redelivery.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-EXC-04-03 | `apps/api/src/exception-redelivery/redelivery.unit.spec.ts` | RED with the open-request check removed from `refusal`: a second key was accepted (AC-EXC-04-03 failed, 5 of 6 pass). GREEN: pass. |
| AC-EXC-04-05 | `apps/api/src/exception-redelivery/redelivery.unit.spec.ts` | RED with confirmation accepted unless `false`: the unconfirmed command was recorded (actual `ok`, expected 400 CONFIRMATION_REQUIRED). GREEN: pass. |
| AC-EXC-04-04 (D9, round 1 fix) | `apps/api/src/exception-redelivery/redelivery.unit.spec.ts` | RED before the service check: a verified carrier command on a case at version 2147483647 was accepted (actual `ok`, expected 409 CASE_VERSION_EXHAUSTED; in PostgreSQL the increment overflows and answers 503). GREEN: pass, no request or audit row. |
| AC-EXC-04-01…05 | `apps/api/src/exception-redelivery/redelivery.unit.spec.ts` | GREEN: 6 of 6 pass. |
| AC-EXC-04-09 (A2) | `apps/api/src/exception-redelivery/checklist.unit.spec.ts` | RED with the missing-step check removed from `closeDecision`: an incomplete checklist closed (AC-EXC-04-09 failed, 4 of 5 pass). GREEN: pass. |
| AC-EXC-04-06 (A2) | `apps/api/src/exception-redelivery/checklist.unit.spec.ts` | RED with the reference text written into the audit row: AC-EXC-04-06 failed (4 of 5 pass). GREEN: pass. |
| AC-EXC-04-06…10 (A2) | `apps/api/src/exception-redelivery/checklist.unit.spec.ts` | GREEN: 5 of 5 pass with `bun test` from `apps/api`; the A1 unit file still 6 of 6. |
| AC-EXC-04-06…10 (A2) | `apps/api/src/exception-redelivery/redelivery.supertest.spec.ts` | Three A2 subtests added, type-checked, not run locally (no database by rule). A2 manifest `apps/api/test-manifest/1141-exception-redelivery-checklist.txt`. |
| AC-EXC-04-01…05 | `apps/api/src/exception-redelivery/redelivery.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1140-exception-redelivery.txt` for the isolated gate. |
| AC-EXC-04-11 | `apps/web/src/tests/exception-redelivery.test.ts` | B GREEN (2026-12-05): `bun src/tests/exception-redelivery.test.ts` passed all command/checklist decoder and version parser checks. |
| AC-EXC-04-12 | `apps/web/e2e/exception-redelivery.interactions.spec.ts` | B GREEN (2026-12-05): 3/3 serial Chromium tests passed (confirmed request + 4 checklist ticks + reference + close + 0 axe violations, 409 `VERSION_CONFLICT` one-click version sync, 401 signed-out). |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-EXC-04 --file docs/product-spec/work-items/FEAT-EXC-04.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm --filter @shipde/api typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/exception-redelivery/redelivery.unit.spec.ts src/exception-redelivery/redelivery.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Review round 1 (Codex, merge head `7e5465e2`): CHANGES_REQUIRED. P1: the input and OpenAPI accept version 2147483647 and the carrier command incremented the PostgreSQL integer to 2147483648, rolling back as a retryable 503 forever. Fix: D9, 409 `CASE_VERSION_EXHAUSTED` (not retryable) before any write; OpenAPI description and contracts regenerated; unit RED→GREEN.
- Review round 2: pending.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

Nothing is sent to a carrier until A3 (D10): a CARRIER_COMMAND request waits in PENDING_DISPATCH. A2 trusts the operator's ticks: the checklist records that the carrier was asked, it does not prove the carrier will reattempt. No case exists in production until FEAT-EXC-01 creates them. The strict body reader and canonical filter follow the FEAT-EXC-03 pattern; once both are merged they can share one exceptions transport. The HTTP + PostgreSQL suite was not executed locally.

## Redelivery screen visual follow-up (2026-12-10)
- Use the console icon header, white request and result sections, semantic status pills and a checklist progress tile.
- Keep the case and support references under technical details; display the carrier command and case states in Vietnamese without changing their API values.
- Preserve the permission gates, confirmation, version sync, retry and checklist behavior; cover pending dispatch and reference disclosure at 390 px.
