# FEAT-RECIP-02 — A recipient asks for a new delivery day or leaves delivery instructions, only when the carrier allows it

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-RECIP-02` |
| Feature ID | `FEAT-RECIP-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 69, S05, Tracking, recipient and exceptions |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses `FEAT-RECIP-01` Slice A1 (merged in #788 at `29b62ec0d`): the link table, token shape and hash, path guard. Uses the merged `FEAT-CAR-06` capability registry and check (`CapabilityRegistry.check`, D9). |
| Assigned author | `CODEX` (Slice B). Claude authored the plan and Slice A1. |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. The route is public: the link token is the only grant, so a leaked link lets anyone file a request for that parcel. A request the carrier cannot honour must not be accepted. Instructions are free text that can hold contact data. No carrier call, no money. |
| Allowed paths | `apps/api/src/recipient/**`, one rate-limit method in `apps/api/src/auth/rate-limit.service.ts`, `prisma/schema.prisma` (one model, three back-relations), `prisma/migrations/20261207000100_feat_recip_02_recipient_actions/**`, `apps/api/test-manifest/1160-recipient-action.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Slice B adds `apps/web/src/features/recipient-tracking/{RecipientActionForm,RecipientTrackingPage}.tsx` and `apps/web/e2e/live/recipient-action.live.ts`. |
| Reviewer | Codex exact-head review under the operator's standing authorization. |
| Branch | `feat/feat-recip-02-b` |
| Slice B checkout | `.worktrees/20261205-recip02b-delivery`. |
| Slice A1 implementation checkout | `.worktrees/recip02`, remerged with `origin/main` at `736601d33`. |
| Pull Request | Slice A1 merged in #855. Slice B delivers the recipient form. |

## Business outcome

The person waiting for a parcel opens the tracking link the shop sent and, without an account, asks for another delivery day or leaves a note for the courier. The request is accepted only when that shop's carrier account can actually take it; otherwise the recipient is told plainly that the carrier does not support it. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [Actors](../docs/01-product/ACTORS-PERSONAS.md) (RECIPIENT: only the token/OTP-scoped shipment)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-RECIP-02: reschedule/instructions only if carrier capability allows. |
| [Carrier adapter](../docs/05-api-integrations/CARRIER-ADAPTER.md) | Capability checks precede commands; normalized outcomes UNSUPPORTED, PARTNER_CONFIRMATION_REQUIRED, TEMPORARILY_UNAVAILABLE; `updateShipment`, `requestRedelivery`. |
| [Carrier capability matrix](../docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md) | Rows "Update shipment" and "Redelivery"; public documentation proves feasibility, not permission. |
| [Security NFR](../docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md) | Recipient surfaces expose the minimum via signed link; no token or unmasked recipient PII in logs; rate limit public tracking routes. |
| [FEAT-RECIP-01](FEAT-RECIP-01.md) | D2 token and hash, D6 one 404 for every bad link, D7 transport, D8 per-IP limit. |
| [FEAT-CAR-06](FEAT-CAR-06.md) | D9 `checkCapability`: production needs account-verified evidence; sandbox an official or partner level. |

## Preconditions and dependencies

`recipient_tracking_links` (FEAT-RECIP-01 A1) and `carrier_capability_evidence` (FEAT-CAR-06) exist on the base. This slice adds one table, `recipient_actions`, by an additive migration.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 records; the carrier call is a later slice.** An accepted request is stored with status `RECORDED` and audited. Sending it to the carrier (adapter command, outcome reconciliation, new statuses) is Slice A2; staff visibility is A2 or B. The status CHECK lists only `RECORDED` until a slice writes another value.
2. **D2 — Two actions, closed bodies.** `RESCHEDULE` with `delivery_date` (YYYY-MM-DD, a real calendar date) and `DELIVERY_INSTRUCTIONS` with `instructions` (1-200 code points after NFC, at least one non-space, no control characters). Any other key or type is 400. One endpoint: `POST /api/v1/recipient-tracking/{token}/actions`.
3. **D3 — Capability gate.** The catalog has no recipient-specific capability; the CARRIER-ADAPTER methods that would carry these requests are `requestRedelivery` and `updateShipment`, so RESCHEDULE needs `REDELIVERY` and DELIVERY_INSTRUCTIONS needs `UPDATE`, checked with the merged `CapabilityRegistry.check` for the shipment's own carrier account (catalog default plus account evidence; production requires account-verified evidence). An account without an environment cannot be checked and counts as `UNSUPPORTED`. A refusal records nothing: `UNSUPPORTED` and `PARTNER_CONFIRMATION_REQUIRED` are 422, `TEMPORARILY_UNAVAILABLE` is 503 retryable, each with the outcome as the error code.
4. **D4 — Only while the carrier has the parcel.** The shipment must be `PICKING`, `IN_TRANSIT` or `OUT_FOR_DELIVERY`; otherwise 409 `SHIPMENT_NOT_ACTIONABLE`.
5. **D5 — Bounds.** A new delivery day runs from tomorrow to seven days ahead on the Vietnam calendar (UTC+7), measured on the database clock. A link records at most 10 actions (409 `ACTION_LIMIT_REACHED`). Each request first consumes a per-client-IP slot, 20 per 10 minutes, through the shared atomic consume (429 `RATE_LIMITED` with Retry-After; fail closed when the store is configured but unusable). A malformed or oversized body pays its slot too: the reader only records the problem, and the controller answers it after the limit (review round 1).
6. **D6 — Idempotency and concurrency.** `Idempotency-Key` is required (1-128 visible ASCII characters); only its SHA-256 is stored, unique per link. The same key and body replay the recorded action with 200 even if the shipment or capability has since changed; the same key with another body is 409 `IDEMPOTENCY_CONFLICT`. The transaction is READ COMMITTED and first locks the link row `FOR UPDATE`, so one link's requests are decided one at a time and each sees the rows the previous one committed (replay, count). A unique-key race that still slips through is 409 `IDEMPOTENCY_IN_PROGRESS` (retryable).
7. **D7 — Transport and order of checks.** No session: the token is the grant, as getRecipientTracking. A route-scoped strict reader, registered with the FEAT-RECIP-01 guards before the global JSON parser, accepts only `application/json` (optional `charset=utf-8`), valid UTF-8, no duplicate key, at most 4 KiB. It writes no answer itself: it records the problem, drains the rest and passes the request on with no body, so the controller answers the canonical 400/413 after the rate limit (review round 1). The undecodable-path rewrite now also covers this route (`%FF` gives the canonical 404). Then: rate limit, body and key validation (no database read), token shape, link lock and liveness (one 404 for malformed, unknown, expired and revoked; judged on `clock_timestamp()` read after the lock, not the transaction-start `now()`, so a link that expired while the request waited is the same 404; review round 1), replay, shipment state, date window, per-link count, capability, write. Responses use `res.end` with `Cache-Control: private, no-store` (no ETag), plus `Referrer-Policy: no-referrer` and `X-Robots-Tag: noindex` on success. Errors use the merged catch-all `/orders` filter.
8. **D8 — Data and audit.** The action row carries merchant, shipment and link from the stored link only. The response returns action id, type, status, delivery date and time, never the instructions text or any shop, link or shipment id. One `RECIPIENT_ACTION_RECORDED` audit row (actor `RECIPIENT`, no user) holds action id, link id, type, delivery date and a UUID-only correlation id, never the token, its hash, the key or the instructions. Refusals write no audit row (no actor; a row per refusal would let anyone fill the audit log, as FEAT-RECIP-01 D6). The correlation id of this public route, in the response, its header and the audit row, is always a fresh server UUID; a client `X-Correlation-ID` is never echoed or stored, since it could carry the link token or the `Idempotency-Key` (review round 1).

## Author boundary and scope

In scope: `createRecipientAction`, the `recipient_actions` table, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

Out of scope: the carrier command and its outcome (A2), staff listing or cancelling of recipient requests, notifications, OTP step-up, the recipient web form (Slice B).

## Business rules and edge cases

- The tenant of an action comes only from the stored link; the body cannot name a shop, shipment or link.
- A replay is answered from the stored row even after the shipment is delivered or the capability changes.
- A key is scoped to its link: the same key on another link is a new request there, never a replay or a conflict.
- A delivery date of today (Vietnam calendar) or more than seven days ahead is 400 `OUT_OF_RANGE`.

## API, event and data impact

New operation `createRecipientAction` (`security: []`, inline `Idempotency-Key`, 200/201/400/404/409/413/422/429/500/503), schemas `RecipientActionRequest` (oneOf of the named `RecipientActionRescheduleRequest` and `RecipientActionDeliveryInstructionsRequest`, discriminator `type` with an explicit mapping for both values; review round 2), `RecipientAction`, `RecipientActionResponse`; generated types exported from `@shipde/contracts`. New table `recipient_actions` (merchant, shipment and link FKs with cascade; unique (link_id, key_hash); CHECKs: type IN ('RESCHEDULE','DELIVERY_INSTRUCTIONS'), status IN ('RECORDED'), payload per type, instructions 1-200 characters, both hashes 64 lowercase hex). No event. No change to another operation.

## WHERE (key files)

- `apps/api/src/recipient/recipient-action.controller.ts:21` — public route, per-IP limit first, 201/200 without ETag.
- `apps/api/src/recipient/recipient-action.service.ts:94` — validation before any read, READ COMMITTED transaction.
- `apps/api/src/recipient/recipient-action.service.ts:114` — link lock, replay, state, window, count, capability, write and audit.
- `apps/api/src/recipient/recipient-action.service.ts:187` — capability per action through `CapabilityRegistry.check`.
- `apps/api/src/recipient/recipient-action-input.ts:73` — closed body; `:108` delivery window.
- `apps/api/src/recipient/recipient-action-parser.ts:45` — strict route-scoped JSON reader.
- `apps/api/src/recipient/recipient-guards.ts` — path rewrite target for the action route; registers the reader.
- `prisma/migrations/20261207000100_feat_recip_02_recipient_actions/migration.sql` — table, CHECKs, indexes, FKs.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-RECIP-02-01 | A1. A live link, a parcel with the carrier, and the account's capability allows the action (REDELIVERY for a reschedule, UPDATE for instructions). | 201 with the recorded action; one row bound to the link's shop and shipment; one RECIPIENT_ACTION_RECORDED audit row without token, hash, key or text; no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-RECIP-02-02 | A1. The capability is refused, or the account has no environment. | 422 UNSUPPORTED or PARTNER_CONFIRMATION_REQUIRED, or 503 TEMPORARILY_UNAVAILABLE; no row, no audit. | unit + integration |
| AC-RECIP-02-03 | A1. The same Idempotency-Key again, with the same or another body. | Same body: 200 with the stored action, nothing written. Another body: 409 IDEMPOTENCY_CONFLICT. | unit + integration |
| AC-RECIP-02-04 | A1. Malformed, unknown, expired or revoked token; finished shipment; full link; bad body, key or date; duplicate JSON key; oversized body; another shop's link. | 404 RESOURCE_NOT_FOUND alike; 409 SHIPMENT_NOT_ACTIONABLE; 409 ACTION_LIMIT_REACHED; 400 VALIDATION_ERROR before any lookup; 413; a key on another shop's link writes only that shop's row. All canonical with meta.correlation_id and no-store. | unit + integration |

## UI states

No UI in A1. The recipient form (choose a day or write a note, pending, recorded, not supported by the carrier, link expired, rate limited) is Slice B on the recipient page and consumes `createRecipientAction`.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Record with capability gate (this branch) | Table, public action route, contract, AC-01…04. About 600 production lines including the generated contract. |
| A2 — Carrier command | Send recorded actions through the adapter with confirmed/idempotent outcomes; staff list. |
| B — Screens | Recipient action form on the tracking page. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [x] T04 — All five recipient-action HTTP tests passed against isolated PostgreSQL 16 and Redis.

## Constitution check

- [x] Every row is bound to the stored link's `merchant_id` and shipment; no client-supplied tenant; cross-tenant negative test.
- [x] The public route is guarded by the token alone, by design (FEAT-RECIP-01 D1), and rate limited per IP (D5).
- [x] Capability is checked before any write and before any (future) carrier call.
- [x] Tokens, keys and instructions are never logged or audited; audit rows hold ids, type, date and a UUID correlation id only.
- [x] No money field; no external call.

## Verify & RED

From `apps/api`, run the three Bun commands in `test-manifest/1160-recipient-action.txt`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-RECIP-02-02 | `apps/api/src/recipient/recipient-action.unit.spec.ts` | RED with the refusal branch removed: the refused request was recorded instead of 422/503. GREEN: pass. |
| AC-RECIP-02-03 | `apps/api/src/recipient/recipient-action.unit.spec.ts` | RED with the replay lookup disabled: a replay after delivery became 409 SHIPMENT_NOT_ACTIONABLE instead of the stored action. GREEN: pass. |
| AC-RECIP-02-04 (round 1, D5) | `apps/api/src/recipient/recipient-action-controller.unit.spec.ts` | RED with the round-1 reader: it wrote the 400/413 itself and never passed on, so no IP slot was consumed (2 tests fail); RED with the controller's body-problem check removed: malformed bodies reached the service. GREEN: 20 malformed bodies are 400, the 21st is 429, none reaches the service; an oversized one is 413. |
| AC-RECIP-02-04 (round 1, D7) | `apps/api/src/recipient/recipient-action.unit.spec.ts` | RED with the round-1 service (liveness from transaction-start `now()`): a link expiring between transaction start and the lock answered `ok` instead of `404 RESOURCE_NOT_FOUND`. GREEN: the clock is read after the lock and the request is the same 404. |
| AC-RECIP-02-04 (round 1, D8) | `apps/api/src/recipient/recipient-action-controller.unit.spec.ts` | RED with the client correlation id reused: the Idempotency-Key and the token were echoed and passed to the audit. GREEN: a fresh server UUID in body, header, error filter and audit. |
| AC-RECIP-02-01 (round 2, contract) | `apps/api/src/recipient/recipient-action.unit.spec.ts` | RED with the round-2 contract (inline oneOf alternatives, discriminator without mapping): `no inline oneOf alternative` fails. GREEN: both alternatives are `$ref` to named schemas, the mapping sends RESCHEDULE and DELIVERY_INSTRUCTIONS to them, each declares its `type` value, and the parser accepts the matching body; `pnpm contract:check` no drift. |
| AC-RECIP-02-01, 04 | `apps/api/src/recipient/recipient-action.unit.spec.ts`, `recipient-action-controller.unit.spec.ts` | GREEN: 11 of 11 pass, with the FEAT-RECIP-01 unit specs still 12 of 12. |
| AC-RECIP-02-01…04 | `apps/api/src/recipient/recipient-action.supertest.spec.ts` | All five HTTP tests passed against fresh PostgreSQL 16 and isolated Redis using the checked-in Bun test manifest. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-RECIP-02 --file docs/product-spec/work-items/FEAT-RECIP-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
bun run db:generate
bun --bun prisma validate --schema=prisma/schema.prisma
bun --bun prisma migrate deploy --schema=prisma/schema.prisma
bun run contract:check
bun run format:check
bun run security:secrets
(cd apps/api && bun run typecheck)
(cd apps/api && bun test ./src/recipient/recipient-action.unit.spec.ts)
(cd apps/api && bun test ./src/recipient/recipient-action-controller.unit.spec.ts)
(cd apps/api && bun test ./src/recipient/recipient-action.supertest.spec.ts)
git -c safe.directory=* diff --check origin/main...HEAD
```

The original isolated replay stopped after 67 migrations with SQLSTATE `42P01` when the action foreign key referenced the tracking-link table. The operator authorized moving only the unmerged #855 migration after #788. On the remerged tree, Prisma applied all 125 migrations to an empty database. PostgreSQL confirmed the validated foreign key from `recipient_actions.link_id` to `recipient_tracking_links`. The deployed migration and original SQL have SHA-256 `5d92118193ae2fe641b55c32d613401e2299a86a7364ee3b34ab4a28e4638ff4`.

The #855 manifest passed all 11 unit and five HTTP tests. The #788 regression manifest passed all 12 unit and eight HTTP tests. API and spec typechecks passed. Regenerating the TypeScript contract and running `bun run contract:check` verified 251 paths with no drift.

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.

Review rounds:

| Round | Head | Verdict | Findings and fixes |
|---|---|---|---|
| 1 | `813a32aa` | CHANGES_REQUIRED (Codex) | P1 malformed bodies bypassed the per-IP limit → the reader records the problem and the controller answers it after consuming the slot. P1 liveness used transaction-start `now()` → `clock_timestamp()` read after the link lock. P1 client correlation id echoed and audited → fresh server UUID for response, header and audit. |
| 2 | `99bba381` | CHANGES_REQUIRED (Codex) | P1 the `RecipientActionRequest` discriminator could not resolve either variant (inline oneOf alternatives, no mapping) → named schemas `RecipientActionRescheduleRequest` and `RecipientActionDeliveryInstructionsRequest` referenced by `$ref`, discriminator mapping for both `type` values, contracts regenerated with type aliases. No other discriminator in openapi.yaml has inline alternatives. |
| 3 | pending | pending | — |
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

Nothing reaches the carrier yet (D1): a recorded request is a record for the shop and for Slice A2. Staff cannot yet see recorded requests through the API. The public route is limited per IP and per link count, not per token over time. The holder of a link is not verified as the recipient. Independent exact-head review and CI remain pending.


## Slice B recipient form

Depends on the public tracking page merged in #1037. On its existing public route, recipients can pick a delivery day on the Vietnam calendar or enter a delivery note. The browser calls the public action API without credentials, redirects or referrer. Pending and uncertain submissions keep the same body and Idempotency-Key in memory. An expired link clears the form and tracking details. The result confirms recording for the recipient. Carrier dispatch and outcomes remain Slice A2.

| Acceptance ID | Evidence |
| --- | --- |
| AC-RECIP-02-05 | Select a Vietnam delivery day or write a note. A carrier refusal displays a local explanation. An expired link replaces the form and tracking details. |
| AC-RECIP-02-06 | Rate limiting leaves the command retryable with the same body and key. A recorded response clears the input and states that the carrier has yet to confirm. A finished shipment hides the form. |

The live Chromium interaction suites for recipient action and tracking passed all six tests against the production Next build with synthetic API responses. UI audit passed. The 1440 and 390 viewport screenshots passed overflow and button checks and were visually inspected.
