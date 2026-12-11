# FEAT-LBL-03 — The label of a cancelled or switched waybill becomes void and is never printed again

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-LBL-03` |
| Feature ID | `FEAT-LBL-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 63, S04, Shipment, pickup and labels |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Builds on `FEAT-SHP-06` A1 (merged to main in `946d8afd`): the void is written where it records a carrier-confirmed cancel. Uses merged `shipments`/`shipment_events` and the `FEAT-TRK-04` `currentState` rule. Slice A2 builds on merged `FEAT-LBL-01` A1/B (#830, #928) and `FEAT-LBL-02` A1 (#883): their shared `loadLabel` applies this rule. The switch wiring waits for `FEAT-SHP-07` A2 (not on main; A1 #829 is read-only). |
| Assigned author | `CLAUDE` |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A label still printable after a cancel or a carrier switch puts a dead waybill on a parcel: it is handed to the wrong carrier, or COD is collected on a shipment the shop believes is stopped. |
| Allowed paths | `apps/api/src/labels/label-validity.ts`, `apps/api/src/labels/label-validity.unit.spec.ts`, `apps/api/src/labels/label-validity.supertest.spec.ts`, `apps/api/src/shipment-cancel/cancel-store.ts`, `apps/api/test-manifest/1210-label-invalidation.txt`, `prisma/schema.prisma`, `prisma/migrations/20261204110000_feat_lbl_03_shipment_label_voids/**`, this Work Item, its register row and its TRACEABILITY row. Slice A2: `apps/api/src/labels/label.service.ts`, `apps/api/src/labels/label-view.ts`, `apps/api/src/labels/label-validity.ts`, `apps/api/src/labels/label.unit.spec.ts`, `apps/api/src/labels/label.unit-support.ts` (its shared fixture since the FEAT-LBL-01 A2 merge), `apps/api/src/labels/label-print.unit.spec.ts`, `apps/api/src/labels/label-void-refusal.unit.spec.ts`, `apps/api/test-manifest/1215-label-void-refusal.txt`, `docs/product-spec/contracts/openapi.yaml` (the two label operation descriptions), `apps/web/src/features/labels/label-api.ts`, `apps/web/src/features/labels/ShipmentLabelScreen.tsx`, `apps/web/src/tests/shipment-label.test.ts`. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-lbl-03-a2` |
| Pull Request | Pending. Proposed title `[FEAT-LBL-03] Slice A2: warehouse staff cannot view, print or reprint the label of a switched-away waybill`. |

## Business outcome

When a shipment is cancelled, or moved to another carrier, the label printed for its old waybill must never go on a parcel again. The old waybill is recorded as void together with the cancel, and every label read or print asks one rule whether the label is still valid, so warehouse staff cannot print or reprint it by mistake. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-SHIP-04](../docs/02-business/USE-CASES.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-LBL-03: old label unusable after cancel/switch. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-LBL-01: cancel/switch invalidates the prior label for operational use. |
| [State machines](../docs/02-business/STATE-MACHINES.md#shipment) | `CANCELLED` is final. |
| [FEAT-SHP-06](FEAT-SHP-06.md) | D7: only a carrier-confirmed cancel records `CANCELLED`; label invalidation was left to this feature. |

## Preconditions and dependencies

`shipments` carries one current waybill (`carrier_code`, `tracking_code`) and the canonical status; `shipment_events` carries carrier-reported statuses (a carrier may report `CANCELLED` itself). The cancel command (`FEAT-SHP-06`) is on main; no switch endpoint exists yet.

## Decisions and clarification markers

Decided by Claude under the Operator's standing authorization (2026-12-01); the Operator may override.

1. **D1 — Base and boundary.** A1 stacks on `feat/feat-shp-06-a1` and uses only what it and main provide. No label route exists on main, so A1 adds no endpoint: the label's validity is a read rule (`labelValidity`, `readLabelValidity`) that the label read and print services call, and the void write (`voidLabel`) is called by the cancel and, later, the switch command.
2. **D2 — Void record.** Table `shipment_label_voids`: one row per voided waybill (shipment, carrier, tracking code, reason `SHIPMENT_CANCELLED` or `CARRIER_SWITCHED`, user, time), unique on (shipment, carrier, tracking code). `voidLabel` reads the shipment's current waybill in the caller's transaction and inserts with `ON CONFLICT DO NOTHING`, so a repeat writes nothing and returns false. A foreign or malformed shipment id writes nothing.
3. **D3 — Read rule.** `label_status` is `VOID` when the stored status or the status `/tracking` reports (latest event by occurred_at, via `currentState`) is `CANCELLED` (reason `SHIPMENT_CANCELLED`, even with no void row, so a carrier-reported cancel is covered), or when a void row matches the current waybill (its reason; an unknown stored reason still voids). Otherwise a missing or blank tracking code is `NOT_CREATED`. An issued waybill is `VALID` even if the stored or tracked status is `DRAFT` (see the 2026-12-11 decision below). `readLabelValidity` reads in the caller's snapshot, pinned to the merchant on every query (the event table has no tenant column, so its latest-event query joins `shipment: { merchant_id }`, as `/tracking` does); a foreign, missing or malformed id gives null. The caller authorises the actor and scope first.
4. **D4 — Cancel path.** In `recordOutcome` (FEAT-SHP-06), whenever a carrier-confirmed outcome records `CANCELLED` (FEAT-SHP-06 D7 applies a confirmation from any attempt), `voidLabel(SHIPMENT_CANCELLED)` runs in the same READ COMMITTED transaction, under the shipment row lock, as the status change, so the cancel and the void commit together. `REJECTED`, `MANUAL_REQUIRED` and `OUTCOME_UNKNOWN` void nothing: the shipment is still live at the carrier.
5. **D5 — Switch path.** A switch voids the old waybill with `CARRIER_SWITCHED` before the shipment takes its new carrier and tracking code; the new waybill's label is valid. The switch command is FEAT-SHP-07 (not on main); it calls `voidLabel` in its own transaction (Slice A2 wiring).
6. **D6 — Enforcement in the label routes.** The print and reprint refusal is enforced when this branch and FEAT-LBL-02 (which contains FEAT-LBL-01) are combined: their `assertLabelStatus` gate calls `labelValidity` with the statuses and waybill they already read plus the voids, and answers 409 `LABEL_NOT_AVAILABLE` (field `status`) for `VOID`. Until then those branches already refuse `CANCELLED`; the switched-waybill refusal needs the combination (AC-LBL-03-06).
7. **D7 — Audit and privacy.** The first void writes one `SHIPMENT_LABEL_VOIDED` audit row with the void id, reason and the correlation id only when it is a UUID. No tracking code or recipient data in the audit.
8. **D8 — A2 refusal in the label routes.** The merged `loadLabel` (shared by `GET /shipments/{id}/label` and `POST /labels/print`) keeps its `assertLabelStatus` gate and then reads the shipment's voids (merchant-pinned, `readLabelVoids`, the same query `readLabelValidity` now uses) and applies `labelValidity` to the stored and tracked status and the current waybill, before the order (recipient) or sender is read. `VOID` answers 409 `LABEL_NOT_AVAILABLE` with field `status` and code `CARRIER_SWITCHED` for a switched-away waybill, `CANCELLED` for any other void (a cancel void row, or an unknown stored reason, fail closed). The print route already maps the field to `shipment_ids[i].status` and records nothing when any label is refused. No new route, permission, table or migration.
9. **D9 — A2 screen reason.** SCR-LABEL-01 decodes `status:CARRIER_SWITCHED` to its own reason and says the shipment moved to another carrier and the old label must not go on the parcel; any other unknown code stays the generic reason.

## Author boundary and scope

In scope (A2): D8 and D9 only; no route, table, permission or migration. Out of scope (A2): the switch command wiring (A3), a void indicator before the label is requested.

In scope (A1): the void table and migration, the read rule, the void write and its call from the confirmed cancel, unit and HTTP + PostgreSQL tests. Out of scope: label routes and print refusal wiring (combination with FEAT-LBL-01/02, A2), the switch command (FEAT-SHP-07), carrier-side label cancellation, a web indicator (B).

## Business rules and edge cases

- Tenant comes from the caller's session merchant; every read and write is pinned to it.
- A label is void when either known status is `CANCELLED`, even without a void row (fail closed).
- A switched-away waybill stays void even if the shipment is ever moved back to it.

## API, event and data impact

No route or contract change. Migration `20261204110000_feat_lbl_03_shipment_label_voids` adds one table with an explicit CHECK list (equal to `VOID_REASONS`, asserted by the unit spec), a non-empty tracking code CHECK, a unique index and FKs; existing tables are untouched. No outbox event.

## WHERE (key files)

- `apps/api/src/labels/label-validity.ts:29` — the read rule; `:56` snapshot reader; `:94` idempotent void write and audit.
- `apps/api/src/shipment-cancel/cancel-store.ts:173` — void in the confirmed-cancel transaction.
- `prisma/migrations/20261204110000_feat_lbl_03_shipment_label_voids/migration.sql:17` — one void per waybill; CHECK lists below it.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-LBL-03-01 | A1. Label validity for an issued waybill (including DRAFT and delivered), a missing/blank code, cancellation (stored or tracked), and a switched waybill. | VALID; NOT_CREATED; VOID SHIPMENT_CANCELLED; VOID CARRIER_SWITCHED for the old waybill only. | unit |
| AC-LBL-03-02 | A1. Outcomes recorded for a cancel request; a repeated void. | Only a carrier-confirmed cancel voids the waybill, in the same transaction, with one audit row and no tracking code; a repeat writes nothing. | unit |
| AC-LBL-03-03 | A1. An owner cancels a PICKING shipment and the carrier confirms; a second cancel follows. | One void row for the shipment's waybill with reason SHIPMENT_CANCELLED; validity VOID; the second cancel is 409; one SHIPMENT_LABEL_VOIDED audit row. | integration, HTTP + PostgreSQL |
| AC-LBL-03-04 | A1. A cancel the carrier never confirmed (MANUAL_REQUIRED). | No void row; validity VALID. | integration, HTTP + PostgreSQL |
| AC-LBL-03-05 | A1. A switch voids the old waybill; the shipment takes a new one; another shop asks. | VOID CARRIER_SWITCHED, then VALID on the new waybill; the repeat writes nothing; another shop and a `%FF` id read null and void nothing. | integration, PostgreSQL |
| AC-LBL-03-06 | A2. Read, print and reprint of a label whose waybill has a void row (switched away, or cancelled) while the shipment status is live. | 409 LABEL_NOT_AVAILABLE with field status (`shipment_ids[i].status` on print) and code CARRIER_SWITCHED or CANCELLED; no recipient or sender read; nothing printed or recorded. A void row for another waybill of the shipment still prints. | unit |
| AC-LBL-03-07 | A2. SCR-LABEL-01 receives 409 `status:CARRIER_SWITCHED`. | The switched-carrier empty state; never the label. | unit (web) |
| AC-LBL-03-08 | A3. FEAT-SHP-07 A2 switch command. | The switch voids the old waybill with CARRIER_SWITCHED in its own transaction. | integration, HTTP + PostgreSQL |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 (this branch) | Void record, read rule, cancel-path void. AC-01 to AC-05. |
| A2 (this branch) | Label read/print/reprint refusal of a voided waybill in the merged label routes and the screen reason (D8, D9). AC-06, AC-07. |
| A3 | Switch wiring: FEAT-SHP-07 A2 calls `voidLabel(CARRIER_SWITCHED)` before the shipment takes its new waybill (D5). AC-08. Blocked until FEAT-SHP-07 A2 is on main. |

- [x] T01 Plan, decisions D1–D7, register and traceability rows.
- [x] T02 A1 tests per AC; causal RED on the unit tests.
- [x] T03 A1 implementation and migration.
- [ ] T04 Isolated PostgreSQL run of the supertest (controller gate), cross-family review.
- [x] T05 A2 plan (D8, D9), unit tests per AC, refusal in `loadLabel`, screen reason.

## Constitution check

- [x] Tenant from session on every query; cross-tenant negative test.
- [x] No PII, tracking code or free text in the audit.
- [x] Additive migration; existing rows and consumers unchanged.
- [x] Fail closed: a cancelled status voids the label without a void row.

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/labels/label-validity.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/labels/label-validity.supertest.spec.ts
```

| AC | Test | Observed |
|---|---|---|
| AC-LBL-03-01, 02 | `apps/api/src/labels/label-validity.unit.spec.ts` | RED (Claude, 2026-12-03): with the rule reading only the stored status and the cancel not voiding the waybill, 1 pass / 2 fail. GREEN: 3 pass / 0 fail. |
| Review round 1 (Codex CHANGES_REQUIRED on `b76b930f`) | `apps/api/src/labels/label-validity.unit.spec.ts` | P1: the latest shipment-event query filtered by `shipment_id` only (apps/api AGENTS.md: `merchant_id` on every tenant-owned query). New test records every `where` that `readLabelValidity` and `voidLabel` send. RED (Claude, 2026-12-03): 3 pass / 1 fail (`shipmentEvent is merchant-scoped`). Fix: `where: { shipment_id, shipment: { merchant_id } }`. GREEN: 4 pass / 0 fail. Audit of the other labels queries (shipment reads, void read and insert, audit row): already merchant-scoped. Round 2: pending. |
| AC-LBL-03-06 (A2) | `apps/api/src/labels/label.unit.spec.ts`, `apps/api/src/labels/label-print.unit.spec.ts`, `apps/api/src/labels/label-void-refusal.unit.spec.ts` | RED (Claude, 2026-12-04): with `loadLabel` not reading the voids, read 10 pass / 1 fail and print 10 pass / 1 fail (the two AC-LBL-03-06 tests). GREEN: 11/0, 11/0, 1/0 (`bun test`). |
| AC-LBL-03-07 (A2) | `apps/web/src/tests/shipment-label.test.ts` | GREEN 8 pass / 0 fail (`bun test`). |
| AC-LBL-03-03 to 05 | `apps/api/src/labels/label-validity.supertest.spec.ts` | Written and type-checked, not run by the author (no local database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |

## Verification commands

```sh
pnpm.cmd exec prisma generate
pnpm.cmd format:check
pnpm.cmd lint
pnpm.cmd --filter @shipde/api typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-LBL-03 --file docs/product-spec/work-items/FEAT-LBL-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
git diff --check origin/main...HEAD
```

## Residual limitations

From Slice A2 the label read and print routes refuse a voided waybill (D8). No switch command exists on main yet, so no CARRIER_SWITCHED void row is written by a product path until Slice A3 (D5, FEAT-SHP-07 A2). A carrier-reported cancel is void by the read rule but has no void row (no actor to record). The concurrency guarantee relies on the FEAT-SHP-06 shipment row lock (`lockShipment`, FOR UPDATE in a READ COMMITTED transaction) and the unique index, which makes a repeated void a no-op.

### 2026-12-11 — Print issued waybills before pickup

For FEAT-LBL-03 D3/AC-LBL-03-01, FEAT-LBL-01 D4 and FEAT-LBL-02 D5, distinguish an unissued waybill from a materialised shipment awaiting pickup. FEAT-SHP-02 D11 writes the confirmed carrier tracking code and keeps the stored status `DRAFT` (also the FEAT-PUP-01 D2 pickup-eligible state). An issued, non-void waybill can be read and printed in that state. A missing or blank tracking code is `NOT_CREATED`; stored or latest tracked cancellation and a current-waybill void still refuse before recipient reads or print recording. No shipment status transition changes.
