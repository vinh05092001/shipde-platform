# FEAT-LBL-02 — Warehouse staff print and reprint labels, singly or in bulk, with an audit trail

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-LBL-02` |
| Feature ID | `FEAT-LBL-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 62, S04, Shipment, pickup and labels |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Stacked on `FEAT-LBL-01` A1 (branch `feat/feat-lbl-01-a1`, PASSed, not yet merged): reuses its label builder. Uses merged sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` grants), the order read scope rule (`FEAT-SRC-01`), the `FEAT-WH-01` warehouse printer defaults and the foundation `shipments`, `orders`, `warehouses` and `audit_logs` tables. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice B, 2026-12-04; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A printed label carries the recipient's name, address and phone: a print for another shop or warehouse leaks personal data; a print of a cancelled shipment's label causes a wrong handover; a lost or wrong reprint record breaks the audit trail. No carrier call, no money movement. |
| Allowed paths | `apps/api/src/labels/**`, the exported session check in `apps/api/src/tracking/tracking-actor.ts`, one parser registration in `apps/api/src/body-parsers.ts`, `prisma/schema.prisma` (one model, two back-relations), `prisma/migrations/20261203212000_feat_lbl_02_label_prints/`, `apps/api/test-manifest/1070-shipment-label-print.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Slice B: `apps/web/src/features/labels/**`, `apps/web/src/app/shipments/labels/page.tsx`, `apps/web/src/tests/shipment-label-print.test.ts`, `apps/web/e2e/shipment-label-print.interactions.spec.ts`. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-lbl-02-b` |
| Implementation checkout | Slice A1: `.worktrees/lbl02` on `feat/feat-lbl-02-a1`. Slice B: `.worktrees/lbl02b` on `origin/main` at `f0aedbaa3`. |
| Pull Request | Slice A1: PR 883 (merged). Slice B: pending, proposed title `[FEAT-LBL-02] Slice B: warehouse staff print and reprint labels, singly or in bulk, on SCR-LABEL-01 with each print recorded`. |

## Business outcome

Warehouse staff select one or many created shipments and print their labels on the warehouse's label printer and paper. Every print is numbered per shipment, so a reprint is visible as such, and audited. A cancelled shipment's label is never printed. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-SHIP-04](../docs/02-business/USE-CASES.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-LBL-02: single/bulk, size/printer preference and audit. |
| [Use cases](../docs/02-business/USE-CASES.md) | UC-SHIP-04: retrieve/generate label, select printer/format, print. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-LBL-01: cancel/switch invalidates the prior label for operational use. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Print/hand over (`shipment:print_handover`). |
| [FEAT-WH-01](FEAT-WH-01.md) | Warehouse printer defaults: paper size `A6`/`A5`/`A4`/`K80`, 203 or 300 dpi, printer name. |
| [FEAT-LBL-01](FEAT-LBL-01.md) | The normalized label, its status gate, sender rule and scope rule. |

## Preconditions and dependencies

FEAT-LBL-01 A1 provides the label builder; this slice moves its per-shipment part into the exported `loadLabel` without changing behaviour (its unit suite still passes). Warehouses already store printer defaults. One additive table, `shipment_label_prints`, holds the per-shipment print numbers.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — Operation and permission.** `POST /api/v1/shipments/labels/print` (`printShipmentLabels`), permission `shipment:print_handover` as for the read. It writes, so the actor, role and permissions are locked with `lockAndAuthorizeActor` and re-read, with the full session check (`assertLiveSession`: ACTIVE, not revoked, expiry and inactivity), the grants and every shipment, in one RepeatableRead snapshot (as `inScopeSnapshot` runs it, retried under D4's single budget). A session without a shop is refused before the body is judged: the route-scoped reader never answers itself; it records a malformed, duplicate-key, encoded or oversized body (an oversized one is drained unread and its body headers dropped, so no later parser reads it) and the controller answers the same 400/413 envelope only after SessionGuard, PermissionsGuard and the shop check, so 401/403 always come first.
2. **D2 — Request.** `{ shipment_ids: [1..50 UUIDs], paper_size?: A6|A5|A4|K80 }`, strict: no other key, no repeated id (compared lower-case), no null. A route-scoped reader answers an empty, non-JSON, compressed, malformed or duplicate-key body with 400 and a body over 8 KiB with 413, in the canonical envelope. Submitted values are never echoed.
3. **D3 — Size and printer preference.** The requested paper size wins (`REQUEST`); else the sender warehouse's `printer_paper_size` (`WAREHOUSE`); else A6 (`DEFAULT`) when the stored value is outside the supported list. dpi is the warehouse's 203 or 300 (else 203); `printer_name` is the warehouse's (empty means none). Each item reports what was applied.
4. **D4 — Print numbers and concurrency.** Each printed label gets the next `print_number` of its shipment (1 = first print; `reprint` is true after that), stored in `shipment_label_prints` with a unique (shipment_id, print_number). Under RepeatableRead two concurrent prints of one shipment can read the same maximum; the second insert then fails on the unique index (or with a serialization failure), the whole snapshot is retried and sees the first print. Unique conflicts and serialization/deadlock aborts share one budget of 3 snapshot attempts in total; after that 409 `PRINT_IN_PROGRESS`, retryable. Rows are inserted in shipment id order so overlapping bulk prints lock alike. No idempotency key: each successful call is a physical print and is recorded as one.
5. **D5 — All or nothing, request order.** Labels are built exactly as `getShipmentLabel` builds them, in request order; the first shipment that cannot be printed decides the request and nothing is recorded. A foreign, missing or out-of-scope id gives 404 `RESOURCE_NOT_FOUND`, field `shipment_ids[i]`, and one `LABEL_PRINT_DENIED` audit row naming only that id. DRAFT, CANCELLED or no sender gives 409 `LABEL_NOT_AVAILABLE`, field `shipment_ids[i].status` or `shipment_ids[i].warehouse_id`.
6. **D6 — Audit.** One `LABEL_PRINTED` or `LABEL_REPRINTED` row per label, in the same transaction, holding print number, paper size, its source, dpi, batch size and the correlation id only when it is a UUID. No recipient data and no printer name (merchant free text). Responses are `Cache-Control: private, no-store` with no ETag; errors use the merged `/orders` catch-all filter.

7. **D7 — Slice B, the print screen (2026-12-04, Claude).** Recorded under the Operator's standing authorization; the reviewer may challenge any point.
    1. *Where.* The single-shipment label screen `/shipments/{id}/label` (FEAT-LBL-01 D9) keeps its preview; its "In nhãn" now records the print through `printShipmentLabels` before the browser print dialog opens. Bulk print is SCR-LABEL-01 at `/shipments/labels` (the Information Architecture route) with the selected shipments in the query, `?ids=<uuid>,<uuid>,...`. No shipment list screen exists on main yet, so selecting rows in a list is deferred; any screen can link to the bulk route.
    2. *List check before any request.* The id list is trimmed, split on commas, de-duplicated case-insensitively in first-seen order (a shipment named twice is printed once, as D2 requires) and must hold 1 to 50 UUIDs. An empty, malformed or over-50 list shows the invalid-selection state and sends nothing.
    3. *Paper.* A select offers "Mặc định của kho" (no `paper_size`, D3 decides) or A6, A5, A4, K80 (sent as `paper_size`). The recorded answer decides the printed page per label: A6 105×148 mm, A5 148×210 mm, A4 210×297 mm, K80 80×150 mm (one label per cut on an 80 mm roll), through named CSS pages so a batch with mixed warehouse defaults prints each label on its own size. dpi and printer name are shown as the printer to choose in the dialog; the browser cannot select a device.
    4. *Record, then print.* The dialog opens only after a 200 whose body decodes: every item is closed per the contract, in request order, its `shipment_id` equal to the id sent at that position, its label decoded with the FEAT-LBL-01 decoder. The screen then shows each label's print number, a "In lại" badge when `reprint` is true, paper size and its source, dpi and printer. "Mở lại hộp thoại in" reopens the dialog for the same recorded batch without a new request; "In nhãn" again records new print numbers (reprints). An answer that does not decode prints nothing and is the unavailable state, since the print may already be recorded.
    5. *Refusals, decided on the error envelope's code, never on server text.* 401 signs out only the session that asked (FEAT-LBL-01 D9.2 binding, reused); 403 is the forbidden state; 404 names the shipment at `shipment_ids[i]`; 409 is read by `error.code`: `LABEL_NOT_AVAILABLE` names the shipment at `shipment_ids[i]` with the FEAT-LBL-01 reason text (an unknown field code, such as a reason a later slice adds, gives the generic no-label text), `PRINT_IN_PROGRESS` offers a retry, and any other 409 code is shown as that code with no retry; 400 and 413 are the invalid-selection state; 5xx, network and off-contract answers are unavailable with a retry that warns a retry may record a reprint. Nothing is printed on any refusal, and every state shows the lookup code.

8. **Bulk-create handoff (2026-12-08).** In the authenticated FEAT-SHP-03 result, operators with `shipment:print_handover` can select up to 50 confirmed `CREATED` rows with a persisted `shipment_id`. The existing AppShell session permissions control the selection and link without an extra request. Operators without that grant still see all row outcomes. Use those IDs in the original row order to open SCR-LABEL-01. The operator confirms printing there, where D1 and D5 enforce shop, permission and shipment scope. Scope adds `apps/web/src/features/shipment-bulk-create/{BulkCreatePanel,BulkRows}.tsx` and `apps/web/e2e/{shipment-bulk-create.interactions.spec,shipment-bulk-create-fixtures}.ts`. General shipment-list selection remains deferred under D7.

## Author boundary and scope

In scope: the print operation, the print-number table and migration, OpenAPI and generated types, unit and HTTP + PostgreSQL tests.

Out of scope: PDF/ZPL bytes and sending to a device (the screen prints the structured label), a per-user printer preference (the warehouse default is the shop's preference), print history listing, switch invalidation (FEAT-LBL-03). Slice B adds the screen (D7); selecting shipments from a shipment list waits for a shipment list screen.

## Business rules and edge cases

- The tenant comes only from the session; a foreign shipment is indistinguishable from a missing one.
- Delivered, returned, lost and damaged shipments still print (claims, returns); only DRAFT and CANCELLED do not.
- A shipment listed twice is a 400, not two prints.

## API, event and data impact

New operation `printShipmentLabels` (200/400/401/403/404/409/413/500/503) and schemas `ShipmentLabelPrintRequest`, `ShipmentLabelPrintItem`, `ShipmentLabelPrintResponse`, exported from `@shipde/contracts`. New table `shipment_label_prints` (tenant column, FKs with cascade, CHECKs on number, paper size, dpi and source). No event.

## WHERE (key files)

- `apps/api/src/labels/label-print.controller.ts:27` — route, guards, shop-session check, no-ETag response.
- `apps/api/src/labels/label-print.service.ts:99`, `:116` — snapshot, numbering retry, inserts and audits, denial audit.
- `apps/api/src/labels/label-print-input.ts:37`, `:77` — strict body and the size/printer resolution.
- `apps/api/src/labels/label-print-body-parser.ts:57` — route-scoped JSON reader that records, never answers (D1).
- `apps/api/src/labels/label-print-body-parser.ts:24` — the recorded 400/413 envelope, answered by the controller at `label-print.controller.ts:36` after the shop check (D1).
- `apps/api/src/labels/label.service.ts:126` — shared `loadLabel` and `dbNow`.
- `apps/web/src/features/labels/label-print-api.ts:54`, `:97`, `:114`, `:147` — Slice B: id list check (D7.2), closed in-order response decoding (D7.4), refusal by envelope code (D7.5), the POST.
- `apps/web/src/features/labels/useLabelPrint.ts:17`, `:34` — one print at a time under the reused session binding.
- `apps/web/src/features/labels/ShipmentLabelScreen.tsx:92` — "In nhãn" records, then opens the dialog; reload shows the fresh label.
- `apps/web/src/features/labels/BulkLabelPrintScreen.tsx:19`, `:91` — `/shipments/labels?ids=`, the portalled print batch on named pages (D7.3).
- `apps/web/src/features/labels/LabelPrintParts.tsx:19`, `:113` — paper pages and the refusal panels; `LabelPanel.tsx:53` — the session frame moved out of the label screen unchanged.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-LBL-02-01 | A1. Print one shipment, then print it again. | 200; first print_number 1 reprint false with the warehouse's A5/300/printer; second print_number 2 reprint true; LABEL_PRINTED then LABEL_REPRINTED audit rows with no recipient data; no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-LBL-02-02 | A1. Bulk print with a requested paper size; a stored default outside the list. | Items in request order with paper_size REQUEST; rows written in id order; batch size audited; invalid stored default gives A6 DEFAULT. | unit + integration |
| AC-LBL-02-03 | A1. A bulk print naming an out-of-scope, foreign or cancelled shipment. | 404 with shipment_ids[i] and one LABEL_PRINT_DENIED row, or 409 LABEL_NOT_AVAILABLE with shipment_ids[i].status; nothing recorded. | unit + integration |
| AC-LBL-02-04 | A1. Invalid bodies. | 400 VALIDATION_ERROR for empty/over-50/duplicate/malformed ids, unknown keys, bad paper size, malformed or duplicate-key JSON; 413 over 8 KiB. | unit + integration |
| AC-LBL-02-05 | A1. No session, no permission, revoked session, concurrent numbering. | 401 UNAUTHENTICATED, 403 FORBIDDEN before any shipment read, 401 SESSION_INVALID with LOGIN; a taken number is retried, then 409 PRINT_IN_PROGRESS retryable. | unit + integration |
| AC-LBL-02-06 | B. On the label screen, press "In nhãn" twice with a paper size chosen. | Each press sends one `printShipmentLabels` request for that shipment with the chosen size (none for the warehouse default); the dialog opens only after the recorded 200; print number 1 then 2 with the reprint badge, paper and printer shown; the page size follows the recorded paper. | web unit + stubbed interaction |
| AC-LBL-02-07 | B. Bulk print from `/shipments/labels?ids=`. | Ids de-duplicated in order and sent in one request; every recorded label shown in request order with its number and sheet; an empty, malformed or over-50 list sends nothing; an answer whose items do not match the ids sent prints nothing. | web unit + stubbed interaction |
| AC-LBL-02-08 | B. Refusals. | 404 and 409 `LABEL_NOT_AVAILABLE` name the shipment at its position (reason text, generic for an unknown reason); 409 `PRINT_IN_PROGRESS` retry; another 409 shows its code; 400/413 invalid; 401 sign in again; 403 forbidden; 5xx/network unavailable with retry; nothing printed; lookup code shown. | web unit + stubbed interaction |

## UI states

No UI in A1. Slice B (D7): on `/shipments/{id}/label`, "In nhãn" records the print and shows recording (button disabled), recorded (print number, reprint badge, paper, printer) and the refusal states; on `/shipments/labels?ids=` loading (session hydration), invalid selection, ready (count and paper choice), recording, recorded (summary and every label sheet, dialog opened), not found and no label (naming the shipment), print in progress (retry), other conflict (its code), forbidden, session expired (sign in again, lookup code kept), session changed and unavailable (retry, reprint warning).

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Print and reprint (this branch) | The operation, print numbers, audit, AC-01…05. |
| B — Screen (this branch) | Single print from the label screen and bulk print on `/shipments/labels?ids=` (D7, AC-06…08). 751 production lines added and 105 removed (about 95 of them moved unchanged from the label screen into `LabelPanel.tsx`). Selecting shipments in a shipment list follows when that list screen exists. |

- [x] T01 — Record D1–D6 and the A1 matrix.
- [x] T02 — Write the A1 tests; causal RED on unit rows.
- [x] T03 — Implement the operation, table and contract; unit rows GREEN.
- [ ] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Slice B: the print screen (D7) with decoder, list and settle unit tests and stubbed interaction tests.

## Constitution check

- [x] Every query and insert carries the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on the route, re-checked under lock in the snapshot; cross-tenant negative test.
- [x] Audit rows hold no recipient data, no free text and only a UUID correlation id.
- [x] COD leaves as an integer VND checked against the safe range (shared label builder); no external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/labels/label-print.unit.spec.ts src/labels/label.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-LBL-02-01 | `apps/api/src/labels/label-print.unit.spec.ts` | RED with the number fixed at 1: the second print was not a reprint. GREEN: pass. |
| AC-LBL-02-05 | `apps/api/src/labels/label-print.unit.spec.ts` | RED with the unique-violation retry removed: the concurrent case failed with P2002. GREEN: pass. |
| AC-LBL-02-05 | `apps/api/src/labels/label-print.unit.spec.ts` | RED with the in-snapshot permission check removed: shipments were read and printed. GREEN: pass. |
| AC-LBL-02-04/05 | `apps/api/src/labels/label-print.unit.spec.ts` | Round 1 fix (body judged before 401/403). RED with the reader still answering itself: it answered `[400, not passed, nothing recorded]` instead of `[0, passed, 400]`, and the controller row wrote nothing after the shop check. GREEN: pass. |
| AC-LBL-02-05 | `apps/api/src/labels/label-print.unit.spec.ts` | Round 2 fix (serialization aborts after the snapshot retries). RED with only P2002 mapped: a transaction stub throwing P2034 (and PostgreSQL 40001) on every attempt let the raw error out (not a canonical exception, so 500). GREEN: 409 `PRINT_IN_PROGRESS`, retryable, after exactly 3 attempts, nothing printed or audited. |
| AC-LBL-02-05 | `apps/api/src/labels/label-print.unit.spec.ts` | Round 3 fix (one shared retry budget). RED on `65ec4360`: a transaction stub failing 40001, 40001, then P2002 let a fourth snapshot run and commit the print (no refusal). GREEN: every mix of 40001/P2002 over three attempts gives 409 `PRINT_IN_PROGRESS`, retryable, after exactly 3 snapshots, nothing printed or audited; 40001 then P2002 then success prints on the third. |
| AC-LBL-02-01…05 | `apps/api/src/labels/label-print.unit.spec.ts` | GREEN: 10 of 10. |
| AC-LBL-02-01…05 | `apps/api/src/labels/label-print.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/1070-shipment-label-print.txt` for the isolated gate. |
| AC-LBL-02-06/07 | `apps/web/src/tests/shipment-label-print.test.ts` | Slice B. RED with the reprint check reduced to `typeof reprint === 'boolean'`: the row "reprint on number 1" decoded. GREEN: 7 of 7 (`bun test ./src/tests/shipment-label-print.test.ts` from `apps/web`); the full web unit run (`bun scripts/run-unit-tests.mjs`) passes 71 files. |
| AC-LBL-02-06…08 | `apps/web/e2e/shipment-label-print.interactions.spec.ts`, `apps/web/e2e/shipment-label.interactions.spec.ts` | Written and type-checked, not run locally (no Playwright by rule): single print and reprint, bulk print with print-only batch, invalid selection, five refusals, retry after PRINT_IN_PROGRESS. The FEAT-LBL-01 print row now routes the print call before the dialog. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-LBL-02 --file docs/product-spec/work-items/FEAT-LBL-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm --filter @shipde/api typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/labels/label-print.unit.spec.ts src/labels/label-print.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Review round 1: CHANGES_REQUIRED. P1: the pre-routing body reader answered 400/413 before the session (401), permission and shop (403) checks, against D1 and AC-LBL-02-05. Fix: the reader records the refusal on the request and passes on; the controller answers the same envelope after the shop check; supertest rows added for no session / no permission with malformed, duplicate-key and oversized bodies (401/403).
- Review round 2: CHANGES_REQUIRED. P1: only Prisma P2002 mapped to 409 `PRINT_IN_PROGRESS`; when every RepeatableRead attempt aborted with 40001/P2034, `inScopeSnapshot` rethrew the last error and the print reached 500, against D4. Fix: the print loop maps a deadlock/serialization abort that outlived `inScopeSnapshot`'s 3 attempts to the same retryable 409 (no extra retry multiplication); canonical errors still pass through unchanged. Unit row added (P2034 and 40001 on every attempt).
- Review round 3: CHANGES_REQUIRED. P1: `numbered()` wrapped `inScopeSnapshot`, which keeps its own 3-attempt serialization budget, and restarted it after each P2002; 40001, 40001, P2002 then ran a fourth snapshot that could commit after D4's budget was spent. Fix: the print runs its own RepeatableRead transaction loop (same isolation as `inScopeSnapshot`; the shared helper is unchanged) with one budget of 3 snapshot attempts for P2002 and 40001/40P01/P2034 alike, then 409 `PRINT_IN_PROGRESS`, retryable; canonical errors pass through. Unit row added (four mixed abort orders, plus success on the third attempt).
- Review round 4: CHANGES_REQUIRED against `29a32df` (the Slice A1 head, before rounds 1-3). P1: body 400/413 answered before 401/403 (`label-print-body-parser.ts`); P1: serialization exhaustion reached 500 (`label-print.service.ts`). Both were already fixed on this branch: the reviewer confirmed at `9bf292a` that the parser records the error and the controller answers after the session, permission and shop checks (round 1 fix), and that one RepeatableRead loop shares three attempts across 40001/P2002 and ends in retryable 409 `PRINT_IN_PROGRESS` (round 2 and 3 fixes, unit rows above). No code change this round. origin/main merged: FEAT-LBL-01 (PR 830) and FEAT-LBL-03 (PR 837) taken from main; `LabelsModule` imports the shared `PrismaModule`; the only LBL-01 file changes left are the shared `loadLabel`/`dbNow` extraction in `label.service.ts` (printer defaults in the sender select) and the generic `assertSender`, both needed by the print.
- Review round 5: pending.
- Round 1: pending.
- Slice B review round 1: pending (independent Claude subagent review of the exact head).
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

Labels are printed from structured data by the screen; device bytes are later work. The print-number retry is proven with a simulated unique violation in unit tests; the HTTP + PostgreSQL suite and real concurrency were not executed locally.

Slice B: the browser cannot pick the device, so the warehouse printer name and dpi are shown for the user to choose in the dialog, and a dialog cancelled after the print was recorded still counts as a print ("Mở lại hộp thoại in" reprints the same record without a new number). A network failure after the request was sent may leave a recorded print the screen never saw; the next print is then numbered as a reprint. Selecting shipments from a shipment list waits for that list screen; until then any screen links to `/shipments/labels?ids=`. The Playwright interaction specs were not run locally.

## UI follow-up — Guide users from label printing to shipment lookup (2026-12-08)

- Scope. Bulk label screen empty entry and the existing label interaction suite.
- Acceptance. Explain the empty selection and provide an accessible path to shipment lookup. Keep invalid-ID and valid-print behavior separate.
- Evidence. Fifteen focused unit tests, twelve Chromium interactions and two shell checks passed. At both widths Tab reached the link, Enter opened shipment lookup, and the label content passed Axe.
- Verification limits. Shipment selection to bulk printing remains a separate slice. Browser tests used synthetic responses.
