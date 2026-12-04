# FEAT-SHP-04 — An operator links a waybill booked in the carrier portal or by hand to its shipment

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SHP-04` |
| Feature ID | `FEAT-SHP-04` |
| Status | `IN_PROGRESS` |
| Delivery order | 55, S04, Shipment, pickup and labels |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged `FEAT-SHP-01` A1 shipment drafts, `FEAT-AVL-02` A1 account selection rule, `FEAT-CAR-02` carrier accounts, `FEAT-RBAC-01`/`FEAT-RBAC-02` permissions and scopes and the legacy `shipments` table read by `FEAT-TRK-04`. Does not depend on the unmerged `FEAT-SHP-02` branch (D2). |
| Assigned author | `CLAUDE` (A1; Slice B 2026-12-04, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A wrong link attaches another parcel's waybill (tracking, COD) to the order, or books a second shipment for one order. |
| Allowed paths | `apps/api/src/shipment-waybill-link/**`, `apps/api/src/shipment-drafts/shipment-draft-access.ts`, `apps/api/src/shipment-drafts/shipment-draft-body-parser.ts`, `apps/api/src/shipment-drafts/shipment-drafts.service.ts`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/715-shipment-waybill-link.txt`, `prisma/schema.prisma`, `prisma/migrations/20261204004000_feat_shp_04_waybill_links/**`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and its TRACEABILITY row. Slice B: `apps/web/src/features/waybill-link/**`, `apps/web/src/app/shipment-drafts/[id]/waybill-link/page.tsx`, `apps/web/src/features/shipment-drafts/ShipmentDraftPage.tsx` (entry link only), `apps/web/src/tests/waybill-link*.test.ts`, `apps/web/e2e/waybill-link*.ts`. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-shp-04-a1` (A1, merged #805); `feat/feat-shp-04-b` (Slice B) |
| Pull Request | A1 #805 (merged). Slice B pending, proposed title `[FEAT-SHP-04] Slice B: link a portal or manual waybill to a shipment draft from SCR-SHIP-01`. |

## Business outcome

Shops often book a parcel directly in a carrier's portal, by phone or at the counter. The operator enters that waybill on the shipment draft in Ship Dễ: the draft becomes a created shipment carrying the waybill, so tracking, COD and reconciliation work as for an API-created shipment, and the audit trail shows who linked which waybill from which account and source. A retry never links twice, a waybill already used in the shop is refused, and a stale draft is not linked. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [Data dictionary](../docs/04-data/DATA-DICTIONARY.md#shipment)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SHP-04: manual waybill link, for carrier portal/manual creation, with audit. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md#shipment) | `Shipment.waybill` is set after a successful create or a manual link; the normalised waybill is unique. |
| [State machines](../docs/02-business/STATE-MACHINES.md#shipment) | Shipment `DRAFT → … → CREATED`. A manual link reaches `CREATED` without a carrier call (D2). |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md#shipment-commands) | BR-SHP-01: edits constrained by status; a created shipment's draft is not editable. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Create/update shipment" (`shipment:create_update`). |
| [Implementation inventory](../evidence/CURRENT-IMPLEMENTATION-INVENTORY.md) | The old web modal had a tracking code field with no audit trail; this slice adds the audited API. |

## Preconditions and dependencies

`shipment_drafts` (FEAT-SHP-01) holds the draft, its order and current version. `shipments` requires a carrier account and tracking code and is unique on `(merchant_id, tracking_code)`; FEAT-TRK-04 reads it under the order scope rule from its `branch_id`/`warehouse_id`. FEAT-AVL-02 offers `MANUAL_CARRIER` as a recovery action; this slice is its API.

## Decisions and clarification markers

Decided by Claude under the Operator's standing authorization (2026-12-01); the Operator may override.

1. **D1 — Link on the draft.** `POST /api/v1/shipment-drafts/{id}/waybill-link` with `version`, `carrier_account_id`, `waybill_code` and `source`. The "existing shipment" is the FEAT-SHP-01 draft: a `shipments` row always has a waybill, so nothing else can receive one. A new `shipment_waybill_links` row (one per draft, one per shipment) keeps the lineage: draft and version, shipment, account, waybill, source, actor and time.
2. **D2 — States.** The draft moves `DRAFT → CREATED`. The migration's status list, column width and open-order index are exactly FEAT-SHP-02's pending create migration (all ST-SHIPMENT create states; the index frees an order only after `CREATE_FAILED`), so either merge order leaves one schema. The draft service takes FEAT-SHP-02's identical hunks: an open draft is any status except `CREATE_FAILED`, PATCH of a non-draft is 409 `SHIPMENT_NOT_EDITABLE`, and GET reports the stored status. A linked draft therefore keeps its order: no second draft and no second shipment for it.
3. **D3 — Source.** `CARRIER_PORTAL` (booked in the carrier's portal) or `MANUAL` (phone, counter, paper). No free-text reason is taken, so no client text reaches the audit row.
4. **D4 — Account.** The account must be usable by the actor exactly as FEAT-AVL-02 lists it: in the shop, inside the user's carrier account grants (`accountScope`), bound to no warehouse or to the order's sender warehouse. Its connection status is not checked, since no carrier call is made. Anything else is one 400 `ACCOUNT_NOT_USABLE` that does not reveal whether the id exists. The waybill is letters, digits, `.`, `_`, `-`, 1–64 characters, type-checked before the pattern, not trimmed and stored upper-case (the `shipments.tracking_code` form).
5. **D5 — One snapshot, one winner.** Everything runs in one RepeatableRead transaction (`inScopeSnapshot`): `lockAndAuthorizeActor` (write endpoint), order write scope, account grant, prior link, status, version, waybill uniqueness, the conditional claim `(id, merchant_id, version, status='DRAFT') → CREATED`, the shipment row, the link row and the audit row. Two concurrent links of one draft: the second's claim fails serialisation and the snapshot is retried, then sees the link. Two drafts with one waybill: the second insert raises P2002, the request is retried once and answers 409 `WAYBILL_ALREADY_LINKED`.
6. **D6 — Shipment content.** The shipment takes the order's stored branch and warehouse (so it stays under exactly the order scope rule), order code, the account's carrier, and the weight, dimensions and COD of the linked draft version. `quoted_fee` stays 0 and `current_status` starts at the legacy enum's pre-pickup `DRAFT`; tracking events move it.
7. **D7 — Transport.** The route sits under the FEAT-SHP-01 body reader (16 KiB, JSON only, canonical 400/413). For this route only the reader also refuses a repeated key (`DUPLICATE_KEY`) and a fraction or exponent literal that parses to an integer (`NON_INTEGER_NUMBER`). A path guard turns an undecodable id (`%FF`) into a fixed unknown id, so guards answer 401/403 first and the service its canonical 404. Responses are `private, no-store` without ETag; errors use the FEAT-SHP-01 filter.
8. **D8 — Audit.** One `SHIPMENT_WAYBILL_LINK` row per link (entity `Shipment`) with draft, order, version, account, carrier, the validated waybill code and source; the correlation id only when it is a UUID. A replay writes nothing. No parcel note or recipient data.
9. **D9 — Replay and conflicts.** The same `version`, account, waybill and source on a linked draft returns the link with 200; any other link of a linked draft is 409 `SHIPMENT_ALREADY_LINKED`; a draft in another non-draft state is 409 `SHIPMENT_NOT_EDITABLE`; a stale version is 409 `VERSION_CONFLICT` with `current_version`; a waybill already on a shipment of the shop is 409 `WAYBILL_ALREADY_LINKED`. Foreign, missing, out-of-read-scope and malformed ids are one 404; read-only scope is 403 `SCOPE_FORBIDDEN`.

10. **D10 — Slice B screen (SCR-SHIP-01).** Decided by Claude 2026-12-04 under the same authorization.
    a. Route `/shipment-drafts/{id}/waybill-link`, opened from the draft page (`/shipment-drafts/{id}`) by a "Liên kết vận đơn" link shown on every read of the draft; the API decides who may link.
    b. One load reads the draft (`getShipmentDraft`, FEAT-SHP-01 decoder) for its version and status and the recovery plan (`getShipmentDraftRecovery`, FEAT-AVL-02 decoder) for the account choices: its `accounts` are exactly the accounts D4 accepts (the user's grants, bound to no warehouse or the sender warehouse). A draft that is not `DRAFT` shows a read-only notice and no form. No account offered: the form is replaced by a link to carrier settings.
    c. The browser checks what the API checks before sending (waybill pattern, account chosen, source chosen) and shows every field error at once; the waybill is sent exactly as typed (the API upper-cases it). A 400 marks the fields the API names, `ACCOUNT_NOT_USABLE` on the account.
    d. While a link is sent the inputs and the button are disabled (pending). An answer that is not a decodable 200/201 link of this draft with the sent waybill, or no answer, or a 5xx, leaves the outcome unknown: the inputs stay frozen and only "Thử lại" resends the exact same body, which the API's D9 replay answers 200 if the first one was stored. The API checks permission, scope and the account before that replay, so a resend answered 400, 401, 403 or 404 keeps the earlier outcome unknown and says so; only a link or a 409 settles it. Nothing is kept across a page reload: the reloaded draft's status shows whether the link was stored.
    e. 201/200 show the shipment: waybill, carrier, source, version and time, with a link to its journey (`/shipments/{id}/tracking`). 409 `VERSION_CONFLICT` reloads the draft and keeps the typed values for a resend against the new version; `WAYBILL_ALREADY_LINKED` is a waybill field error; `SHIPMENT_ALREADY_LINKED` and `SHIPMENT_NOT_EDITABLE` end the form with a link back to the draft. 403 locks the form (no resend), 404 says the draft is not in scope. A 401 signs out only when it answered the stored session, then the sign-in prompt shows. Server message text is never displayed; the lookup code is.
    f. AC-06 evidence is a stubbed Playwright interaction suite (`*.interactions.spec.ts`, not run locally by rule) and bun unit tests of the request/decoder and validation; the live half is the A1 supertest.

## Author boundary and scope

In scope (A1): the link route, migration, OpenAPI and contracts, the draft status hunks of D2, unit and HTTP + PostgreSQL tests. Out of scope: unlinking or correcting a link, a link on a shipment created by FEAT-SHP-02, waybill verification at the carrier, the fee of a manual shipment, and the web screen (Slice B). Slice B (D10) adds only the SCR-SHIP-01 link form over the A1 API; no API, schema or contract change.

## Business rules and edge cases

- Tenant comes from the session only; the draft, order and account must belong to the same shop.
- Every invalid field is reported in one 400 response and nothing is stored.
- A waybill is unique per shop across all carriers (the existing `shipments` constraint).

## API, event and data impact

New `linkShipmentWaybill`; `ShipmentDraft.status` lists the ST-SHIPMENT create states. Migration `20261204004000_feat_shp_04_waybill_links` widens `shipment_drafts.status`, replaces its CHECK and open-order index (D2) and adds `shipment_waybill_links` with explicit CHECKs and composite foreign keys. No outbox event in A1.

## WHERE (key files)

- `apps/api/src/shipment-waybill-link/waybill-link.controller.ts:38` — route, guards, shop session check.
- `apps/api/src/shipment-waybill-link/waybill-link.service.ts:72` — one P2002 retry; `:97` snapshot; `:152` conditional claim; `:230` usable account (D4).
- `apps/api/src/shipment-waybill-link/waybill-link-input.ts:37` — closed input (D3, D4).
- `apps/api/src/shipment-waybill-link/waybill-link-transport.ts:27` — `%FF` path guard; `:52` strict JSON check (D7).
- `apps/web/src/features/waybill-link/outcome.ts` — what each answer means, first send and resend (D10d, e).
- `apps/web/src/features/waybill-link/WaybillLinkForm.tsx` — form states; `useLinkContext.ts` — draft and accounts read (D10b).
- `prisma/migrations/20261204004000_feat_shp_04_waybill_links/migration.sql:11` — open-order index (D2); `:13` link table (D1).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SHP-04-01 | A1. An operator links a portal waybill to a current draft. | 201; the draft reads CREATED; a shipment with the upper-case waybill, the order, account and COD exists; one audit row names actor, account, waybill and source, never note text or a non-UUID correlation id. | unit + integration, HTTP + PostgreSQL |
| AC-SHP-04-02 | A1. The same link is repeated; another waybill, a stale version or a waybill already used is sent. | Repeat 200 with one link; 409 SHIPMENT_ALREADY_LINKED, VERSION_CONFLICT with current_version, WAYBILL_ALREADY_LINKED; the order gets no second draft. | unit + integration |
| AC-SHP-04-03 | A1. Invalid fields, a repeated key, a rounded number literal or a `%FF` id. | 400 listing every field / DUPLICATE_KEY / NON_INTEGER_NUMBER; canonical 404 for `%FF`; nothing stored. | unit + integration |
| AC-SHP-04-04 | A1. Shop B links shop A's draft, or uses an account outside its shop or grants. | 404 for the draft; 400 ACCOUNT_NOT_USABLE for the account; nothing written. | unit + integration |
| AC-SHP-04-05 | A1. No session; a role without shipment:create_update. | 401, then 403. | integration |
| AC-SHP-04-06 | B. SCR-SHIP-01 offers "link waybill" on a draft. | The form links through the API and shows the shipment; invalid input, pending, 409 conflicts, 403, 401 and a lost answer each have their state, and a retry resends the same link. | unit (bun) + stubbed browser interaction suite (D10f) |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 (this branch) | Link route, AC-01 to AC-05. |
| B (`feat/feat-shp-04-b`) | SCR-SHIP-01 link form, D10. AC-06. |

- [x] T01 Plan, decisions D1–D9, register and traceability rows.
- [x] T02 A1 tests per AC; causal RED on the unit tests.
- [x] T03 A1 implementation, migration and contracts.
- [ ] T04 Isolated PostgreSQL run of the supertest (controller gate), cross-family review.
- [x] T05 Slice B plan, decision D10, register and traceability rows.
- [ ] T06 Slice B link form, unit tests and interaction suite; independent review.

## Constitution check

- [x] Tenant from session on every query; empty scope denies; cross-tenant negative test.
- [x] Integer VND only (COD copied as BIGINT from the draft version).
- [x] No PII or client free text in the audit row.
- [x] Migration changes only `shipment_drafts` status rules (superset of existing rows) and adds a table.

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/shipment-waybill-link/waybill-link.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/shipment-waybill-link/waybill-link.supertest.spec.ts
```

| AC | Test | Observed |
|---|---|---|
| AC-SHP-04-01…04 | `apps/api/src/shipment-waybill-link/waybill-link.unit.spec.ts` | RED (Claude, 2026-12-03): with the UUID-only audit correlation, the upper-casing, the duplicate-key check and the version check removed, 3 pass / 6 fail. GREEN: 9 pass / 0 fail. |
| AC-SHP-04-06 | `apps/web/src/tests/waybill-link.test.ts` | RED (Claude, 2026-12-04): with every resend answer treated as settling and the sent-waybill check removed from the decoder, 2 pass / 3 fail. GREEN: 5 pass / 0 fail (`bun test ./src/tests/waybill-link.test.ts` in apps/web). |
| AC-SHP-04-06 | `apps/web/e2e/waybill-link.interactions.spec.ts` | Written, type-checked and its bundle built with bun; not run locally (no Playwright by rule). CI runs it with `test:interactions`. |
| AC-SHP-04-01…05 | `apps/api/src/shipment-waybill-link/waybill-link.supertest.spec.ts` | Written and type-checked, not run by the author (no local database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |

## Verification commands

```sh
pnpm.cmd exec prisma generate
pnpm.cmd contract:generate
pnpm.cmd contract:check
pnpm.cmd format:check
pnpm.cmd --filter @shipde/api lint
pnpm.cmd --filter @shipde/api typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SHP-04 --file docs/product-spec/work-items/FEAT-SHP-04.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
git diff --check origin/main...HEAD
```

## Residual limitations

The waybill is not verified with the carrier and a manual shipment has no quoted fee. A link cannot yet be undone or corrected. `shipment_waybill_links.shipment_id` references `shipments(id)` alone (that table has no `(id, merchant_id)` key); the service writes both rows with the session's shop in one transaction. Whichever of FEAT-SHP-02 and this branch merges second resolves the identical schema and draft-service hunks.
