# FEAT-LBL-01 — Warehouse staff get a printable label for a created shipment

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-LBL-01` |
| Feature ID | `FEAT-LBL-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 61, S04, Shipment, pickup and labels |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` branch/warehouse grants), the order read scope rule (`FEAT-SRC-01`), the `FEAT-TRK-04` in-snapshot actor read and route guards, and the foundation `shipments`, `orders` and `warehouses` tables. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A label carries the recipient's name, address and phone: a leak to another shop or warehouse exposes personal data; a label for a cancelled shipment or a rounded COD amount causes a wrong handover or collection. Read-only: no write except the denial audit row, no carrier call. |
| Allowed paths | `apps/api/src/labels/**`, the label route in the `apps/api/src/tracking/tracking-{path,body}-guard.ts` regexes, the denial message parameter in `apps/api/src/tracking/tracking-actor.ts`, one import in `apps/api/src/app.module.ts`, `apps/api/test-manifest/870-shipment-label.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-lbl-01-a1` |
| Implementation checkout | `.worktrees/lbl01` from main `89fca20e`. |
| Pull Request | Pending. Proposed title `[FEAT-LBL-01] Slice A1: read a shipment's approved normalized label`. |

## Business outcome

Warehouse staff open a created shipment and get the label that goes on the parcel: carrier, tracking code as a barcode, sender warehouse, recipient, COD and weight. A cancelled shipment gives no label, so an old label is not printed again. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-SHIP-04](../docs/02-business/USE-CASES.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-LBL-01: carrier label or approved normalized rendering. |
| [Use cases](../docs/02-business/USE-CASES.md) | UC-SHIP-04: retrieve/generate label; carrier label unavailable uses a documented fallback only. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-LBL-01: cancel/switch invalidates the prior label for operational use. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Print/hand over (`shipment:print_handover`). |
| [Carrier adapter](../docs/05-api-integrations/CARRIER-ADAPTER.md) | `getLabel` is an adapter method; no adapter exists on main yet. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/shipments` labels; the contract's existing `getShipmentLabel` stub (`GET /shipments/{id}/label`). |

## Preconditions and dependencies

`shipments`, `orders` and `warehouses` exist on main. No carrier adapter is on main, so a carrier-sourced label cannot be fetched yet. This slice adds no table and no migration. The scope rule (`apps/api/src/orders/order-scope.ts`) and the FEAT-TRK-04 actor read are reused, not changed in behaviour.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is the read; permission.** The contract already names `getShipmentLabel`; A1 fills it. Permission `shipment:print_handover` (matrix "Print/hand over"; no new permission). Session, user, role, permissions and grants are re-read with ordinary reads in one RepeatableRead snapshot (`readTrackingActor`, now taking the denial message); 401 `SESSION_INVALID` carries `next_action: LOGIN`. Permission is decided before the id is looked at.
2. **D2 — Approved normalized rendering.** The label is rendered by Ship Dễ from stored data and marked `source: SHIPDE_NORMALIZED`. The response is structured data, not bytes; the print screen (Slice B) draws it. Carrier-sourced labels (`CARRIER`) need FEAT-SHP-02 adapters and are a later slice.
3. **D3 — Barcode.** CODE128 of the stored tracking code (already upper-case, no spaces).
4. **D4 — No label for DRAFT or CANCELLED.** 409 `LABEL_NOT_AVAILABLE` with field `status`, code `NOT_CREATED` (no waybill yet) or `CANCELLED` (BR-LBL-01). Decided before any recipient data is read. The status checked is the one `/tracking` reports (the canonical status of the latest event by occurred_at, else the stored row, via the shared `currentState`), read in the same snapshot; the stored status is checked too, so either one being DRAFT or CANCELLED refuses the label (fail closed; CANCELLED wins). The label's `status` field is that tracking status. Switch-carrier invalidation is FEAT-LBL-03.
5. **D5 — Sender.** The shipment's pickup warehouse, resolved from its stored id or code to a row of the shop exactly as the scope rule resolves it. None (null, or no matching row) gives 409 `LABEL_NOT_AVAILABLE`, field `warehouse_id`, code `MISSING_SENDER`; the default warehouse is never substituted.
6. **D6 — Personal data.** The recipient address is printed in full (the parcel cannot be delivered otherwise). The recipient phone is masked (`091****678`, the shared `maskIdentifier`) unless the reader holds `pii:unmask`, as in getOrder; `phone_masked` says which.
7. **D7 — Scope.** The merged order read rule on the shipment's own branch and warehouse. Foreign, missing, out-of-scope and malformed ids give the same 404 `RESOURCE_NOT_FOUND` with one `LABEL_READ_DENIED` audit row naming only the requested id (or `invalid-id`) and the correlation id only when it is a UUID. The order is read pinned to the session tenant.
8. **D8 — Money, errors and caching.** `cod_amount` is integer VND; a stored amount outside 0..MAX_SAFE_INTEGER fails closed with a non-retryable 500 and one structured log line holding no data. Errors use the merged `/orders` catch-all filter. Responses are written with `res.end` and `Cache-Control: private, no-store` (no ETag). The FEAT-TRK-04 path guard (undecodable id to the audited 404) and body guard (GET with a body gets 400) now also cover `/label`.

## Author boundary and scope

In scope: `GET /api/v1/shipments/{id}/label`; OpenAPI and generated contract types; unit and HTTP + PostgreSQL tests.

Out of scope: carrier label retrieval, PDF/ZPL bytes, paper size and printer preference, print and reprint audit (FEAT-LBL-02), switch invalidation (FEAT-LBL-03), the label screen.

## Business rules and edge cases

- The tenant comes only from the session. A shipment of another shop is indistinguishable from a missing one.
- A shipment naming neither branch nor warehouse is visible only to tenant-wide readers, and then has no sender (409).
- Delivered, returned, lost and damaged shipments still return their label (reprint for claims and returns); only DRAFT and CANCELLED do not.

## API, event and data impact

Operation `getShipmentLabel` gains its description, responses (200/400/401/403/404/409/500/503) and the schemas `ShipmentLabel` and `ShipmentLabelResponse`; generated types exported from `@shipde/contracts`. No table, migration or event. The tracking body guard's 400 message becomes route-neutral ("Yêu cầu đọc vận đơn không nhận nội dung").

## WHERE (key files)

- `apps/api/src/labels/label.controller.ts:28` — route, guards, permission and no-ETag response.
- `apps/api/src/labels/label.service.ts:68` — one snapshot, denial audit and 404.
- `apps/api/src/labels/label.service.ts:91` — live actor, scope, tracking-status gate, order and sender reads, clock.
- `apps/api/src/labels/label-view.ts` — status gate, sender check, safe COD and the label view.
- `apps/api/src/tracking/tracking-path-guard.ts`, `tracking-body-guard.ts` — `/label` added to the route patterns.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-LBL-01-01 | A1. The owner and a warehouse user read a created shipment's label. | 200; source SHIPDE_NORMALIZED, CODE128 barcode of the tracking code, sender warehouse, full address, integer COD; phone full with pii:unmask, masked without; no-store, no ETag, meta with correlation_id and generated_at. An unsafe stored COD is a non-retryable 500. | unit + integration, HTTP + PostgreSQL |
| AC-LBL-01-02 | A1. DRAFT and CANCELLED shipments. | 409 LABEL_NOT_AVAILABLE, field status NOT_CREATED or CANCELLED; no recipient data read or returned. | unit + integration |
| AC-LBL-01-03 | A1. Warehouse stored by code; shipment without a warehouse. | Sender resolved by code; none gives 409 LABEL_NOT_AVAILABLE, field warehouse_id MISSING_SENDER. | unit + integration |
| AC-LBL-01-04 | A1. Another warehouse, another shop, unknown, malformed and undecodable ids. | All 404 RESOURCE_NOT_FOUND with one LABEL_READ_DENIED audit row; a non-UUID correlation id is not stored. | unit + integration |
| AC-LBL-01-05 | A1. No session, a role without print_handover, a body on the GET, a revoked session. | 401 UNAUTHENTICATED, 403 FORBIDDEN, 400 VALIDATION_ERROR, 401 SESSION_INVALID with next_action LOGIN; all with meta.correlation_id and no-store. | unit + integration |

## UI states

No UI in A1. SCR-LABEL-01 (loading, unavailable, forbidden and error states, print) is Slice B and consumes this operation.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Normalized label read (this branch) | Read-only normalized label, contract, AC-01…05. About 320 production lines. |
| A2 — Carrier label | Carrier-sourced label through the adapter `getLabel` once FEAT-SHP-02 adapters exist, falling back to the normalized rendering. |
| B — Screen | SCR-LABEL-01 render and print. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route; cross-tenant negative test.
- [x] Denials write one audit row holding only the requested id and a UUID correlation id; nothing sensitive is logged.
- [x] Money leaves as an integer VND checked against the safe range; no external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/labels/label.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-LBL-01-02 | `apps/api/src/labels/label.unit.spec.ts` | RED with the status gate removed: a DRAFT shipment returned a label. GREEN: pass. |
| AC-LBL-01-01 | `apps/api/src/labels/label.unit.spec.ts` | RED with the phone always unmasked: `0912345678` returned without pii:unmask. GREEN: pass. |
| AC-LBL-01-04 | `apps/api/src/labels/label.unit.spec.ts` | RED with the scope check removed: the other warehouse's shipment returned a label. GREEN: pass. |
| AC-LBL-01-05 | `apps/api/src/labels/label.unit.spec.ts` | RED with `/label` left out of the body guard: a GET with a body passed through. GREEN: pass. |
| AC-LBL-01-02 | `apps/api/src/labels/label.unit.spec.ts` | Round 1 fix. RED on `ef161a7b`: a PICKING row whose latest event is CANCELLED returned 200 with the recipient read. GREEN: 409 CANCELLED for event-cancelled and row-cancelled shipments, no recipient read; `status` reports IN_TRANSIT from the latest event. |
| AC-LBL-01-01…05 | `apps/api/src/labels/label.unit.spec.ts` | GREEN: 9 of 9 pass; the tracking unit suite still passes. |
| AC-LBL-01-01…05 | `apps/api/src/labels/label.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/870-shipment-label.txt` for the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-LBL-01 --file docs/product-spec/work-items/FEAT-LBL-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/labels/label.unit.spec.ts src/labels/label.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Round 1 (`ef161a7b`): CHANGES_REQUIRED. P1: the cancel gate read only the stored status, so a shipment cancelled by its latest carrier event still returned a label. Fixed: the gate uses the `/tracking` current status read in the same snapshot, plus the stored status (D4); unit and HTTP cases added.
- Round 2: pending.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

Only the normalized rendering exists until carrier adapters land (D2). Labels are structured data; bytes for thermal printers come with the screen or A2. The HTTP + PostgreSQL suite was not executed locally.
