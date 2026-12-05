# FEAT-SHP-07 — Switch a shipment to another carrier only before pickup

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SHP-07` |
| Feature ID | `FEAT-SHP-07` |
| Status | `IN_PROGRESS` |
| Delivery order | 58, S04, Shipment, pickup and labels |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). A1 uses merged code only: `shipments`/`shipment_events` and the `FEAT-TRK-04` `currentState` rule, the `FEAT-SHP-02` create gate (`activeAccount`, `actorGranted`, `createRefusal`, `CARRIER_CREATE_GATEWAY`), `orderAccess` (`FEAT-SHP-01`), order scopes (`FEAT-RBAC-02`), the `FEAT-CAR-06` capability check and the non-locking `readActorPermissions`. The label void of a switched-away waybill (`voidLabel(CARRIER_SWITCHED)`) is defined by the PASSed, unmerged `FEAT-LBL-03` branch `feat/feat-lbl-03-a1`; A1 does not stack on it, and the void is wired into the A2 switch command once `FEAT-LBL-03` lands on main (D8). |
| Assigned author | `CLAUDE` (Slice A1); `GEMINI` (Slice B, 2026-12-05; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A switch after pickup sends a second carrier for a parcel already moving with the first, and the old label can still be printed; a switch offered to an account the user may not use, or that cannot create, leaves the shop with no waybill. |
| Allowed paths | B: `apps/web/src/app/shipments/[id]/carrier-switch/page.tsx`, `apps/web/src/features/carrier-switch/carrier-switch-api.ts`, `apps/web/src/features/carrier-switch/CarrierSwitchPanel.tsx`, `apps/web/src/features/carrier-switch/ShipmentCarrierSwitchScreen.tsx`, `apps/web/src/tests/carrier-switch.test.ts`, `apps/web/e2e/carrier-switch.interactions.spec.ts`, this Work Item, its register row and its TRACEABILITY row. A1: `apps/api/src/carrier-switch/**`, one import and one module entry in `apps/api/src/app.module.ts`, one guard registration in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1270-carrier-switch.txt`, `docs/product-spec/contracts/openapi.yaml`, generated `packages/contracts/src/openapi.ts`, type aliases in `packages/contracts/src/index.ts`, this Work Item, its register row and its TRACEABILITY row. |
| Reviewer | Self-review P0/P1 at exact pushed SHA (Operator standing waiver, 2026-12-05) |
| Branch | `feat/feat-shp-07-b-switch-ui` |
| Pull Request | A1: merged on main. B: pending, proposed title `[FEAT-SHP-07] Slice B: shipment carrier-switch eligibility and target account UI`. |

## Business outcome

An operator who needs another carrier for a shipment (the first one is slow to pick up, or refuses the route) can see at once whether a switch is still allowed and to which of the shop's accounts. A switch is allowed only before the parcel is handed over: after pickup the parcel is already moving with the first carrier, and no approved exception flow exists in Ship Dễ to override that. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-SHIP-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-ship-01-shipment-detail)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SHP-07: "Only before pickup/handover unless an approved exception flow exists". |
| [Screen SCR-SHIP-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-ship-01-shipment-detail) | "Switch carrier before handover"; actions are status, capability and permission constrained. |
| [State machines](../docs/02-business/STATE-MACHINES.md#shipment) | `READY_TO_PICK` precedes `PICKED`; `CANCELLED`, `DELIVERED`, `RETURNED` are final. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-SHP-01 (update, cancel and switch constrained by canonical and carrier status); BR-LBL-01 (switch invalidates the prior label, via FEAT-LBL-03). |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Create/update shipment" (`shipment:create_update`). |
| [FEAT-SHP-02](FEAT-SHP-02.md) | D5/D6: account usability, grants, warehouse binding and the capability gate before any create. |

## Preconditions and dependencies

`shipments` holds created shipments with their carrier account, carrier code, tracking code and canonical `ShipmentStatusEnum`, where `DRAFT` and `PICKING` are before pickup (as FEAT-SHP-06 D7 reads them). `shipment_events` carries the carrier-reported statuses. No carrier create adapter is confirmed (FEAT-SHP-02 D6), no cancel adapter is on main, and no exception approval model exists.

## Decisions and clarification markers

Decided by Claude under the Operator's standing authorization (2026-12-01); the Operator may override.

1. **D1 — Slice and route.** A1 is the read-only switch plan `GET /api/v1/shipments/{id}/carrier-switch` in its own `carrier-switch` module: the pickup gate, write scope and target accounts the switch command (A2) will enforce. The command (cancel the old waybill at the old carrier, create at the new one, void the old label) needs carrier adapters that do not exist yet and the FEAT-SHP-06 cancel and FEAT-LBL-03 void branches; it is A2. Same permission as editing a shipment (`shipment:create_update`); platform admins and sessions without a shop are 403 before the id is read. Errors use the `/shipments` `OrderErrorFilter` envelope.
2. **D2 — One non-locking snapshot.** Session (via the shared `readActorPermissions`: ACTIVE, absolute and inactivity expiry), user, permissions, grants, shipment, latest event and accounts are ordinary reads in one RepeatableRead transaction (`inScopeSnapshot`); no FOR UPDATE on a read route. Read scope is the order read rule on the shipment's own branch and warehouse; write scope is `orderAccess` from FEAT-SHP-01, as FEAT-SHP-06 D2 uses for cancel. Foreign, missing, out-of-scope and malformed ids are one 404.
3. **D3 — Pickup gate.** `status` is what /tracking reports (`currentState`: latest event by occurred_at, else the stored status). `stage` reads both the stored and the tracked status: CLOSED when either is final (DELIVERED, RETURNED, CANCELLED, LOST, DAMAGED), AFTER_PICKUP when the shop recorded the parcel as handed to the courier: a FEAT-PUP-02 `pickup_handover_items` row of this shipment with outcome HANDED_OVER, read with the shop's `merchant_id` (that handover moves neither the stored status nor the events, so the status alone would keep a handed-over DRAFT parcel open). Otherwise BEFORE_PICKUP only when both are DRAFT or PICKING, else AFTER_PICKUP. A MISSING outcome, or another shop's row, does not close the switch. A stale row never reopens a switch a later scan closed, and the reverse. The A2 command re-checks the same three inputs inside its own transaction and lock before it calls any carrier.
4. **D4 — Target accounts.** Only before pickup and with write scope: the shop's other accounts bound to no warehouse or to the sender warehouse, oldest first, at most 100, kept when granted to the user by the FEAT-SHP-02 rule (`actorGranted`). Each carries the FEAT-SHP-02 create gate outcome: ACCOUNT_NOT_USABLE (not ACTIVE with the ACTION profile and a known environment), CARRIER_UNSUPPORTED or CARRIER_UNAVAILABLE (`createRefusal`), else READY. The production gateway binding is FEAT-SHP-02's `UnconfirmedCarrierGateway`, so today every account is CARRIER_UNSUPPORTED until an adapter is wired. Account ids and carrier codes only; no label, credential or reference.
5. **D5 — Decision.** `switchable` and `blocked_reason` in a fixed precedence: SHIPMENT_CLOSED, AFTER_PICKUP, SCOPE_READ_ONLY, NO_USABLE_ACCOUNT, else switchable. After pickup there is no override: the catalog's "approved exception flow" does not exist (no approval model on main), so it can only be added by a later feature together with its own approval record.
6. **D6 — Same or another carrier.** Any other usable account is a target, including another account of the same carrier: the A2 command voids the old waybill either way.
7. **D7 — Transport.** A guard registered in `applyBodyParsers` rewrites an undecodable id segment (`%FF`) to a fixed unknown id, so the guards still answer 401/403 first and the service gives the canonical 404, and answers a GET with a body with the canonical 400 (as FEAT-TRK-04 D7). Responses are `private, no-store` and carry no ETag.
8. **D8 — Label void deferred to A2.** `voidLabel(CARRIER_SWITCHED)` is defined in FEAT-LBL-03 (PASSed, not on main). The A2 switch command calls it in the same transaction that moves the shipment to its new carrier and tracking code, once FEAT-LBL-03 is on main. A1 changes nothing, so no label can be left valid by it.
9. **D9 — No write, no audit.** The plan changes nothing and writes no audit row; a repeated read returns the same plan.

## Author boundary and scope

In scope (A1): the plan read, the pickup gate, target accounts, the decision, the path and body guard, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests. Out of scope: the switch command and its carrier calls (A2), the label void wiring (A2, after FEAT-LBL-03), an approved after-pickup exception flow, real carrier adapters and the web action (B).

## Business rules and edge cases

- Session tenant only; every read is pinned to the session merchant. An empty account grant list returns no accounts, never all.
- A carrier scan past pickup closes the switch even if the stored row still says PICKING.
- A shipment without a resolvable sender warehouse is never writable, so it is SCOPE_READ_ONLY with no accounts.

## API, event and data impact

New read `GET /api/v1/shipments/{id}/carrier-switch` returning `ShipmentCarrierSwitchEnvelope`: `data.shipment_id`, `shipment_version`, `carrier_account_id`, `carrier_code`, `status`, `stage`, `switchable`, `blocked_reason`, `accounts` (`account_id`, `carrier_code`, `outcome`) and `meta.correlation_id`; 400/401/403/404/500/503 declared. No migration, event or outbox change; existing operations are unchanged.

## WHERE (key files)

- `apps/api/src/carrier-switch/carrier-switch-plan.ts:20` — pickup stage; `:31` account outcome; `:44` decision.
- `apps/api/src/carrier-switch/carrier-switch.service.ts:63` — the snapshot read; `:127` target accounts.
- `apps/api/src/carrier-switch/carrier-switch.controller.ts:29` — guarded route.
- `apps/api/src/carrier-switch/carrier-switch-route-guard.ts:31` — undecodable id rewrite; `:53` GET body refusal.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SHP-07-01 | A1. Shipments stored or scanned as DRAFT, PICKING, IN_TRANSIT, OUT_FOR_DELIVERY, RETURNING and each final status, with stored and tracked status disagreeing; DRAFT shipments whose FEAT-PUP-02 handover recorded HANDED_OVER, MISSING, or HANDED_OVER under another shop. | BEFORE_PICKUP only when both are DRAFT/PICKING and the shop recorded no HANDED_OVER item; CLOSED when either is final; else AFTER_PICKUP, with no accounts. MISSING and another shop's item leave it open. | unit, integration |
| AC-SHP-07-02 | A1. Closed, after pickup, read-only scope, no ready account, a ready account. | SHIPMENT_CLOSED; AFTER_PICKUP (no exception override); SCOPE_READ_ONLY; NO_USABLE_ACCOUNT; switchable. | unit |
| AC-SHP-07-03 | A1. Target accounts unusable, unsupported, unavailable and ready. | ACCOUNT_NOT_USABLE; CARRIER_UNSUPPORTED; CARRIER_UNAVAILABLE; READY. | unit |
| AC-SHP-07-04 | A1. An owner reads the plan of a PICKING shipment with a chosen correlation ID, then repeats it. | 200, no-store, no ETag, correlation echoed, switchable, the current account and the other warehouse's account left out, outcomes per account, the shipment unchanged. | integration, HTTP + PostgreSQL |
| AC-SHP-07-05 | A1. Another shop's owner, an operator scoped to another warehouse, a random, a non-UUID and an undecodable id. | The same 404 RESOURCE_NOT_FOUND with meta.correlation_id and without the probed value. | unit (path guard), integration |
| AC-SHP-07-06 | A1. No session (also with an undecodable id), a role without the permission, an operator granted one account, a GET with a body. | 401; 403; only the granted account; 400 VALIDATION_ERROR no-store. | integration, HTTP + PostgreSQL |
| AC-SHP-07-07 | A2. The switch command before pickup, after pickup, replayed, with an unknown carrier outcome. | Old waybill cancelled at the old carrier and its label voided (`voidLabel(CARRIER_SWITCHED)`, FEAT-LBL-03) in the transaction that records the new carrier and waybill; after pickup 409; idempotent replay; unknown outcomes reconciled, never resent blind. | integration, HTTP + PostgreSQL |
| AC-SHP-07-08 | B. The operator opens a shipment on SCR-SHIP-01. | "Đổi hãng" is offered only when switchable; otherwise the reason is shown in Vietnamese. | e2e, browser |

## UI states

B. On SCR-SHIP-01 the switch action is shown only when `switchable`; otherwise the reason ("Đã bàn giao cho hãng", "Vận đơn đã kết thúc", "Không có quyền sửa kho này", "Chưa có tài khoản hãng dùng được"). Loading, forbidden, not found and failure states show the correlation ID.

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — Switch plan read (merged) | Pickup gate, accounts, decision, guarded HTTP read, OpenAPI. AC-01 through AC-06. |
| A2 — Switch command | Idempotent command, carrier cancel and create, label void via FEAT-LBL-03. AC-07. |
| B — Switch action (this branch) | `/shipments/[id]/carrier-switch` UI showing eligibility, Vietnamese blocked reasons, target account outcomes, strict decoder, unit and Chromium interaction tests. AC-08. |

- [x] T01 — Record D1–D9 and the acceptance matrix.
- [x] T02 — Write the A1 tests and observe RED on the stage, decision, account outcome and path guard.
- [x] T03 — Implement the route, decision and contract; tests GREEN.
- [ ] T04 — A2 (after FEAT-LBL-03 and FEAT-SHP-06 land) and B.

## Constitution check

- [x] Tenant and scope are enforced server-side in the same snapshot as the shipment and accounts; foreign and out-of-scope look missing.
- [x] No credential, reference, tracking code or recipient value leaves the server.
- [x] No money, no carrier call, no state change.
- [x] RED then GREEN captured for the unit rows; integration rows run in the isolated gate.

## Verify & RED

A1 writer receipt, 2026-12-03, from `apps/api`: `npx tsx --tsconfig tsconfig.json --test src/carrier-switch/carrier-switch.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-SHP-07-01 | `carrier-switch.unit.spec.ts` | RED with only the stored status read: 1 failed. RED with the handover ignored: 1 failed. GREEN: pass. |
| AC-SHP-07-02 | `carrier-switch.unit.spec.ts` | RED with AFTER_PICKUP allowed: 1 failed. GREEN: pass. |
| AC-SHP-07-03 | `carrier-switch.unit.spec.ts` | RED with the refusal ignored: 1 failed. GREEN: pass. |
| AC-SHP-07-08 | `apps/web/src/tests/carrier-switch.test.ts`, `apps/web/e2e/carrier-switch.interactions.spec.ts` | B GREEN (2026-12-05): decoder unit tests and 5/5 serial Chromium tests passed (switchable action + 0 axe violations, AFTER_PICKUP blocked reason hides action, 404 with correlation ID, 403 forbidden, 401 signed-out). |
| AC-SHP-07-05 | `carrier-switch.unit.spec.ts` | RED with the path rewrite disabled: 1 failed. GREEN: pass. |
| AC-SHP-07-01, 04–06 | `carrier-switch.supertest.spec.ts` | Written, type-checked, not run locally (no private database by rule). The isolated gate runs it. |

Main fix, 2026-12-04: main run 47302124512 (9853c695) failed AC-SHP-07-04 on order alone. The same three accounts came back with the ACCOUNT_NOT_USABLE and CARRIER_UNSUPPORTED rows swapped. D4 orders by `created_at`, then `id`. The fixture accounts were inserted back to back and could share a millisecond, so the random id decided the order. The fixture now gives each account its own `created_at`, one second apart, in creation order. The service is unchanged.

## Verification commands

```sh
pnpm contract:generate
pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-switch/carrier-switch.unit.spec.ts src/carrier-switch/carrier-switch.supertest.spec.ts
pnpm lint
pnpm format:check
pnpm typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SHP-07 --file docs/product-spec/work-items/FEAT-SHP-07.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach the AC-to-test mapping, the isolated supertest result and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

A1 does not switch anything: the command, its carrier calls and the label void are A2. Until a carrier create adapter is wired, every target account is CARRIER_UNSUPPORTED and no shipment is switchable through the API. Pickup is read from the canonical status and the FEAT-PUP-02 handover record (on main since #924): a HANDED_OVER item of the shipment closes the switch (D3). Account health beyond the account status (CAR-07, CAR-08) is not consulted.
