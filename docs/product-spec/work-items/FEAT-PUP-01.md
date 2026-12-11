# FEAT-PUP-01 — A warehouse requests one pickup for a batch of shipments in a chosen shift

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-PUP-01` |
| Feature ID | `FEAT-PUP-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 59, S04, Shipment, pickup and labels |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged `shipments` rows, `FEAT-SRC-01` order scope (`order-scope.ts`), `FEAT-RBAC-01`/`FEAT-RBAC-02` permissions and scopes, `FEAT-WH-01` warehouses, `FEAT-CAR-02` carrier accounts and the `FEAT-TRK-04` non-locking actor read. Does not depend on the unmerged `FEAT-SHP-02` create command or any carrier adapter. |
| Assigned author | `CLAUDE` |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A pickup request commits a warehouse to hand parcels to a carrier in a time window; a duplicate or misgrouped request sends a courier to the wrong place or twice. |
| Allowed paths | `apps/api/src/pickup-requests/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/860-pickup-requests.txt`, `apps/api/test-manifest/861-pickup-requests-a2.txt`, `prisma/schema.prisma`, `prisma/migrations/20261203153000_feat_pup_01_pickup_requests/**`, `prisma/migrations/20261206160000_feat_pup_01_a2_pickup_lifecycle/**`, `apps/web/src/features/pickup-handover/handover-api.ts`, `apps/web/src/features/pickup-handover/labels.ts`, `apps/web/src/tests/pickup-handover.test.ts`, `apps/web/e2e/pickup-handover.interactions.spec.ts` (A2: the FEAT-PUP-02 screen decodes the widened request), `apps/web/src/features/pickup-requests/**`, `apps/web/src/app/pickups/page.tsx`, `apps/web/src/tests/pickup-requests.test.ts`, `apps/web/e2e/pickup-requests.interactions.spec.ts` (B1), `apps/web/src/app/pickups/new/page.tsx`, `apps/web/src/tests/pickup-create.test.ts`, `apps/web/e2e/pickup-create.interactions.spec.ts` (B2), `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and its TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-pup-01-b2` |
| Pull Request | A1 #797 (merged). A2 #998 (merged). B1 #1010 (merged). B2 pending, proposed title `[FEAT-PUP-01] Slice B2: a warehouse keeper requests one pickup for the selected shipments from the pickup screen`. |

## Business outcome

