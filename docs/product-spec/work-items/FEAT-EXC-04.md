# FEAT-EXC-04 — Operators request a confirmed redelivery of a failed delivery

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-EXC-04` |
| Feature ID | `FEAT-EXC-04` |
| Status | `IN_PROGRESS` |
| Delivery order | 73, S05, Tracking, recipient and exceptions |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` grants), the order scope rule (`FEAT-SRC-01`), the carrier capability registry (`FEAT-CAR-06`) and the foundation `exception_cases`, `shipments` and `audit_logs` tables. Base: `origin/main` only; FEAT-EXC-01/02/03 are in flight and not needed. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A duplicate or unconfirmed command could ask a carrier to redeliver twice or against the operator's intent; a wrong scope lets a user act on another warehouse's or shop's case. A1 records the command only: no carrier call, no money. |
| Allowed paths | `apps/api/src/exception-redelivery/**`, one import and one module line in `apps/api/src/app.module.ts`, the parser registration in `apps/api/src/body-parsers.ts`, `prisma/schema.prisma` (one model and one back relation), `prisma/migrations/20261204040000_feat_exc_04_redelivery_requests/**`, `apps/api/test-manifest/1140-exception-redelivery.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-exc-04-a1` |
| Implementation checkout | `.worktrees/exc04` from main. |
| Pull Request | Pending. Proposed title `[FEAT-EXC-04] Slice A1: request a confirmed redelivery or open the manual checklist`. |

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

## Author boundary and scope

In scope: the redelivery command, its table, OpenAPI operation and generated types, unit and HTTP + PostgreSQL tests.

Out of scope: the carrier adapter call and its reconciliation (A2), checklist progress and closing (A2), the SCR-EXC-01 "Request redelivery" action (Slice B), recipient-initiated reschedule (FEAT-RECIP-02).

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

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-EXC-04-01 | A1. The carrier account has REDELIVERY verified; the owner confirms redelivery. | 201; CARRIER_COMMAND, PENDING_DISPATCH, no refusal; case REATTEMPT_REQUESTED, version +1; one audit row without key or correlation id; no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-EXC-04-02 | A1. The capability is refused (production without account proof, or no environment). | 201; MANUAL_CHECKLIST, CHECKLIST_OPEN with the refusal and four checklist steps; case unchanged. | unit + integration |
| AC-EXC-04-03 | A1. Same key and body again; same key with another body; a new key while one is open; a concurrent insert. | 200 replay with the same id and no second row or audit; 409 IDEMPOTENCY_CONFLICT; 409 REDELIVERY_ALREADY_OPEN with request_id. | unit + integration |
| AC-EXC-04-04 | A1. Not DELIVERY_FAIL, closed or returning case, reattempt under way, delivered shipment, stale version; a carrier command on a case at version 2147483647. | 409 REDELIVERY_NOT_APPLICABLE, CASE_CLOSED, REDELIVERY_ALREADY_OPEN, VERSION_CONFLICT with current_version, CASE_VERSION_EXHAUSTED (D9); nothing written. | unit + integration |
| AC-EXC-04-05 | A1. Other shop, unreadable or placeless case for a scoped user, malformed ids, no permission, no session, unconfirmed, bad key, repeated keys, `1.0`, malformed or oversized JSON, unknown key, revoked session. | 404, 403, 401, 400 naming the field without echo, 413, 401 SESSION_INVALID with LOGIN; all canonical with meta.correlation_id. | unit + integration |

## UI states

No UI in A1. The SCR-EXC-01 "Request redelivery" action with its confirmation and checklist is Slice B.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Confirmed request (this branch) | Command record with idempotency, state checks and audit, manual checklist fallback. About 720 API lines (of which about 250 are the strict body reader and canonical filter), a 45-line migration, plus OpenAPI and generated contract lines. |
| A2 — Dispatch and checklist progress | Carrier adapter `requestRedelivery` with reconciliation before any retry (DEC-005), request outcome states, checklist step completion and close. |
| B — Workbox action | SCR-EXC-01 confirm dialog, outcome and checklist. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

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
| AC-EXC-04-01…05 | `apps/api/src/exception-redelivery/redelivery.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1140-exception-redelivery.txt` for the isolated gate. |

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

Nothing is sent to a carrier until A2: a CARRIER_COMMAND request waits in PENDING_DISPATCH. No case exists in production until FEAT-EXC-01 creates them. The strict body reader and canonical filter follow the FEAT-EXC-03 pattern; once both are merged they can share one exceptions transport. The HTTP + PostgreSQL suite was not executed locally.
