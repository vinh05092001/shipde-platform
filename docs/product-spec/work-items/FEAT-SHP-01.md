# FEAT-SHP-01 — An operator prepares a versioned shipment draft from a source order

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SHP-01` |
| Feature ID | `FEAT-SHP-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 52, S04, Shipment, pickup and labels |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged `FEAT-SRC-01` A1 source orders (`orders`, `order-scope.ts`), `FEAT-RBAC-01`/`FEAT-RBAC-02` permissions and scopes, `FEAT-WH-01` warehouses and `FEAT-ORG-02` branches. Does not depend on the unmerged `FEAT-QTE-01`, `FEAT-AVL-01` or `FEAT-ADR-02` branches. |
| Assigned author | `CLAUDE` (A1, A2a; Slice B 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A draft carries COD and declared value in VND and becomes the input of the carrier create command; a lost update would book the wrong parcel or COD. |
| Allowed paths | `apps/api/src/shipment-drafts/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/package.json`, `apps/api/test-manifest/435-shipment-draft-versions.txt` (Slice A2a), Slice B: `apps/web/src/features/shipment-drafts/**`, `apps/web/src/app/shipment-drafts/[id]/page.tsx`, `apps/web/src/tests/shipment-draft.test.ts` with its `apps/web/package.json` test entry, `apps/web/src/tests/shipment-draft-contract.test.ts`, `apps/web/src/tests/shipment-draft-save-outcome.test.ts`, `apps/web/src/tests/shipment-draft-frozen-store.test.ts`, `apps/web/e2e/shipment-draft.interactions.spec.ts`, `apps/web/e2e/shipment-draft-recovery.interactions.spec.ts`, `apps/web/e2e/shipment-draft-harness.ts`, `apps/web/e2e/shipment-draft-fixtures.ts`, `apps/web/e2e/openapi-response.ts` and their `apps/web/playwright.interactions.config.ts` entries, `prisma/schema.prisma`, `prisma/migrations/20261202180000_feat_shp_01_shipment_drafts/**`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and its TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-shp-01-b` |
| Pull Request | A1 #749 and A2a #806 merged. B pending, proposed title `[FEAT-SHP-01] Slice B: edit a shipment draft as numbered versions and recover from a concurrent save`. |

## Business outcome

An order operator turns a saved source order into a shipment draft: the parcel, COD, declared value, fee payer and note are copied from the order and can be corrected before a carrier is chosen. Every save is a new numbered version, earlier versions are kept unchanged, and a save based on an outdated version is refused, so two people editing the same draft never silently overwrite each other. A double click or retry never creates a second draft. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-SHIP-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-ship-01-shipment-detail)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SHP-01: versioned draft linked to source order. FEAT-SHP-02 owns the carrier create command and waybill. |
| [State machines](../docs/02-business/STATE-MACHINES.md#shipment) | Shipment starts in `DRAFT`; `DRAFT → CREATING` belongs to the create command (later slice / FEAT-SHP-02). |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md#shipment-commands) | BR-IDEM-01 (create key per tenant and source order lineage), BR-SHP-01 (edits constrained by status), BR-SHP-02 (price-affecting edits requote, deferred with quotes). |
| [Internal API](../docs/05-api-integrations/INTERNAL-API.md) | `/shipments` group, integer VND, Idempotency-Key on commands, canonical errors with correlation ID, version field for optimistic concurrency on editable aggregates. |
| [Error and idempotency](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md#idempotency) | Same key and request returns the existing result; same key and another request is `IDEMPOTENCY_CONFLICT`. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Create/update shipment": owner, ops manager, order operator A; CS S; Ship Dễ operator S (seeded `shipment:create_update`). |
| [Domain model](../docs/04-data/DOMAIN-MODEL-ERD.md) and [data dictionary](../docs/04-data/DATA-DICTIONARY.md#shipment) | SOURCE_ORDER fulfils SHIPMENT; integer VND; weight in grams. |

## Preconditions and dependencies

`orders` holds FEAT-SRC-01 manual orders and legacy Pancake rows; `order-scope.ts` provides `inScopeSnapshot`, `orderScopes`, `orderOrigin`, `orderInScope` and `orderWritable`. The legacy `shipments` table needs a carrier account and tracking code, so it cannot hold a draft that has no carrier yet. `shipment:create_update` is seeded for OWNER and OPS_CSKH.

## Decisions and clarification markers

Decided by Claude under the Operator's standing authorization (2026-12-01); the Operator may override.

1. **D1 — Own tables.** A1 adds `shipment_drafts` (one row per draft: order link, status, current version, create key) and `shipment_draft_versions` (one immutable row per saved version with the full content). Rationale: the legacy `shipments` row requires carrier, account and tracking code; a draft has none until the create command. The create command (later) reads the current version and records which version it booked.
2. **D2 — Immutable history.** Each save inserts version `n+1`; a database trigger rejects any `UPDATE` of a version row, and `(draft_id, version)` is unique. The draft row only moves its `version` pointer. GET returns the current version; listing older versions is A2.
3. **D3 — Optimistic version.** PATCH carries `version` (the version the editor started from). A stale value returns 409 `VERSION_CONFLICT` with `current_version`; the claim is a conditional update on `(id, merchant_id, version, status='DRAFT')` inside the repeatable-read snapshot, so of two concurrent saves from the same version exactly one wins. A current-version PATCH whose values all equal the stored ones is 400 `VALIDATION_ERROR` (`NO_CHANGES`) and writes no version or audit row, so a no-op never makes another editor stale. The OpenAPI 409 schemas declare `current_version` (VERSION_CONFLICT) and `draft_id` (SHIPMENT_DRAFT_EXISTS), and the PATCH schema requires at least one content field, as the runtime does.
4. **D4 — Idempotency.** The create key (16–128 chars) is stored on the draft, unique per shop, with no expiry (BR-IDEM-01 lineage). The hash covers the parsed input (note NFC-normalised, not trimmed). Same key and body returns the draft (201); another body returns 409 `IDEMPOTENCY_CONFLICT`. The key, the order's write scope and the open draft are read in one repeatable-read snapshot, after the permission and scope check, so a replay is authorised exactly like a first create and a concurrent identical create is either seen by key (201 replay) or surfaces as P2002; a P2002 race is retried once, then 409. On a changed-body retry the scope check covers the requested order only: 404/403 for it come first, then IDEMPOTENCY_CONFLICT, which reveals only that the key is taken in the same shop, never the earlier draft's order or content.
5. **D5 — One open draft per order.** A partial unique index allows one `DRAFT` per `(merchant_id, order_id)`. A second create for the order under a new key returns 409 `SHIPMENT_DRAFT_EXISTS` with the existing `draft_id`. Split shipments arrive with multi-parcel orders.
6. **D6 — Content.** Content is parcel weight (g), optional dimensions (all three or none, enforced by a DB CHECK whose range branch also requires IS NOT NULL so a partial triple cannot pass as UNKNOWN), declared value VND, COD VND, fee payer and note. Create copies them from the order; the create body may override any of them, which lets a legacy order missing weight or payer get a draft. A merged content with weight below 1 g or no payer is a 400 field error. No recipient data is copied, so a draft holds no PII.
7. **D7 — Access and scope.** Every route requires `shipment:create_update` (guard, then rechecked with `lockAndAuthorizeActor` in the same repeatable-read snapshot that reads the order's scope). Read scope is the order read rule; writes need the order write rule (warehouse and branch grants, never `search:tenant_wide`). Foreign, missing, malformed and out-of-read-scope ids return the same 404; an order readable but not writable (tenant-wide search only, or no sender warehouse: none stored, or a stored code no shop warehouse resolves to) returns 403 `SCOPE_FORBIDDEN`. PLATFORM_ADMIN is refused. No denial audit row is written in A1; reads are not audited.
8. **D8 — Envelope and transport.** A route-scoped body reader for `/api/v1/shipment-drafts` (registered in `applyBodyParsers` before the global JSON parser) answers malformed JSON, a non-JSON media type or encoding with 400 and an oversized body (16 KiB) with 413, in the canonical envelope. Only POST and PATCH bodies are read; a body on GET is drained unread (413 past 16 KiB, 400 if the stream fails), because body-parser 2 skips only a finished stream; GET declares both. The request schemas state what the reader enforces: unknown fields rejected, a non-blank note, and dimensions all three or none (any one requires the other two, all integers or all null). The filter forwards `draft_id` and `current_version` only when they match the contract (UUID; integer 1..2^31-1), else `HTTP_ERROR`. The catch-all filter passes a 4xx payload through only when it is well formed, maps other 4xx to `HTTP_ERROR` and anything else to 503 `SERVICE_UNAVAILABLE` (retryable), and logs only the exception class. Responses are written with `Cache-Control: private, no-store` and no ETag, so a 304 cannot occur.
9. **D9 — Route.** `/api/v1/shipment-drafts` keeps drafts apart from `/shipments/{id}`, which will carry created shipments.
10. **D10 — Test database.** The supertest uses `DATABASE_URL`; it falls back to the `.env.example` URL only when `GITHUB_ACTIONS === 'true'`, and otherwise fails fast. Fixture keys are unique per run.
11. **D11 — Slice A2a: version history (recorded by Claude on 2026-12-03 under the Operator's standing authorization).** A2 is split. A2a adds `GET /api/v1/shipment-drafts/{id}/versions`, read-only, with no migration. Discard and the per-order draft list (A2b) change the draft status lifecycle, which FEAT-SHP-02 is extending at the same time (`CREATING` and later states, a new open-draft index); A2b follows once that lands, so the two do not race on one CHECK and one index. Rules: (a) the same snapshot, permission and order read rule as `getShipmentDraft`: permission and scopes are decided first, so a caller without `shipment:create_update` gets 403 before any input is judged; then `page` (1..100000, default 1) and `page_size` (1..200, default 50) as plain decimals, every bad one in one 400 without echoing values; then foreign, missing, malformed and out-of-read-scope ids are the same 404. (b) Versions come newest first, each with its full content, `created_by` and `created_at`; `meta` carries `page`, `page_size`, `total` and `current_version`. (c) BIGINT money outside 0..MAX_SAFE_INTEGER fails the request closed (503 via the filter) instead of rounding. (d) A path guard, registered after the tracking guard in `applyBodyParsers`, replaces an undecodable draft id (`%FF`) with a fixed unknown value, so detail and versions answer the guarded canonical 404 instead of Express's own 400 page. (e) Reads write no audit row, as in A1. (f) It reuses A1's `authorize` (the actor row lock), the rule `getShipmentDraft` already follows, so both reads of a draft decide access the same way.

12. **D12 — Slice B: SCR-SHIP-01 draft section (recorded by Claude on 2026-12-03 under the Operator's standing authorization).** (a) *Placement.* `/shipment-drafts/{id}` renders the draft section of SCR-SHIP-01 (`apps/web/src/features/shipment-drafts/`); the rest of shipment detail (quote, waybill, label, timeline) arrives with its features. No other page changes, so no existing tab is touched. (b) *Access.* Every draft route requires `shipment:create_update`, including reads, so the screen asks the API and does not pre-gate on the login payload: a 403 on the read is a dedicated forbidden state, and a 403 status line on a save locks editing at once, before the body is read. (c) *Save.* The PATCH carries the version the edit started from and only the changed fields (dimensions as a triple); an unchanged form sends nothing. A PATCH kept for a page reload (e) is accepted back only if the same builder could have made it from the kept typed values (`isPatchOf`: a positive safe-integer `version`, at least one content field and no other key, the dimensions as a whole triple, every field equal to what the values parse to); anything else is removed. Inputs are text, parsed as whole decimal digits within the contract's ranges, so VND is never rounded. Submit and Enter share one in-flight guard. (d) *409.* VERSION_CONFLICT keeps the typed values and offers "Tải phiên bản mới nhất"; the reload takes the new version as the base and keeps only the fields the operator changed, so a save after it never silently reverts another person's untouched fields. "Changed" is decided by value against the version the edit started from, by the same rule the PATCH uses (`changedFields`): whole numbers by their parsed value (`0250000` and ` 250000 ` are 250000), a blank dimension or note is null, the note otherwise exactly as typed, the fee payer by code, and the dimensions as one triple (any of the three differing keeps all three); text that is not a valid value counts as changed. SHIPMENT_NOT_EDITABLE locks the form at once and offers only a plain reload into the read-only view. (e) *Unknown outcome.* Only 400 and 409 prove nothing was saved. Any other answer (network, 5xx, an undecodable 200, or a 200 that is not version+1 of the same draft) freezes the exact PATCH and the form. The frozen PATCH survives every reload: the only actions are "Thử lưu lại", which resends it unchanged, and "Bỏ lần lưu này", an explicit discard that reads the current version and replaces the typed values with it; the PATCH and the lock end only when that read succeeds, and a failed read keeps both. No merge reload is offered while the outcome is unknown. The frozen PATCH (its exact body; the `version` it carries is its only concurrency token, and it has no idempotency key) and the typed values also survive a page reload in the same tab and session (review round 3): they are kept in sessionStorage under (a hash of the bearer token, the draft id), written before the request leaves, restored before the first editable render so the form opens frozen with only retry and discard, and removed exactly when the PATCH stops being frozen (a save, a settled answer, or a successful fresh read after the discard). If that entry cannot be written (no sessionStorage, quota exceeded, SecurityError), the PATCH is not sent: the form stays as it was with an alert that the save could not be prepared safely in this tab, so no unknown outcome is created that a reload would forget (review round 4, fail closed). "Outcome unknown" itself is kept the same way (review round 4): when a retried PATCH is answered 409 the frozen entry becomes an `unsure` entry under the same key, kept until "outcome unknown" ends in memory (a save or a successful read), so a reload whose first read fails still says the earlier outcome is unknown. *State audit (review round 4).* Kept across a page reload with the in-memory lifecycle: the frozen PATCH, its typed values, and "outcome unknown". Safe to lose: the draft, loading and the history revision (re-read on mount); `saving` (the PATCH was written frozen before it left, so a reload mid-request restores it frozen); a pending discard (the frozen entry stays until its read succeeds, as in memory); the reload-only lock (its only action is a fresh read, which is exactly what the page reload performs; the unknown outcome behind it is kept as `unsure`); the 403 lock (the API enforces the permission on every call and the next 403 locks again); typed values that are not frozen, field problems and notices (nothing was sent, so no outcome is unknown; unsaved typing ends with the page, as D12f says). A table-driven unit test replays every `SAVE_OUTCOMES` row for a first attempt and a retry through a simulated reload. An entry is never read under another session: entries of any other session are removed when the section mounts, every entry is removed when the page is signed out, and a malformed entry is dropped. While an earlier save's outcome is unknown (a frozen PATCH, or a retried one answered 409), no message says the data is unchanged: the 403 lock, a failed read, the first-read error and the not-editable notice say instead that the earlier save may or may not have been stored. A resent PATCH answered with any 409 (VERSION_CONFLICT, SHIPMENT_NOT_EDITABLE or any other code) may mean the first attempt landed and another change followed, so the form stays locked and only a fresh reload (typed values replaced, nothing merged) is offered; a later save can then never write the earlier value back over the other save, and after that reload a non-DRAFT status shows the read-only not-editable state. Every answer class is decided for a first attempt and for a retry in one table (`save-outcome.ts` `SAVE_OUTCOMES`): 2xx version+1 of the same draft saves; 2xx otherwise, 401, 403, 404, 5xx and no answer keep the PATCH frozen; 400 settles; a first-attempt 409 VERSION_CONFLICT or other code settles with the merge reload; SHIPMENT_NOT_EDITABLE, and any 409 to a retry, lock to a fresh reload. (f) *Session.* The editor is remounted per token, so typed values, the frozen PATCH and the 403 lock never cross sessions; nothing is kept in module memory, and the frozen PATCH kept for a page reload (e) is bound to the token that sent it. A 401 signs out only if the stored token is still the one that got it, and the sign-in link calls `logout()` before navigating. (g) *Decoding.* The draft and version list are decoded as closed schemas (exact keys, the asked id, safe integers, strict RFC 3339 (`date-time.ts`: a real calendar date, year 0000-9999, second below 60, offset at most 23:59), `meta.correlation_id` required; versions strictly newest first, within the page and not above `current_version`); anything else is `unavailable`. Server messages are never shown, only a lookup code and known field names. (h) *History.* Saved versions show 20 per page, newest first, re-read after every save or reload; a timestamp is formatted only through the strict parser and reads "Không rõ thời gian" if it cannot be shown, so rendering never throws. (i) *Evidence of AC-SHP-01-09 (round 1, 2026-12-03).* No CI job runs the web against a live API (`.github/workflows` has none; `e2e/live/playwright.config.ts` is run by hand only), and Slice B adds no infrastructure. AC-09 evidence is therefore the A1/A2a HTTP + PostgreSQL supertests as the live-API half (save, 409 VERSION_CONFLICT with `current_version`, history) plus browser journeys over stubs where every stubbed answer is checked against the OpenAPI response schema of its operation and status before it is served (`e2e/openapi-response.ts`, also unit-tested with negative cases), as FEAT-CAR-06 B decided for its journey.

## Author boundary and scope

In scope (A1): `POST /api/v1/shipment-drafts`, `GET /api/v1/shipment-drafts/{id}` and `PATCH /api/v1/shipment-drafts/{id}`, the migration, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests. In scope (A2a): `GET /api/v1/shipment-drafts/{id}/versions`, the draft path guard, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests. In scope (B): the SCR-SHIP-01 draft section at `/shipment-drafts/{id}` (D12), decoder and form unit tests and stubbed-transport browser interactions. Out of scope: discard and the per-order draft list (A2b) and their screen controls, carrier/quote selection and requote (BR-SHP-02), the create command (`DRAFT → CREATING`), outbox events, and the remaining SCR-SHIP-01 panels.

## Business rules and edge cases

- Tenant comes from the session only; the source order must belong to the same shop.
- Every invalid field is reported in one 400 response and nothing is stored.
- A PATCH must change at least one content field; unknown fields are rejected.
- Audit rows hold the draft id, order id, version and changed field names, never the note text.

## API, event and data impact

New `createShipmentDraft`, `getShipmentDraft`, `updateShipmentDraft` and (A2a) `listShipmentDraftVersions`. Migration `20261202180000_feat_shp_01_shipment_drafts` adds two tables with explicit CHECKs, a partial unique index and an immutability trigger; existing tables are untouched. No outbox event in A1.

## WHERE (key files)

- `apps/api/src/shipment-drafts/shipment-drafts.controller.ts:35` — routes, SessionGuard + PermissionsGuard, `shipment:create_update`; `:53` create, `:66` read, `:73` update.
- `apps/api/src/shipment-drafts/shipment-draft-input.ts:100` — closed create input; `:112` update input; `:124` merge with the order and required fields.
- `apps/api/src/shipment-drafts/shipment-drafts.service.ts:62` — keyed create, replay and one P2002 retry; `:151` read; `:165` versioned update with the conditional claim at `:182`.
- `apps/api/src/shipment-drafts/shipment-draft-access.ts:36` — locked permission and scopes; `:51` read/write access from the order origin.
- `apps/api/src/shipment-drafts/shipment-draft-body-parser.ts:45` and `apps/api/src/shipment-drafts/shipment-draft-error.filter.ts:25` — envelope for every failure.
- `prisma/schema.prisma:895` — `ShipmentDraft` and `ShipmentDraftVersion`; `prisma/migrations/20261202180000_feat_shp_01_shipment_drafts/migration.sql:58` open-draft index, `:74` immutability trigger.
- `docs/product-spec/contracts/openapi.yaml:2793` — `/shipment-drafts` paths; `:5421` `ShipmentDraft*` schemas.
- A2a: `apps/api/src/shipment-drafts/shipment-drafts.controller.ts:75` — versions route; `apps/api/src/shipment-drafts/shipment-draft-history.service.ts:29` — one snapshot: permission, paging, read scope, page and count; `apps/api/src/shipment-drafts/shipment-draft-history.ts:22` paging, `:57` version view with the money guard; `apps/api/src/shipment-drafts/shipment-draft-path-guard.ts:27` undecodable id rewrite, registered at `apps/api/src/body-parsers.ts:32`; `docs/product-spec/contracts/openapi.yaml:3402` path, `:6707` `ShipmentDraftVersion` and its list response.

- B: `apps/web/src/features/shipment-drafts/draft-api.ts` closed draft and version decoding, status-first `call`; `apps/web/src/features/shipment-drafts/draft-form.ts` validated diff PATCH (`buildPatch`); `apps/web/src/features/shipment-drafts/useDraftEditor.ts` 409 merge of untouched fields (`merged`) and the frozen save (`send`); `apps/web/src/features/shipment-drafts/DraftSection.tsx` screen states; `apps/web/src/features/shipment-drafts/DraftOutcome.tsx` save outcome, frozen retry/discard and reload-only 409; `apps/web/src/features/shipment-drafts/date-time.ts` strict RFC 3339 and safe formatting; `apps/web/src/features/shipment-drafts/DraftVersions.tsx` history; `apps/web/src/features/shipment-drafts/ShipmentDraftPage.tsx` per-session mount and 401 sign-out.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SHP-01-01 | A1. An order operator creates a draft from an in-scope source order with a key, then reads it. | 201 then 200 return status DRAFT, version 1, the order id and the parcel, COD, declared value, payer and note copied from the order as integer VND. | integration, HTTP + PostgreSQL |
| AC-SHP-01-02 | A1. The create is repeated with the same key and body, the key is reused with another body, and a new key targets the same order. | The repeat returns the same draft and one row exists; the changed body gets 409 IDEMPOTENCY_CONFLICT; the new key gets 409 SHIPMENT_DRAFT_EXISTS. A missing key is 400. | integration, HTTP + PostgreSQL |
| AC-SHP-01-03 | A1. Two edits start from version 1; one saves, the other then saves with version 1. | The first returns version 2 with the new values; the stale edit gets 409 VERSION_CONFLICT with current_version 2. Version 1 is kept unchanged and cannot be updated. | integration, HTTP + PostgreSQL |
| AC-SHP-01-04 | A1. Inputs carry an unknown field, fractional COD, partial dimensions, a bad payer, an empty note, an empty PATCH, or a legacy order missing weight. | 400 VALIDATION_ERROR lists every invalid field and nothing is stored. | unit + integration |
| AC-SHP-01-05 | A1. Shop B creates a draft on shop A's order and reads and edits shop A's draft. | Each returns 404 RESOURCE_NOT_FOUND with correlation ID; shop A's draft is unchanged. | integration, HTTP + PostgreSQL |
| AC-SHP-01-06 | A1. No session; a role without shipment:create_update; a user scoped to W1 acts on a W2 order. | 401, then 403. The W1-scoped user gets 404 for the W2 order and draft, and succeeds on W1. | unit + integration |
| AC-SHP-01-07 | A1. Malformed JSON and an oversized body reach the draft routes. | 400 and 413 in the canonical envelope with meta.correlation_id. | integration, HTTP |
| AC-SHP-01-08 | A2a. An operator lists a draft's versions; A2b. discards a draft. | Versions come back newest first with actor and time, paged, under the draft read rule (one 404 otherwise); a discarded draft cannot be edited and frees the order for a new draft (A2b). | unit + integration, HTTP + PostgreSQL |
| AC-SHP-01-09 | B. An operator opens SCR-SHIP-01 for a draft and saves. | The form saves through the API, shows the new version, and on 409 offers reload without losing typed values. | e2e, browser over contract-checked stubs + HTTP + PostgreSQL API (D12i) |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 (this branch) | Create, read and versioned update of one draft. AC-01 to AC-07. |
| A2a (this branch) | Version history of one draft, newest first and paged; draft path guard. AC-08 (history), D11. |
| A2b | Discard and the per-order draft list, after FEAT-SHP-02's status states land. AC-08 (discard). |
| B | SCR-SHIP-01 draft section wired to A1–A2. AC-09. |
| Later | Carrier/quote on the draft and requote (BR-SHP-02) with FEAT-QTE-01; `DRAFT → CREATING` with FEAT-SHP-02. |

- [x] T01 Plan, decisions D1–D10, register and traceability rows.
- [x] T02 A1 tests per AC; causal RED on the unit tests.
- [x] T03 A1 implementation, migration and contracts.
- [ ] T04 Isolated PostgreSQL run of the supertest (controller gate), cross-family review.
- [x] T05 A2a: record D11, write the history unit spec (causal RED observed) and the HTTP + PostgreSQL spec, implement the route, service and path guard.
- [ ] T06 A2a: run the history supertest in CI; cross-family review of the exact head.
- [x] T07 B: record D12, implement the draft section, decoder/form unit tests and stubbed-transport interactions (causal RED observed).
- [ ] T08 B: CI on the exact head; cross-family review.
- [x] T09 B review round 1 (Codex, `176353fc`): CHANGES_REQUIRED, 1 P0 + 3 P1. Fixed: 409 merge compares by value with the PATCH's own rule (D12d); the frozen PATCH survives reloads, discard is explicit and a retried save answered 409 only reloads fresh (D12e); strict RFC 3339 with offset bounds and a renderer that never throws (D12g, h); AC-09 evidence decided as live API supertests plus contract-checked browser stubs (D12i).
- [x] T10 B review round 2 (Codex, `fef8fdb7`): CHANGES_REQUIRED, 1 P1. A retried frozen PATCH answered 409 SHIPMENT_NOT_EDITABLE cleared the PATCH and re-enabled editing against the stale DRAFT snapshot. Fixed: one exhaustive outcome table by answer class for first attempt and retry; any 409 to a retry, and SHIPMENT_NOT_EDITABLE always, lock to a fresh reload (D12e).
- [x] T11 B review round 3 (Codex, `96d805e0`): CHANGES_REQUIRED, 2 P1. A page reload dropped the frozen PATCH (the editor started with nothing frozen) and loaded an editable form; a 403 to a retried unknown save said "Dữ liệu chưa thay đổi". Fixed: the frozen PATCH and typed values are kept in sessionStorage per session and draft and restored frozen on reload until a save, a settled answer or a successful discard read (D12e); every message shown while an earlier save's outcome is unknown says so instead of "unchanged" (403 lock, failed read, first-read error, not-editable notice).
- [x] T12 B review round 4 (Codex, `148730e7`): CHANGES_REQUIRED, 3 P1. A refused sessionStorage write still sent the PATCH, so its unknown outcome could be lost on reload; "outcome unknown" after a retry answered 409 was not kept, so a reload whose first read failed said "Dữ liệu chưa thay đổi"; the stored-PATCH decoder accepted a partial dimensions triple. Fixed: the PATCH is sent only after its frozen entry is written, otherwise an alert and nothing leaves; an `unsure` entry keeps "outcome unknown" until a save or successful read; the decoder accepts only a PATCH the editor's own builder makes from the kept values (D12c, e); state audit recorded in D12e with a reload test for every answer row.
- [ ] T13 B review round 5: pending.

## Constitution check

- [x] Tenant from session on every query; empty scope denies; cross-tenant negative test per endpoint.
- [x] Integer VND only; no float money.
- [x] No PII in the draft or its audit.
- [x] Additive migration; existing rows and consumers unchanged.

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/shipment-drafts/shipment-drafts.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/shipment-drafts/shipment-drafts.supertest.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/shipment-drafts/shipment-draft-history.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/shipment-drafts/shipment-draft-history.supertest.spec.ts
```

| AC | Test | Observed |
|---|---|---|
| AC-SHP-01-04, 06, 07 | `apps/api/src/shipment-drafts/shipment-drafts.unit.spec.ts` | RED (Claude, 2026-12-02): with NFC normalisation removed, the missing-payer check disabled and the tenant-wide write exclusion dropped, 1 pass / 3 fail. GREEN: 4 pass / 0 fail. |
| AC-SHP-01-01, 02, 03, 05, 06, 07 | `apps/api/src/shipment-drafts/shipment-drafts.supertest.spec.ts` | Written, not run by the author (no local database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |
| AC-SHP-01-08 (A2a) | `apps/api/src/shipment-drafts/shipment-draft-history.unit.spec.ts` | RED (Claude, 2026-12-03): with versions sorted oldest first, paging read before permission, the COD range guard removed and the path guard disabled, 1 pass / 4 fail. GREEN: 5 pass / 0 fail. |
| AC-SHP-01-08 (A2a) | `apps/api/src/shipment-drafts/shipment-draft-history.supertest.spec.ts` | Written and type-checked, not run by the author (no local database by rule); runs in CI from `apps/api/test-manifest/435-shipment-draft-versions.txt`. |

Slice B (AC-SHP-01-09), from `apps/web`:

```text
pnpm exec tsx src/tests/shipment-draft.test.ts
pnpm exec tsx src/tests/shipment-draft-contract.test.ts
pnpm exec tsx src/tests/shipment-draft-save-outcome.test.ts
pnpm exec tsx src/tests/shipment-draft-frozen-store.test.ts
pnpm exec playwright test -c playwright.interactions.config.ts e2e/shipment-draft.interactions.spec.ts e2e/shipment-draft-recovery.interactions.spec.ts --workers=1
```

| AC | Test | Observed |
|---|---|---|
| AC-SHP-01-09 | `apps/web/src/tests/shipment-draft.test.ts` | RED (Claude, 2026-12-03): with the newest-first check removed from the version decoder, 4 pass / 1 fail. GREEN: 5 pass / 0 fail. |
| AC-SHP-01-09 | `apps/web/e2e/shipment-draft.interactions.spec.ts` | RED (Claude, 2026-12-03): with the 409 reload keeping every typed field instead of merging untouched ones, 5 passed / 1 failed. GREEN: 6 passed, 0 failed, 0 skipped (stubbed transport, real component bundle, axe clean). |
| AC-SHP-01-09 (review round 1) | `apps/web/src/tests/shipment-draft.test.ts` | RED (Claude, 2026-12-03): with the offset bound removed from the date-time parser and "changed" decided by raw text, 4 pass / 3 fail. GREEN: 7 pass / 0 fail. |
| AC-SHP-01-09 (D12i) | `apps/web/src/tests/shipment-draft-contract.test.ts` | Every stub shape the journeys serve matches its OpenAPI response; RED with the offset bound removed (a `+99:00` timestamp passes the contract check), 1 pass / 1 fail. GREEN: 2 pass / 0 fail. |
| AC-SHP-01-09 (review round 1) | `apps/web/e2e/shipment-draft-recovery.interactions.spec.ts` with `shipment-draft.interactions.spec.ts` | 409 merge by value (`0250000` is not a change), a frozen save surviving a failed discard, a retried save answered 409 offering only a fresh reload; every served stub checked against OpenAPI. GREEN: 9 passed, 0 failed, 0 skipped (one run, `--workers=1`). |
| AC-SHP-01-09 (review round 2) | `apps/web/src/tests/shipment-draft-save-outcome.test.ts` | Every PATCH answer class (2xx matching, 2xx not version+1, 2xx undecodable, 400, 409 VERSION_CONFLICT / SHIPMENT_NOT_EDITABLE / other code / unreadable body, 401, 403, 404, 500, 503, no answer) through the real decoder, first attempt and retry. RED (Claude, 2026-12-03): with the previous outcome logic, 26 pass / 2 fail (SHIPMENT_NOT_EDITABLE first attempt and retry left the form editable). GREEN: 28 pass / 0 fail. |
| AC-SHP-01-09 (review round 3) | `apps/web/src/tests/shipment-draft-frozen-store.test.ts` with `shipment-draft-save-outcome.test.ts` | The stored frozen save reads back exactly for its session and draft only, the token is never stored, another sign-in and sign-out drop entries, 14 malformed entries are dropped; every answer class sets "outcome unknown" (frozen, or a retry answered 409). RED (Claude, 2026-12-03): with "outcome unknown" never set, save-outcome 8 pass / 20 fail. GREEN: 28 pass / 0 fail; frozen store 3 pass / 0 fail. |
| AC-SHP-01-09 (review round 3) | `apps/web/e2e/shipment-draft-recovery.interactions.spec.ts` | A timed-out PATCH survives `page.reload()`: the form is frozen with the typed values and the retry sends the identical body; a failed first read after the reload keeps it frozen and only a discard ends it; a 403 to a retried unknown save says the earlier outcome is unknown, never "Dữ liệu chưa thay đổi". RED (Claude, 2026-12-03): with the round 2 editor, 4 passed / 3 failed. GREEN: recovery and draft interactions 13 passed, 0 failed, 0 skipped (one run, `--workers=1`). |
| AC-SHP-01-09 (review round 4) | `apps/web/src/tests/shipment-draft-frozen-store.test.ts` with `shipment-draft-save-outcome.test.ts` | A refused write reports failure; 21 malformed entries (incl. a partial dimensions triple, a field that differs from the kept values, unparseable values) are dropped; every `SAVE_OUTCOMES` row, first attempt and retry, through a simulated reload keeps the frozen PATCH, its values and "outcome unknown", and after the first read equals what the pre-reload editor allows next. RED (Claude, 2026-12-03): with "outcome unknown" not stored, 57 pass / 4 fail (the four retry-409 rows); with the decoder not using `isPatchOf`, 60 pass / 1 fail; with a refused write reported as written, 60 pass / 1 fail. GREEN: 61 pass / 0 fail. |
| AC-SHP-01-09 (review round 4) | `apps/web/e2e/shipment-draft-recovery.interactions.spec.ts` | With `sessionStorage.setItem` throwing, Save sends no PATCH and shows the not-prepared alert with the form still editable; a retry answered 409 then a reload whose first read fails says the earlier outcome is unknown, and the successful retry read clears the stored entry. GREEN: 9 passed, 0 failed, 0 skipped (one run, `--workers=1`). |
| AC-SHP-01-09 (review round 2) | `apps/web/e2e/shipment-draft-recovery.interactions.spec.ts` | A retried unknown save answered 409 SHIPMENT_NOT_EDITABLE keeps the form read-only with no Save or retry, only "Tải lại bản nháp", which then shows the CREATING draft read-only. GREEN: 4 passed, 0 failed, 0 skipped (one run, `--workers=1`). |

## Verification commands

```sh
pnpm.cmd exec prisma generate
pnpm.cmd contract:generate
pnpm.cmd contract:check
pnpm.cmd format:check
pnpm.cmd lint
pnpm.cmd typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SHP-01 --file docs/product-spec/work-items/FEAT-SHP-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
BASE_SHA=$(git merge-base HEAD origin/main) "/c/Program Files/Git/bin/bash.exe" tools/openspec-check/run.sh
git diff --check origin/main...HEAD
```

## Residual limitations

Version history ships in A2a and its screen in B; discard and the per-order draft list wait for A2b (D11). The B screen is reached by URL only until a shipment or order list links to drafts, and unsaved typed values end with the session (D12f). B browser evidence uses stubbed transport whose every answer is checked against the OpenAPI responses; the live-API half is the A1/A2a supertests (D12i). A browser run against the live stack waits for a CI job that starts one. The history read, like the A1 detail read, takes the actor row lock through `authorize`. A draft does not yet hold a carrier or quote, and edits do not trigger a requote until quotes exist (BR-SHP-02). `shipment_drafts` is merchant-scoped in every query but not yet under the orders RLS policy.