A warehouse keeper selects the shipments waiting at one warehouse for one carrier account, picks a date and a shift (morning, afternoon or evening), and records one pickup request for the whole batch. The request shows its window and status, a shipment can sit in only one open request, and a double click or retry never records a second one. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-SHIP-04](../docs/02-business/USE-CASES.md#uc-ship-04-print-labels-and-request-pickup)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-PUP-01: shift/window, batch grouping and status. FEAT-PUP-02 owns handover evidence. |
| [Use cases](../docs/02-business/USE-CASES.md) | UC-SHIP-04: print labels, then request a pickup window. |
| [State machines](../docs/02-business/STATE-MACHINES.md#shipment) | Pickup applies between `CREATED`/`READY_TO_PICK` and `PICKED`. |
| [Error and idempotency](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | Pickup requires an Idempotency-Key; same key and request returns the existing result, another request is `IDEMPOTENCY_CONFLICT`. |
| [Carrier adapter](../docs/05-api-integrations/CARRIER-ADAPTER.md) | `requestPickup(input, idem)` is the later carrier submission; capability matrix marks pickup/shift as optional per carrier. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Print/hand over": owner, ops manager, order operator, warehouse A (seeded `shipment:print_handover`). |
| [Domain model](../docs/04-data/DOMAIN-MODEL-ERD.md) | `PickupRequest` belongs to the shipment aggregate group. |

## Preconditions and dependencies

`shipments` rows exist only after a carrier create (they carry a carrier account and tracking code) and store their branch and warehouse as an id or a code, which `orderOrigin` resolves to shop rows. `shipment:print_handover` is seeded for OWNER and WAREHOUSE.

## Decisions and clarification markers

Decided by Claude under the Operator's standing authorization (2026-12-01); the Operator may override.

1. **D1 — Own tables, local record first.** A1 adds `pickup_requests` (one per request: carrier account, carrier code, pickup warehouse, date, shift, window, status, key) and `pickup_request_items` (one row per shipment). A1 records the request as `REQUESTED` and calls no carrier; submission through `requestPickup`, its states and the carrier's own shift ids are a later slice. The status CHECK lists `REQUESTED` only and widens with that slice.
2. **D2 — Eligible shipments.** The merged `ShipmentStatusEnum` has no `CREATED`/`READY_TO_PICK`; a `shipments` row in `DRAFT` already holds a carrier tracking code and has not been picked, so `DRAFT` is the awaiting-pickup state. Any other status is refused. Marker: re-map when FEAT-SHP-02 lands the canonical states.
3. **D3 — Shift and window.** Shifts are fixed shop-local windows in Vietnam time (UTC+7, no DST): MORNING 08:00–12:00, AFTERNOON 13:00–17:00, EVENING 18:00–21:00. The date is a real calendar date between today and today + 6 in Vietnam, and the shift must not have ended. "Now" is the database clock read in the request's snapshot. The window is stored as two instants.
4. **D4 — Batch grouping.** 1–100 shipment ids, no repeats. The carrier account and pickup warehouse are derived from the shipments, never sent: all shipments must share one carrier account (`MIXED_CARRIER_ACCOUNT`) and resolve to one warehouse (`MIXED_WAREHOUSE`), both 400 field errors.
5. **D5 — One open request per shipment.** A partial unique index on `pickup_request_items(shipment_id) WHERE released_at IS NULL` allows one open request per shipment; A1 never releases (cancel comes later). Requested or no-longer-waiting shipments return 409 `PICKUP_NOT_ALLOWED` with one field per shipment (`shipment_ids[i]`, `ALREADY_REQUESTED` or `NOT_AWAITING_PICKUP`), indexed as submitted.
6. **D6 — Access and scope.** Both routes require `shipment:print_handover`. The create rechecks it with `lockAndAuthorizeActor` in the RepeatableRead snapshot that reads the shipments; the read uses the non-locking `readTrackingActor` (session validity incl. inactivity, user, role, permissions). Scope adds the FEAT-RBAC-02 carrier-account grant (`users.carrier_account_scopes`: `*` or account ids; the system Owner holds all, as in `accountScope`; empty denies), because the RBAC matrix evaluates carrier-account scope with branch and warehouse. Every shipment must be in the order read rule plus its carrier account (else one 404 that names no shipment) and then the write rule (a resolved warehouse, warehouse/branch grants and the carrier-account grant, never tenant-wide search; else 403 `SCOPE_FORBIDDEN`). Tenant-wide search widens reads over the account dimension too, as it does over warehouses. A request is readable when its pickup warehouse and carrier account are in the actor's read scope; foreign, missing, malformed and out-of-scope ids are one 404. PLATFORM_ADMIN is refused. Reads are not audited; the create writes one audit row with ids, date, shift and count only, and the correlation id only in UUID form.
7. **D7 — Idempotency.** The key (16–128 characters) is stored per shop with no expiry. The hash covers the sorted lower-cased shipment ids, date and shift. The key is looked up after the permission and scope checks, so a replay is authorised like a first create; the stored request's own warehouse and carrier account are then checked with the same read (404) and write (403) rules before anything is returned, because a warehouse code reassigned between create and replay can move the shipments' resolved origin away from the stored one (review round 1), and before eligibility and the date check, so a replay still returns the request after its shipments were taken or the date passed. A concurrent create surfaces as a unique violation; it is retried once in a new snapshot (replay or 409), then 409 `PICKUP_ALREADY_REQUESTED`. Isolation is RepeatableRead (`inScopeSnapshot`, which also retries serialization failures).
8. **D8 — Envelope and transport.** A route-scoped reader registered in `applyBodyParsers` reads only the create body: strict UTF-8 JSON, `application/json` (optionally `charset=utf-8`), identity encoding, no repeated object keys, at most 16 KiB (413), Content-Length parsed as decimal. A body on any other pickup route is refused unread with 400. An undecodable id segment (`%FF`) is rewritten to a fixed non-UUID value, so it reaches the guards and then the canonical 404. Errors use the `/orders` canonical filter (`OrderErrorFilter`, catch-all, class-name-only logs, UUID-only log correlation); responses are written with `Cache-Control: private, no-store` and no ETag.

9. **D9 — A2 lifecycle (status transitions).** A request is `REQUESTED`, `HANDED_OVER` or `CANCELLED`. Recording the FEAT-PUP-02 handover moves `REQUESTED` to `HANDED_OVER` in the handover's own snapshot; a cancel moves `REQUESTED` to `CANCELLED` with `cancelled_at` and `cancelled_by`. Both are terminal. Each transition updates the `pickup_requests` row, so a concurrent cancel and handover conflict on that row under RepeatableRead: the later one is retried in a new snapshot and then refused. The migration widens the status CHECK, adds the two cancel columns with a CHECK that they are set exactly when `CANCELLED`, and marks already-handed-over requests `HANDED_OVER`. The carrier states (`SUBMITTED`, `FAILED`) arrive with A3.
10. **D10 — Cancel and release.** `POST /api/v1/pickup-requests/{id}/cancel` takes no body and no Idempotency-Key: the transition is idempotent by state, so cancelling a `CANCELLED` request returns it again (200) without a second audit row. Access is the write rule of D6 on the stored warehouse and carrier account (404 when not readable, 403 `SCOPE_FORBIDDEN` when readable but not writable), with the permission rechecked under `lockAndAuthorizeActor`. A `HANDED_OVER` request is refused with 409 `PICKUP_CANCEL_NOT_ALLOWED`. The cancel releases every open item (`released_at` = database now), so the shipments can be booked again, and writes one audit row with ids and the released count only. A request submitted to a carrier will need the carrier's own cancel (A3).
11. **D11 — List by warehouse and date.** `GET /api/v1/pickup-requests?pickup_date=YYYY-MM-DD` lists the shop's requests for one pickup date, optionally narrowed by `warehouse_id` and `status`, ordered by window start and id, at most `limit` (1–100, default 50) per page with an opaque `cursor` for the next page. Unknown, repeated or malformed parameters are one 400 listing every field (an unknown parameter is reported as `query` `UNKNOWN_FIELD`, never by name). The read scope of D6 is applied in the query itself (warehouse and carrier-account grants; tenant-wide search widens), so a page never holds a request the actor cannot read and an empty scope returns an empty list. Read-only and not audited, like the detail read.
12. **D12 — Transport for A2.** The cancel route accepts no body (refused unread with 400 by the D8 reader, which also rewrites an undecodable id before `/cancel`). The list reuses the D8 envelope and `Cache-Control: private, no-store`.
13. **D13 — B1 pickup screen (`/pickups`, SCR-PICK-01).** The screen lists one pickup date's requests through `listPickupRequests`: the date defaults to today in Vietnam and can be changed, with an optional status filter; "Tải thêm" follows `next_cursor`. Each row shows carrier, date, shift and window, status and shipment count from the API, and links to the merged FEAT-PUP-02 handover route `/pickups/{id}/handover`. Each list item is checked with the handover screen's strict `decodeRequest`, and an answer that does not decode is shown as unavailable, never partly. B3 adds the warehouse filter using the session warehouse directory.
14. **D14 — B1 cancel from the screen.** A `REQUESTED` row offers "Hủy yêu cầu" behind a modal confirmation that says the shipments are released. The cancel sends no body and no Idempotency-Key, as D10 makes it idempotent by state, so a lost answer is retried by asking again (a second cancel returns the same `CANCELLED` request). A double click sends one request. The row is replaced only by the decoded `CANCELLED` answer for that id. 409 `PICKUP_CANCEL_NOT_ALLOWED` says the courier already took the parcels; 403, 404 and failures each have a fixed title and next step with the lookup code; server text is never shown.
15. **D15 — B1 session end.** A 401 on the list or the cancel signs the session out; AppShell then remounts the page, so the screen shows the plain signed-out notice and promises no lookup code (none is carried across the remount). A 401 cancel cancelled nothing.
16. **D16 — B2 create form (`/pickups/new`).** The merged API has no shipment list, so the selection arrives like the bulk label print screen: `?ids=<uuid>,...` from the screen that selected the shipments, shown in an editable box (one id per line or comma separated, 1–100 UUIDs, repeats dropped). The keeper picks a date (today in Vietnam to today + 6, as D3) and a shift; ended shifts are still offered and the API's `WINDOW_PASSED` answer is shown. The carrier account and warehouse are never chosen (D4). Success shows the API's own request: status, carrier, date, shift label, the window from `window_start`/`window_end` in Vietnam time and the shipment count, with links to the day's list and to the handover screen. The answer must pass the strict `decodeRequest` with status `REQUESTED` and the sent shipment ids; otherwise it is shown as unconfirmed with its lookup code.
17. **D17 — B2 Idempotency-Key.** One key `web-pickup-<32 hex>` is held in sessionStorage with the shipment ids, date and shift it was sent with. Sending the same ids, date and shift again reuses it, so a retry after a lost answer, a reload or the AppShell remount after a 401 replays instead of booking twice; any change to the ids, date or shift takes a new key. The key is dropped only on a decoded 201 or a definite refusal (400, 403, 404, 409); a 401, a failure without answer, 5xx and an undecodable answer keep it. On mount a held submission refills the form and says that the last request was not confirmed. A double click sends one request.
18. **D18 — B2 refusals.** Each answer has a fixed title and next step with its lookup code; server text is never shown. 400 maps the field codes `MIXED_CARRIER_ACCOUNT`, `MIXED_WAREHOUSE`, `OUT_OF_RANGE` and `WINDOW_PASSED` to fixed sentences; 409 `PICKUP_NOT_ALLOWED` lists each refused shipment by the id at its submitted index with "already in an open pickup request" or "no longer waiting for pickup"; `PICKUP_ALREADY_REQUESTED` and `IDEMPOTENCY_CONFLICT` say to reload; 403 names the permission; 404 says a shipment is not in reach. 401 follows D15. The warehouse filter on the list moves to B3 (AC-PUP-01-16).

## Author boundary and scope

In scope (A1): `POST /api/v1/pickup-requests`, `GET /api/v1/pickup-requests/{id}`, the migration, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests.

In scope (A2): the D9 lifecycle (REQUESTED, HANDED_OVER, CANCELLED), `POST /api/v1/pickup-requests/{id}/cancel` with release, `GET /api/v1/pickup-requests` by date, the migration `20261206160000_feat_pup_01_a2_pickup_lifecycle`, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests (manifest 861). Deferred to A3: carrier submission through `requestPickup`, its `SUBMITTED`/`FAILED` states, the carrier's own pickup cancel and carrier shift ids. The FEAT-PUP-02 handover screen's strict decoder accepts the widened request (three states, the two cancel fields) and names the new `PICKUP_NOT_OPEN` refusal, so the merged screen keeps working once a handover moves the request to `HANDED_OVER`. Out of scope: the pickup request screen (B) and FEAT-PUP-02 handover beyond the D9 status transition.

In scope (B1): the `/pickups` screen of D13–D15 over `listPickupRequests` and `cancelPickupRequest`, its unit and Playwright interaction tests. No API, contract or migration change. Deferred to B2: the create form (shipment selection, date and shift, Idempotency-Key held across retries and the AppShell remount) and the warehouse filter (AC-PUP-01-09). The FEAT-PUP-02 handover screen is reused unchanged.

In scope (B2): the `/pickups/new` create form of D16–D18 over `createPickupRequest`, a link to it from the pickup screen, its unit and Playwright interaction tests (AC-PUP-01-09, AC-PUP-01-15). No API, contract or migration change. Deferred to B3: the warehouse filter on the list (AC-PUP-01-16), which needs a warehouse picker over `listWarehouses`. A3 stays blocked until a carrier adapter implements `requestPickup`.

In scope (B3): the `/pickups` warehouse picker uses the session's unpaged `listWarehouses` directory, including historical warehouses. The daily pickup list sends the selected warehouse as `warehouse_id`. Changing the filter aborts the old request and starts at the first page. The picker resets when the session or shop changes. When the directory is empty or unavailable, the date and status filters remain available.

## Business rules and edge cases

- Tenant comes from the session only; every shipment must belong to the same shop.
- Every invalid field is reported in one 400 response and nothing is stored: the Idempotency-Key and body are parsed together without throwing, and when only structural errors exist the date rule is still evaluated against the database clock (a separate short snapshot) so a past date is listed with them; inside the create snapshot the mixed-batch errors and the date rule are likewise reported together. An unknown property is reported once as `body` `UNKNOWN_FIELD`, never by name, since a client may have mapped personal data into a key (as `order-input.ts`).
- Audit rows hold ids, date, shift and count, never free text.

## API, event and data impact

New `createPickupRequest` and `getPickupRequest`. Migration `20261203153000_feat_pup_01_pickup_requests` adds two tables with explicit CHECKs, composite tenant foreign keys to carrier accounts and warehouses, and the open-shipment partial unique index; existing tables are untouched. No outbox event in A1.

## WHERE (key files)

- `apps/api/src/pickup-requests/pickup-requests.controller.ts:33` — routes, guards, shop-session check, `OrderErrorFilter`; `:47` create, `:60` read.
- `apps/api/src/pickup-requests/pickup-request-input.ts:48` — closed input; `:107` bookable date and shift rule.
- `apps/api/src/pickup-requests/pickup-requests.service.ts:67` — keyed create and one retry; `:92` scope, key, grouping in one snapshot; `:189` eligibility; `:211` read.
- `apps/api/src/pickup-requests/pickup-request-access.ts:28` — locked permission and scopes; `:44` origin resolution; `:57` contract view.
- `apps/api/src/pickup-requests/pickup-request-http.ts:59` — `%FF` path rewrite; `:75` route-scoped body reader.
- `prisma/migrations/20261203153000_feat_pup_01_pickup_requests/migration.sql:3` — tables and CHECKs; `:46` open-shipment index.
- `docs/product-spec/contracts/openapi.yaml:4645` — `/pickup-requests` paths (`:4648` list, `:4786` cancel); `:15082` `PickupRequest*` schemas.
- A2: `apps/api/src/pickup-requests/pickup-lifecycle.service.ts:49` cancel transition, `:72` handed-over refusal, `:112` list with `:123` scope filter; `pickup-list-input.ts:48` closed list query, `:30` cursor; `pickup-request-access.ts:66` read rule as a query filter, `:120` shared view; `pickup-handover.service.ts:163` cancelled refusal, `:214` HANDED_OVER transition; `pickup-requests.controller.ts:68` list, `:76` cancel; `prisma/migrations/20261206160000_feat_pup_01_a2_pickup_lifecycle/migration.sql`.
- B1: `apps/web/src/features/pickup-requests/pickup-list-api.ts` strict page decode, list and cancel calls; `usePickupList.ts` pages; `useCancelPickup.ts` one cancel at a time; `PickupListPanel.tsx` rows, states and cancel; `PickupRequestsPage.tsx` date and status filters; `apps/web/src/app/pickups/page.tsx` route.
- B2: `apps/web/src/features/pickup-requests/pickup-create-api.ts` id parsing, strict 201 decode, failure mapping and the POST; `pickup-create-key.ts` held key and `keyFor`; `useCreatePickup.ts` one send at a time; `PickupCreateForm.tsx` form, refusals and the recorded request; `create-labels.ts` fixed texts; `PickupCreatePage.tsx` and `apps/web/src/app/pickups/new/page.tsx` route.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-PUP-01-01 | A1. A warehouse user requests a pickup for two waiting shipments of one account and warehouse, tomorrow morning, then reads it. | 201 then 200 return status REQUESTED, the derived carrier account and warehouse, the date, shift, the 08:00–12:00 Vietnam window as instants and the sorted shipment ids. | unit + integration |
| AC-PUP-01-02 | A1. The create is repeated with the same key, the key is reused with another shift, the key is missing, and a batch mixes accounts or warehouses. | Same request returned; 409 IDEMPOTENCY_CONFLICT; 400; 400 MIXED_CARRIER_ACCOUNT / MIXED_WAREHOUSE and nothing stored. | unit + integration |
| AC-PUP-01-03 | A1. A batch holds a shipment already in an open request and one already picking. | 409 PICKUP_NOT_ALLOWED with ALREADY_REQUESTED and NOT_AWAITING_PICKUP at their submitted indexes. | unit + integration |
| AC-PUP-01-04 | A1. Inputs carry an unknown field, a bad or repeated id, an impossible date, a bad shift, a past or too-far date, or an ended shift. | 400 VALIDATION_ERROR lists every field and nothing is stored. | unit |
| AC-PUP-01-05 | A1. Shop B requests a pickup for shop A's shipment and reads shop A's request. | Each returns 404 RESOURCE_NOT_FOUND with correlation ID; nothing is stored for shop B. | integration, HTTP + PostgreSQL |
| AC-PUP-01-06 | A1. No session; a role without shipment:print_handover; a keeper scoped to W2 acts on W1; tenant-wide read without a warehouse grant. | 401; 403; 404 for the W1 shipment and request and 201 on W2; 403 SCOPE_FORBIDDEN. | unit + integration |
| AC-PUP-01-07 | A1. Malformed, duplicate-key and oversized bodies, and an undecodable id. | 400, 400, 413 in the canonical envelope with meta.correlation_id; 404 for `%FF`. | unit + integration |
| AC-PUP-01-08 | A3. The request is submitted to the carrier (`requestPickup`); a submitted request is cancelled at the carrier. | Carrier outcome recorded with SUBMITTED/FAILED; the carrier cancel is required before release. | integration |
| AC-PUP-01-10 | A2. A keeper cancels a REQUESTED pickup, cancels it again, and books one of its shipments again. | 200 CANCELLED with cancelled_at/by and every item released; the repeat returns the same request with no second audit row; the new create succeeds. | unit + integration |
| AC-PUP-01-11 | A2. A handed-over request is cancelled; a cancelled request gets a handover; cancel is called by shop B, by a keeper scoped to W2, and by a tenant-wide reader without a W1 grant. | 409 PICKUP_CANCEL_NOT_ALLOWED; 409 and nothing recorded; 404; 404; 403 SCOPE_FORBIDDEN. A handover moves the request to HANDED_OVER. | unit + integration |
| AC-PUP-01-12 | A2. The day's requests are listed with and without a warehouse and status filter, across two pages, by a keeper scoped to W2 and by shop B; malformed, repeated and unknown parameters are sent. | Only readable requests of that date, ordered, paged with a cursor; W2 keeper sees only W2; shop B sees none; one 400 lists every bad parameter. | unit + integration |
| AC-PUP-01-09 | B2. A keeper opens `/pickups/new` with two selected shipment ids, picks tomorrow and the morning shift and requests the pickup. | One POST with the ids, date, shift and an Idempotency-Key; the screen shows the REQUESTED status, the 08:00–12:00 Vietnam window from the API's instants, the carrier and the shipment count, with links to the list and the handover. | unit + e2e |
| AC-PUP-01-15 | B2. The keeper double-clicks; the answer is lost and is sent again; the session ends and the page remounts; the batch is refused as mixed or with a requested and a picked shipment. | One POST per click; the retry and the post-remount send reuse the held key and body; a changed shift takes a new key; 409 PICKUP_NOT_ALLOWED lists each refused shipment id with a fixed reason; 400 mixed-batch codes show fixed sentences; no server text is shown. | unit + e2e |
| AC-PUP-01-16 | B3. A keeper narrows the day's list to one warehouse. | Only that warehouse's requests, sent as `warehouse_id`. | e2e |
| AC-PUP-01-13 | B1. A keeper opens the pickup screen, changes the date and status filter and loads a second page; the API answers 403, 401, an undecodable page and a failure. | Rows show carrier, shift window, status and shipment count from the API with a handover link; the date and status are sent as query parameters and the cursor follows `next_cursor`; 403 names the permission; 401 shows the signed-out notice with no lookup code; an undecodable or failed answer shows a fixed message with its lookup code and no server text. | unit + e2e |
| AC-PUP-01-14 | B1. A keeper cancels a REQUESTED request through the confirmation, double-clicks it, the answer is lost and is asked again; a handed-over request is cancelled from a stale list. | One POST per confirmation with no body and no Idempotency-Key; the row shows CANCELLED only from the decoded answer; a lost answer offers asking again, which returns the same request; 409 PICKUP_CANCEL_NOT_ALLOWED says the courier already took the parcels. | unit + e2e |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 (merged, #797) | Record and read a pickup request. AC-01 to AC-07. |
| A2 (this branch) | Status transitions, cancel/release, list by warehouse and date. AC-10 to AC-12. |
| A3 | Carrier submission through `requestPickup` (SUBMITTED/FAILED), carrier cancel of a submitted request, carrier shift ids. AC-08. |
| B1 (this branch) | Pickup screen: the day's requests, filters, paging and cancel. AC-13, AC-14. |
| B2 (this branch) | Create form on the pickup screen. AC-09, AC-15. |
| B3 | Warehouse filter on the day's list. AC-16. |

- [x] T01 Plan, decisions D1–D8, register and traceability rows.
- [x] T02 A1 tests per AC; causal RED on the unit tests.
- [x] T03 A1 implementation, migration and contracts.
- [ ] T04 Isolated PostgreSQL run of the supertest (controller gate), cross-family review.
- [x] T05 A2 plan: decisions D9–D12, AC-10 to AC-12, register and traceability rows.
- [x] T06 A2 tests per AC, implementation, migration and contracts.
- [ ] T07 A2 isolated PostgreSQL run and independent review.
- [x] T08 B1 plan: decisions D13–D15, AC-13 and AC-14, register and traceability rows.
- [x] T09 B1 screen, unit and interaction tests.
- [ ] T10 B1 independent review.
- [x] T11 B2 plan: decisions D16–D18, AC-09 and AC-15, register and traceability rows.
- [x] T12 B2 form, unit and interaction tests.
- [ ] T13 B2 independent review.

## Constitution check

- [x] Tenant from session on every query; empty scope denies; cross-tenant negative test per endpoint.
- [x] No money fields; no PII in the request or its audit.
- [x] Additive migration; existing rows and consumers unchanged.

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/pickup-requests/pickup-requests.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/pickup-requests/pickup-requests.supertest.spec.ts
```

| AC | Test | Observed |
|---|---|---|
| AC-PUP-01-01…04, 06, 07 | `apps/api/src/pickup-requests/pickup-requests.unit.spec.ts` | RED (Claude, 2026-12-03): with the tenant-wide write exclusion, the open-request check, the ended-shift check and the duplicate-key check removed, 4 pass / 4 fail. GREEN: 8 pass / 0 fail. |
| AC-PUP-01-02, 04, 06 (review round 1) | `apps/api/src/pickup-requests/pickup-requests.unit.spec.ts` | RED (Claude, 2026-12-03), one mutation at a time on the fixed code: carrier-account check removed → 9 pass / 1 fail (carrier-account test); stored-request replay check removed → 9 / 1 (same test, replay case); clock not merged into structural errors → 9 / 1 (unknown field + past date); mixed-batch errors thrown before the date rule → 9 / 1 (mixed + past date); unknown key echoed by name → 8 / 2. GREEN: 10 pass / 0 fail. |
| AC-PUP-01-10…12 | `apps/api/src/pickup-requests/pickup-lifecycle.unit.spec.ts`, `pickup-handover.unit.spec.ts` (AC-11 case) | RED (Claude, 2026-12-04), one mutation at a time: repeat cancel not idempotent → 10 pass / 1 fail; list scope filter dropped → 10 / 1; cancel write-scope check dropped → 10 / 1; handover status check dropped → 10 / 1; handed-over cancel allowed → 10 / 1. GREEN: 22 pass / 0 fail across the three pickup unit files. |
| AC-PUP-01-13, 14 | `apps/web/src/tests/pickup-requests.test.ts` | RED (Claude, 2026-12-04), one mutation at a time: list date check dropped → 6 pass / 1 fail; cancel conflict code not matched → 5 / 2. GREEN: 7 pass / 0 fail. |
| AC-PUP-01-09, 15 | `apps/web/src/tests/pickup-create.test.ts` | RED (Claude, 2026-12-04), one mutation at a time: held key never reused → 5 pass / 1 fail; 201 answer for other shipments or shift accepted → 4 / 2; 401 drops the held key → 5 / 1. GREEN: 6 pass / 0 fail. |
| AC-PUP-01-09, 15 | `apps/web/e2e/pickup-create.interactions.spec.ts` | Written and type-checked, not run by the author (no local Playwright by rule); runs in the CI interactions job. |
| AC-PUP-01-13, 14 | `apps/web/e2e/pickup-requests.interactions.spec.ts` | Written and type-checked, not run by the author (no local Playwright by rule); runs in the CI interactions job. |
| AC-PUP-01-16 | `apps/web/src/tests/pickup-requests.test.ts`, `apps/web/e2e/pickup-requests.interactions.spec.ts` | RED at base `c6faca6cc`: the paged pickup request omitted the selected `warehouse_id`. GREEN: 15 pickup list/create unit cases and 15 Chromium interactions passed. The browser test changes warehouses with a page pending, verifies cancellation and cursor reset, clears the filter, and covers directory retry and access refusal. Touched UI audit passed. Production browser captures at 1440×900 and 390×844 show the filtered list with zero horizontal overflow and no browser errors. The stock screenshot helper counts the hidden, labeled AppShell logout button in the closed menu. The browser check confirmed the button is absent from the accessibility tree while closed and correctly named when opened. |
| AC-PUP-01-10…12 | `apps/api/src/pickup-requests/pickup-lifecycle.supertest.spec.ts` | Written and type-checked, not run by the author (no local database by rule). |
| AC-PUP-01-01…03, 05…07 | `apps/api/src/pickup-requests/pickup-requests.supertest.spec.ts` | Written and type-checked, not run by the author (no local database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |

## Review log

| Round | Head | Verdict | Findings and fixes |
|---|---|---|---|
| 1 | `7ec8b841` | CHANGES_REQUIRED | (P0) Carrier-account grants ignored on create and read: `pickupScopes` adds `carrier_account_scopes` to the order scopes and `pickupReadable`/`pickupWritable` check it on every shipment and on the stored request (D6). (P0) Idempotent replay could disclose a request whose stored warehouse left the keeper's scope after a code reassignment: the stored warehouse and account are authorised before replay or conflict (D7). (P1) Validation stopped at the first failing stage: key and body errors are collected together, the date rule joins structural errors, and mixed-batch errors join the date rule. (P1) Unknown property names were echoed: reported as `body` `UNKNOWN_FIELD`. Supertest AC-06 adds a keeper granted W2 and another account only (404 on create and read). |
| 2 | pending | pending | Fresh cross-family review of the fix head. |

## Verification commands

```sh
pnpm.cmd exec prisma generate
pnpm.cmd contract:generate
pnpm.cmd contract:check
pnpm.cmd format:check
pnpm.cmd lint
pnpm.cmd typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-PUP-01 --file docs/product-spec/work-items/FEAT-PUP-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
BASE_SHA=$(git merge-base HEAD origin/main) "/c/Program Files/Git/bin/bash.exe" tools/openspec-check/run.sh
git diff --check origin/main...HEAD
```

## Residual limitations

Nothing reaches the carrier until A3, so a REQUESTED pickup is a shop-side plan only, and a cancel needs no carrier call yet. A shipment's status can change between the snapshot and commit (a tracking event marking it picked); the request then holds a shipment that no longer waits, which A2's submission rechecks. The carrier account's own status is not checked in A1. The items' shipment foreign key is single-column (`shipments` has no `(id, merchant_id)` key); the service only ever links shipments read under the session's shop.

## List filter URL verification

On `/pickups` the date, status and warehouse filters now live in the address as `date`, `status` and `warehouse_id`. Each change adds one history entry and restarts the list from its first page, so reload, Back and Forward restore the controls and send the matching request. Today's Vietnam date and empty filters are left out of the address, and unrelated parameters are kept. An invalid date or status falls back to the default; a warehouse outside the user's directory is not applied and is removed from the address in place. "Xóa bộ lọc" appears while any filter differs from the default. Before the fix a reload returned to today's unfiltered list. Three new Chromium cases in `pickup-requests.interactions.spec.ts` failed on the base and passed after the fix, with the other ten pickup list cases. Typecheck and targeted lint passed.

Review follow-up (09/12): a warehouse from the address is checked against the scoped directory before the list asks for anything. While the directory loads, the list shows "Đang kiểm tra kho lấy hàng…" and sends no request. Once it settles, a known ID scopes the single request, and an unknown ID is dropped before that request. A new Chromium case holds the directory open and checks that no list request is sent, then that exactly one unfiltered request follows. Before the fix a warehouse-filtered request went out first. All 25 pickup interaction cases pass locally.

## Warehouse QA follow-up (10/12)

D16 specifies 1–100 shipment UUIDs in the editable field on `/pickups/new`. AC-PUP-01-09 starts with selected shipment IDs, and `pickup-create.test.ts` checks that a non-UUID entry invalidates the batch. Warehouse staff want to enter the waybill codes on their parcels. The existing `GET /api/v1/tracking/waybills/{waybill}` read returns `data.shipment_id` and requires `shipment:track_exceptions`. Pickup creation requires `shipment:print_handover` and validates each `shipment_ids` entry as a UUID. Supporting typed waybills requires a revision to D16 covering code resolution and keepers who have only pickup permission.

- UI follow-up: /pickups and /pickups/new use the shared page header, white sections and status pills; the list retains URL-backed filters and stacks rows on narrow screens.
- Pickup creation still posts the same selected IDs, date and shift. The editable selection and lookup references are behind disclosures; refusal feedback identifies a shipment by its position.
- No API, eligibility, permission, pagination or retry change. /pickups/[id]/handover is unchanged and remains owned by FEAT-PUP-02.
- 2026-12-11: The pickup form excludes elapsed Vietnam shifts using the D3 closing times, defaults to the first open shift (tomorrow when today is full), and gives both selects explicit labels. Exact retries still use the original request.
