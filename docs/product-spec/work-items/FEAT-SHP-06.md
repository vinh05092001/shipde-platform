# FEAT-SHP-06 — An operator cancels a shipment before pickup, confirmed against the carrier

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SHP-06` |
| Feature ID | `FEAT-SHP-06` |
| Status | `IN_PROGRESS` |
| Delivery order | 57, S04, Shipment, pickup and labels |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged `shipments`/`shipment_events`, `order-scope.ts` (`FEAT-SRC-01`), `orderAccess` (`FEAT-SHP-01`), the `FEAT-CAR-06` capability check (`CapabilityRegistry.check`), the `FEAT-TRK-04` path guard and `FEAT-RBAC-01`/`FEAT-RBAC-02` permissions and scopes. Does not depend on the unmerged `FEAT-SHP-02` branch. |
| Assigned author | `CLAUDE` |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A cancel recorded locally that the carrier never applied lets a parcel ship and collect COD against a shipment the shop believes is cancelled; a blind resend after a timeout can act on a state nobody checked. |
| Allowed paths | `apps/api/src/shipment-cancel/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/src/tracking/tracking-path-guard.ts`, `apps/api/test-manifest/1120-shipment-cancel.txt`, `prisma/schema.prisma`, `prisma/migrations/20261204021500_feat_shp_06_shipment_cancel_requests/**`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and its TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-shp-06-a1` |
| Pull Request | Pending. Proposed title `[FEAT-SHP-06] Slice A1: cancel a shipment before pickup only after confirmation, carrier capability and carrier state agree`. |

## Business outcome

An operator who must stop a shipment confirms the cancel and picks a reason. The shipment is marked cancelled only when the carrier confirms it; when the carrier cannot be asked (no verified capability or adapter), the request is recorded as needing a manual cancel on the carrier portal and the shipment is left as it is, so the shop never believes a parcel is stopped when it is not. A double click or retry never sends a second cancel, and a timeout is resolved by asking the carrier what happened, never by sending the cancel again. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-SHIP-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-ship-01-shipment-detail)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SHP-06: confirmation, carrier state reconciliation and source sync. |
| [State machines](../docs/02-business/STATE-MACHINES.md#shipment) | `READY_TO_PICK → CANCELLED`; nothing after pickup. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md#shipment-commands) | BR-SHP-01 (cancel constrained by canonical and carrier status), BR-IDEM-01. BR-LBL-01 label invalidation belongs to FEAT-LBL-03. |
| [Carrier adapter](../docs/05-api-integrations/CARRIER-ADAPTER.md) | `cancelShipment`, `getShipment`; capability checks precede commands; SUCCEEDED, REJECTED, OUTCOME_UNKNOWN, UNSUPPORTED, TEMPORARILY_UNAVAILABLE. |
| [Error and idempotency](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | Idempotency-Key required for cancel; never blind-retry a cancel whose remote state is unknown. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Cancel/redeliver" (seeded `shipment:cancel_redeliver`); cancel after pickup normally prohibited. |
| [Capability matrix](../docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md) | CANCEL row (`FEAT-CAR-06` catalog). |

## Preconditions and dependencies

`shipments` holds created shipments with a carrier account, tracking code and the canonical `ShipmentStatusEnum`; in it `DRAFT` and `PICKING` ("Đang lấy", GHN `picking`, GHTK `2`) are before pickup. No carrier cancel adapter exists on main; `FEAT-CAR-06` provides the capability decision (`decideCapability`): production needs account-verified evidence, sandbox an official or partner level.

## Decisions and clarification markers

Decided by Claude under the Operator's standing authorization (2026-12-01); the Operator may override.

1. **D1 — Command shape.** `POST /api/v1/shipments/{id}/cancel` with `Idempotency-Key` and `{ "confirm": true, "reason_code": ... }`. Three steps, so no transaction is held across the carrier call: one READ COMMITTED transaction locks the shipment row, authorises, checks state and capability and records the request; the carrier phase runs (aborted at 30 s); a second transaction locks the row again and records the outcome when it settles (D4). The caller waits at most 20 s. The answer is always 200 with the recorded request (status, failure code, attempt, shipment status, next action); a call still running at 20 s is answered `PENDING`.
2. **D2 — Access.** Guard `shipment:cancel_redeliver`, then `lockAndAuthorizeActor` in the planning transaction (write route), before any shipment read. Read scope is the order read rule on the shipment's own branch and warehouse; the cancel needs the order write rule (`orderAccess` from FEAT-SHP-01: warehouse and branch grants, never `search:tenant_wide`, and a sender warehouse). Foreign, missing, malformed (including `%FF`, rewritten by the extended FEAT-TRK-04 path guard) and out-of-read-scope ids are one 404; readable but not writable is 403 `SCOPE_FORBIDDEN`. PLATFORM_ADMIN is refused.
3. **D3 — Confirmation.** `confirm` must be the literal `true` (else 400 `CONFIRMATION_REQUIRED`); `reason_code` is one of `CUSTOMER_REQUEST`, `WRONG_INFORMATION`, `OUT_OF_STOCK`, `DUPLICATE`, `OTHER`; unknown fields are rejected. No free text is accepted or stored.
4. **D4 — Idempotency and one in flight.** Table `shipment_cancel_requests`, unique `(merchant_id, idempotency_key)`, hash over shipment id and reason. Same key and body return the recorded request; another body is 409 `IDEMPOTENCY_CONFLICT` (after the 404/403 checks for the requested shipment). A partial unique index allows one `PENDING` or `OUTCOME_UNKNOWN` request per shipment; another key meanwhile gets 409 `CANCEL_IN_PROGRESS`. A P2002 race (the same key first used on two shipments at once) is retried once, then 409. Every cancel step of one shipment is serialised on its row (`SELECT ... FOR UPDATE`, merchant-scoped, before an outcome is recorded and, in planning, before the scope, idempotency, open-request and event reads and the insert). Decision (Codex review of `18eb753f`): each step is one READ COMMITTED transaction on one pooled connection (`locked`), and nothing is read on another connection while it is open, so a step never waits on a pool it holds a connection of (with `connection_limit=1` the round-6 root-client read waited on itself). Lock order everywhere: actor row (planning only), shipment row, then (planning only) the shop's warehouse and branch rows `FOR SHARE`. Under READ COMMITTED every statement after the lock sees all data committed before the lock was granted, so a request with another key waits for the first one's lock and then reads its committed state: its open request (409 `CANCEL_IN_PROGRESS`) or the `CANCELLED` shipment (409 `SHIPMENT_ALREADY_CANCELLED`), never sending a second cancel once the first request has left the partial index (Codex review of `7fc4ff8e`, finding 2); no serialization failure or re-run is relied on. A deadlock (40P01) rolls the step back and runs it again, at most three times. Why READ COMMITTED is safe for the scope decision, which `inScopeSnapshot` runs at repeatable read because grants and the stored origin name shop rows by code: the actor row (its grants) and the shipment row (its origin) are locked, and the shop's warehouse and branch rows are share-locked before the scopes and origin are resolved, so no rename or delete can land between those reads; a shop row inserted meanwhile has a new id and an unused code (unique per shop), so it can only turn an allow into a denial. Repeatable read cannot serve here: PostgreSQL takes its snapshot at the first statement, before the lock wait, and a lock-only conflict (an event insert's `FOR KEY SHARE`) raises no 40001.
5. **D5 — Capability and safe fallback.** Before any call: the account must have an environment, a cancel adapter must be wired, and `CapabilityRegistry.check(CANCEL)` must allow it. Otherwise the request is recorded `MANUAL_REQUIRED` with `CARRIER_UNSUPPORTED`, `CARRIER_PARTNER_CONFIRMATION_REQUIRED` or `CARRIER_UNAVAILABLE`, next action `CANCEL_ON_CARRIER_PORTAL`, and the shipment is unchanged. The production binding is `UnconfirmedCancelGateway` (no adapter wired), so today every cancel takes this path; adapters plug in behind `CARRIER_CANCEL_GATEWAY` and their answers are normalised into frozen outcomes (own properties only; anything unrecognised is unknown).
6. **D6 — Reconciliation and one call in flight.** A dispatched request is never dispatched again while its carrier call can still answer (CARRIER-ADAPTER: only a known-safe rejection or a verified state permits a new attempt). The request stays `PENDING` for the whole carrier phase: the caller's 20 s wait ends with a `PENDING` answer (next action `RETRY_SAME_KEY_LATER`; a same-key retry is 409 `CANCEL_IN_PROGRESS`, retryable) and the late carrier answer is recorded when it arrives, not discarded. At 30 s the phase is aborted (the gateway receives an `AbortSignal` and adapters must stop on it) and `OUTCOME_UNKNOWN` is recorded (next action `RETRY_SAME_KEY`). A throw or malformed answer also records `OUTCOME_UNKNOWN`. A same-key retry of an unknown request, or of a `PENDING` one untouched for 60 s (twice the call limit, so its process died), claims it with a conditional update on `(status, attempt)` and reads the carrier's state, and **never sends the cancel again**: cancelled there records `CANCELLED`; anything else, a live (`ACTIVE`) waybill included, stays `OUTCOME_UNKNOWN` (next action `RETRY_SAME_KEY`; the operator retries later, or cancels on the carrier portal and retries to record it). Decision (Codex review of `8480b537`): CARRIER-ADAPTER "Normalized command outcomes" permits a new attempt only after a known-safe REJECTED or a verified not-found; a cancel of this request may have reached the carrier, a waybill still live now does not prove that command failed (the carrier may still be applying it), and the gateway's `getShipment` lookup reports the waybill state, not a verified not-found of the cancel command, so reconciliation has no basis to resend. A known-safe rejection closes the request `REJECTED`, after which a new key may send a new cancel (a new request, before pickup only). A non-confirming outcome is recorded only on the row still `PENDING` at that attempt (Codex review of `7fc4ff8e`, finding 1). A carrier confirmation is a fact about the waybill whatever attempt sent it: it is always applied to the shipment (`CANCELLED`, version, timeline event) and settles the request while it is open (`PENDING` or `OUTCOME_UNKNOWN`, any attempt), so a late confirmation of the first call that arrives after a same-key retry claimed the row for a later attempt is never lost. Decision (Codex review of `675906d2`): the late-confirmation handler is attached to the carrier call before the `OUTCOME_UNKNOWN` write at the limit, and a failure of either write is logged (request id and error name only), never unhandled; a failed write leaves the row `PENDING`, which a same-key retry reconciles after 60 s. The attempt counter saturates at the migration's CHECK bound (1000) instead of ending reconciliation: a same-key retry at the bound still claims the row on `(status, attempt)` and reads the carrier, so a later carrier-confirmed cancel is still recorded (AC-SHP-06-04); a read can never send a second cancel, so no cap on reads is needed. Only the carrier read itself is skipped when the account has no environment or the adapter has no lookup (nothing to read).
7. **D7 — State transition.** Only a carrier `SUCCEEDED` (or a lookup showing it cancelled) records `CANCELLED`: the shipment moves to `CANCELLED`, `version` increments and one `shipment_events` row (`SHIPDE_CANCEL_CONFIRMED`, source `CANCEL_COMMAND`) puts it on the tracking timeline. Explicit rejection records `REJECTED` and leaves the shipment. Shipments not in `DRAFT`/`PICKING` are 409 `SHIPMENT_NOT_CANCELLABLE`; a cancelled one is 409 `SHIPMENT_ALREADY_CANCELLED`. Decision (Codex review of `45f025ac`): cancellability is read the way tracking shows the shipment. Under the shipment row lock the latest `shipment_events` row (tracking's `EVENT_ORDER`, joined to the merchant's shipment) is passed to tracking's own `currentState`; the cancel is allowed only while both the stored `current_status` and that tracked status are `DRAFT`/`PICKING`, and either one `CANCELLED` is `SHIPMENT_ALREADY_CANCELLED`. The poller appends events without moving `current_status`, so a shipment stored `PICKING` whose timeline shows `IN_TRANSIT` is 409 `SHIPMENT_NOT_CANCELLABLE` (AC-SHP-06-05). An event insert takes `FOR KEY SHARE` on the shipment row and so waits for the cancel's lock. Decision (Codex reviews of `2241e6d1` and `18eb753f`): the latest event is read in the planning transaction after the shipment lock is granted. At READ COMMITTED that read takes a new snapshot, so an event the poller committed before the lock was granted is seen although it never touched the shipment row (a repeatable-read snapshot taken at authorization missed it, round 5), and it runs on the transaction's own connection (the round-6 root-client read needed a second one). An insert in flight when the lock is requested holds `FOR KEY SHARE`, so the lock is granted only after it commits. An event committed after that waits for the cancel to commit and is inherent: the carrier is the authority, its refusal of a cancel after pickup is recorded `REJECTED`, and reconciliation reads its state.
8. **D8 — Audit.** `SHIPMENT_CANCEL_REQUESTED`, `_MANUAL_REQUIRED`, `_RECONCILE`, `_CANCELLED`, `_REJECTED`, `_OUTCOME_UNKNOWN` rows hold the request id, reason code, attempt, failure code and the correlation id only when it is a UUID. No tracking code or recipient data.
9. **D9 — Transport.** A route-scoped reader (registered in `applyBodyParsers` before the global JSON parser) reads the cancel body strictly (JSON media type, UTF-8, no duplicate keys, identity encoding, 4 KiB → 413) in the canonical envelope; a request without a body passes to the controller, which answers after the session and permission checks. Errors use the `OrderErrorFilter` envelope; responses are `private, no-store` with no ETag.
10. **D10 — Source sync deferred.** Syncing the cancel back to the source order/OMS is Slice A2 (it needs the order status update and an outbox event); A1 records the confirmed cancel that A2 will publish.

## Author boundary and scope

In scope (A1): `cancelShipment`, the migration, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests. Out of scope: source sync (A2), label invalidation (FEAT-LBL-03), cancel after pickup with an approved exception, real carrier adapters, a background reconciler, and the web screen (B).

## Business rules and edge cases

- Tenant comes from the session only; every query is pinned to the session merchant.
- No local CANCELLED without a carrier confirmation; a dispatched cancel is never sent again (reconciliation only reads the carrier state).
- Invalid fields are reported together in one 400 and nothing is stored.

## API, event and data impact

`cancelShipment` replaces the placeholder 202 contract with a 200 `ShipmentCancelResponse` and declares 400/401/403/404/409/413/500/503. Migration `20261204021500_feat_shp_06_shipment_cancel_requests` adds one table with explicit CHECK lists (equal to the TypeScript unions, asserted by the unit spec), a partial unique index and FKs; existing tables are untouched. No outbox event in A1.

## WHERE (key files)

- `apps/api/src/shipment-cancel/shipment-cancel.controller.ts:40` — route, guards, shop-session 403.
- `apps/api/src/shipment-cancel/shipment-cancel.service.ts:90` — the three steps and the 20 s wait; `:111` carrier phase, abort at the limit and late result (handler attached before the unknown write); `:155` plan (shipment lock, state, open request, capability); `:217` replay and reconciliation claim (attempt saturates at 1000); `:261` capability decision; `:288` carrier state read, never a resend.
- `apps/api/src/shipment-cancel/cancel-store.ts:53` — locked authorisation and scope; `:92` shipment row lock; `:120` outcome recording (a confirmation settles any open attempt) and the CANCELLED transition; `:171` audit.
- `apps/api/src/shipment-cancel/cancel-gateway.ts:52` — unconfirmed default binding; `:85` answer normalisation.
- `apps/api/src/shipment-cancel/cancel-input.ts:68` — closed body with the confirmation.
- `apps/api/src/shipment-cancel/cancel-body-parser.ts:57` — strict route-scoped reader.
- `prisma/migrations/20261204021500_feat_shp_06_shipment_cancel_requests/migration.sql:24` — one request in flight per shipment; CHECK lists below it.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SHP-06-01 | A1. An owner confirms a cancel on a PICKING shipment whose carrier cancel is not confirmed (no adapter); repeats it; reuses the key with another reason. | 200 MANUAL_REQUIRED, CARRIER_UNSUPPORTED, CANCEL_ON_CARRIER_PORTAL; the shipment stays PICKING and no carrier call is made; the repeat returns the same request; the other reason gets 409 IDEMPOTENCY_CONFLICT; one audit row. | integration, HTTP + PostgreSQL |
| AC-SHP-06-02 | A1. The body lacks confirm, the key is missing, the JSON has a duplicate key or is malformed. | 400 VALIDATION_ERROR (CONFIRMATION_REQUIRED for confirm) and no request is stored. | unit + integration |
| AC-SHP-06-03 | A1. The carrier confirms the cancel; a second cancel follows; another carrier rejects. | The shipment becomes CANCELLED with one CANCEL_COMMAND event; the second is 409 SHIPMENT_ALREADY_CANCELLED; the rejection records REJECTED and leaves the shipment. Malformed answers are unknown. | unit + integration |
| AC-SHP-06-04 | A1. The carrier call times out; another key tries; the same key is retried and the carrier shows the waybill cancelled. | OUTCOME_UNKNOWN and the shipment unchanged; the other key gets 409 CANCEL_IN_PROGRESS; a retry while the carrier still shows the waybill live stays OUTCOME_UNKNOWN (RETRY_SAME_KEY) and sends nothing; a retry once the carrier shows it cancelled records CANCELLED and sends no second cancel. A late confirmation of the first call is applied even after a retry claimed the request. | unit + integration |
| AC-SHP-06-05 | A1. Cancel of IN_TRANSIT and DELIVERED shipments. | 409 SHIPMENT_NOT_CANCELLABLE. | integration, HTTP + PostgreSQL |
| AC-SHP-06-06 | A1. No session; another shop; a `%FF` id; a role without shipment:cancel_redeliver; a user scoped to W2 on a W1 shipment. | 401; 404 with correlation id; 404; 403; 404 and nothing stored; the scoped user succeeds on a W2 shipment. | integration, HTTP + PostgreSQL |
| AC-SHP-06-07 | A2. A confirmed cancel is synced back to the source order. | The source order shows cancelled and an outbox event is published once. | integration, HTTP + PostgreSQL |
| AC-SHP-06-08 | B. An operator cancels from SCR-SHIP-01. | A confirmation sheet names the reason; MANUAL_REQUIRED and OUTCOME_UNKNOWN are shown with their next action. | e2e, browser + live API |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 (this branch) | Confirmed cancel with state check, capability fallback, idempotency, reconciliation and audit. AC-01 to AC-06. |
| A2 | Source sync (order status and outbox). AC-07. |
| B | SCR-SHIP-01 cancel action. AC-08. |

- [x] T01 Plan, decisions D1–D10, register and traceability rows.
- [x] T02 A1 tests per AC; causal RED on the unit tests.
- [x] T03 A1 implementation, migration and contracts.
- [ ] T04 Isolated PostgreSQL run of the supertest (controller gate), cross-family review.

## Constitution check

- [x] Tenant from session on every query; empty scope denies; cross-tenant negative test.
- [x] No PII or free text in the request or its audit.
- [x] Additive migration; existing rows and consumers unchanged.
- [x] No local cancel without carrier confirmation.

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/shipment-cancel/shipment-cancel.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/shipment-cancel/shipment-cancel.flight.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/shipment-cancel/shipment-cancel.lock.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/shipment-cancel/shipment-cancel.supertest.spec.ts
```

| AC | Test | Observed |
|---|---|---|
| AC-SHP-06-02, 03, 04 | `apps/api/src/shipment-cancel/shipment-cancel.unit.spec.ts` | RED (Claude, 2026-12-03): with `confirm` accepting any non-false value, inherited properties read from carrier answers and reconciliation resending without a state read, 2 pass / 3 fail. GREEN: 5 pass / 0 fail. |
| AC-SHP-06-04, D4, D6 | `apps/api/src/shipment-cancel/shipment-cancel.flight.unit.spec.ts` | RED (Claude, 2026-12-03, Codex-finding fixes reverted to the reviewed head `7fc4ff8e`): 0 pass / 4 fail — at the 20 s deadline the row was written `OUTCOME_UNKNOWN` while the call was still running, a late confirmation was discarded, a 41 s old `PENDING` row was reclaimed, and a request with another key sent a cancel after the first was confirmed. GREEN: 4 pass / 0 fail. |
| AC-SHP-06-04, D6 (round 2) | `shipment-cancel.flight.unit.spec.ts`, `shipment-cancel.unit.spec.ts` | RED (Claude, 2026-12-03, new tests on the reviewed head `8480b537`): flight 4 pass / 2 fail — reconciling an unknown request on a live carrier state sent a second cancel (1 call, expected 0), and a late confirmation after a retry claimed attempt 2 was dropped (no request or shipment write); unit 4 pass / 1 fail — `reconcile` on `ACTIVE` resent. GREEN: flight 6 pass / 0 fail, unit 5 pass / 0 fail. |
| AC-SHP-06-04, D6 (round 3) | `shipment-cancel.flight.unit.spec.ts` (fakes moved to `shipment-cancel.unit-support.ts`) | RED (Claude, 2026-12-03, new tests on the reviewed head `675906d2`): flight 6 pass / 2 fail — with the `OUTCOME_UNKNOWN` write at the limit failing, the later `SUCCEEDED` wrote nothing (expected request and shipment `CANCELLED`), and a same-key retry of an unknown request at attempt 1000 made no carrier lookup (0 calls, expected 1). GREEN: flight 8 pass / 0 fail, unit 5 pass / 0 fail. |
| AC-SHP-06-05, D7 (round 4) | `shipment-cancel.flight.unit.spec.ts` | RED (Claude, 2026-12-03, new test with the fix reverted to the reviewed head `45f025ac`): flight 8 pass / 1 fail — a shipment stored `PICKING` whose latest event is `IN_TRANSIT` passed the state check (no 409 `SHIPMENT_NOT_CANCELLABLE`). GREEN: flight 9 pass / 0 fail, unit 5 pass / 0 fail. |
| AC-SHP-06-05, D7 (round 5) | `shipment-cancel.flight.unit.spec.ts` (`fakeDb` root client answers as `db.model.method`) | RED (Claude, 2026-12-03, the test changed to model the ordering — snapshot without the event, the event committed, then the lock granted — on the reviewed head `2241e6d1`): flight 8 pass / 1 fail — the snapshot read missed the `IN_TRANSIT` event and the cancel went past the state check (no 409 `SHIPMENT_NOT_CANCELLABLE`). GREEN: flight 9 pass / 0 fail, unit 5 pass / 0 fail. |
| AC-SHP-06-05, D4, D7 (round 6) | `shipment-cancel.lock.unit.spec.ts` (new; the D4/D7 tests moved here from the flight spec; `fakeDb` routes raw queries on `shipments` to `lock`, records each transaction's options and logs a root-client call made while a transaction is open) | RED (Claude, 2026-12-03, the new spec run against the reviewed head `18eb753f` sources): 0 pass / 5 fail — the event committed before the lock was granted was not read in the transaction (the cancel went past the check), a first cancel called `db.shipmentEvent.findFirst` on the root client while its transaction was open, and planning ran at `RepeatableRead`, not `ReadCommitted` (different-key open request, confirmed cancel, deadlock retry). GREEN: lock 5 pass / 0 fail, flight 7 pass / 0 fail, unit 5 pass / 0 fail. |
| AC-SHP-06-01 to 06 | `apps/api/src/shipment-cancel/shipment-cancel.supertest.spec.ts` | Written and type-checked, not run by the author (no local database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |

## Verification commands

```sh
pnpm.cmd exec prisma generate
pnpm.cmd contract:generate
pnpm.cmd contract:check
pnpm.cmd format:check
pnpm.cmd lint
pnpm.cmd --filter @shipde/api typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SHP-06 --file docs/product-spec/work-items/FEAT-SHP-06.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
git diff --check origin/main...HEAD
```

## Residual limitations

No carrier cancel adapter is wired, so in production every cancel is MANUAL_REQUIRED until adapters ship. A stuck PENDING or OUTCOME_UNKNOWN request is reconciled only when the operator retries with the same key (no background reconciler). Because reconciliation never resends, a request whose cancel did not apply at the carrier stays OUTCOME_UNKNOWN (and holds the shipment's one open slot) until the operator cancels on the carrier portal and retries the key; a resend after a verified not-found of the cancel command needs an adapter lookup that can verify it (later, with real adapters). Source sync, label invalidation and the web action are later slices. The concurrency guarantees rely on READ COMMITTED transactions whose first shipment step is the row lock (deadlocks retried by `locked`), the share-locked shop rows during the scope decision and the unique indexes; a cancel briefly delays a concurrent rename or delete of the shop's warehouses and branches. A late carrier answer is recorded by the process that sent the call; if that process dies, the request waits for a same-key retry after 60 s.

## Review rounds

| Round | Head | Verdict | Findings and fixes |
|---|---|---|---|
| Codex cross-family 1 | `7fc4ff8e` | CHANGES_REQUIRED | P1 1: after the 20 s deadline a same-key retry could reconcile and send a second cancel while the first call was in flight, and the first call's late result was discarded. Fixed (D6): the row stays `PENDING` for the whole carrier phase, the late answer is recorded, the phase is aborted at 30 s and the stale bound is 60 s. P1 2: a request with another key whose snapshot missed the first claim could insert after the first was confirmed and send another cancel. Fixed (D4): shipment row lock before the state check and the claim, and before recording an outcome. |
| Codex cross-family 2 | `8480b537` | CHANGES_REQUIRED | P1: after the 30 s abort a same-key retry that saw the waybill `ACTIVE` sent a second cancel, and a late confirmation of the first call was then dropped because the retry had claimed the row. Fixed (D6): reconciliation only reads the carrier state and never resends (`ACTIVE` stays `OUTCOME_UNKNOWN`, per CARRIER-ADAPTER known-safe rejection / verified not-found); a carrier confirmation is always applied to the shipment and settles the request at any open attempt. |
| Codex cross-family 3 | `675906d2` | CHANGES_REQUIRED | P1 1: if the `OUTCOME_UNKNOWN` write at the 30 s limit failed, the handler for the original call was never attached and a later `SUCCEEDED` was discarded. Fixed (D6): the late handler is attached before that write; both writes log on failure. P1 2: at attempt 1000 a same-key retry returned `OUTCOME_UNKNOWN` without a carrier lookup, so a later carrier-confirmed cancel could never be recorded (AC-SHP-06-04). Fixed (D6): the attempt saturates at 1000 and the retry still reads the carrier. |
| Codex cross-family 4 | `45f025ac` | CHANGES_REQUIRED | P1: the state check read only `shipments.current_status`; the poller can append an `IN_TRANSIT` event while the column stays `PICKING`, so a shipment tracking shows as picked up was still cancelled or recorded `MANUAL_REQUIRED`. Fixed (D7): under the shipment lock the latest event's status (tracking's `currentState`) must also be `DRAFT`/`PICKING`, else 409 `SHIPMENT_NOT_CANCELLABLE`. |
| Codex cross-family 5 | `2241e6d1` | CHANGES_REQUIRED | P1: the pickup check read events in the repeatable-read snapshot taken at authorization; an `IN_TRANSIT` event the poller committed before the cancel acquired the lock (without touching the shipment row, so no 40001) was missed and the cancel proceeded. Fixed (D7): after the lock is granted the latest event is read fresh (READ COMMITTED, root client), so every event committed before the lock is held is seen. |
| Codex cross-family 6 | `18eb753f` | CHANGES_REQUIRED | P1: the fresh pickup read awaited a root-client query while the repeatable-read transaction held its connection; with `connection_limit=1` (or a saturated pool) the cancel waited on itself until the transaction expired. Fixed (D4, D7): each cancel step is one READ COMMITTED transaction whose first shipment step is the row lock; the idempotency, open-request and event reads run in it after the lock (no second connection), the different-key race is decided by the lock itself, the shop rows are share-locked for the scope decision, and the root-client `EventReader` path is removed. |
| Codex cross-family 7 | fix head | pending | Fresh cross-family review of the fix head. |
