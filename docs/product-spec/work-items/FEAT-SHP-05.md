# FEAT-SHP-05 — An operator updates a created shipment within the carrier's capability and status, and a price-affecting change is requoted instead of keeping the old fee

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SHP-05` |
| Feature ID | `FEAT-SHP-05` |
| Status | `IN_PROGRESS` |
| Delivery order | 56, S04, Shipment, pickup and labels |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged `FEAT-SHP-01` drafts and versions, `FEAT-SHP-02` create commands (status `CREATED`, waybill, carrier account, client reference), `FEAT-CAR-02` carrier accounts, `FEAT-CAR-06` capability registry (`CapabilityRegistry.check`), `FEAT-RBAC-01`/`FEAT-RBAC-02` permissions and scopes. Does not depend on the unmerged `FEAT-QTE-01` or `FEAT-SEL-01`. |
| Assigned author | `CLAUDE` |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. The command changes a booked parcel (weight, COD) at the carrier; a change that moves the fee must never be shown at the old fee, and a timed-out update must not be guessed. |
| Allowed paths | `apps/api/src/shipment-update/**`, `apps/api/src/shipment-create/shipment-create-fixture.test.ts`, `apps/api/src/shipment-drafts/shipment-draft-error.filter.ts`, `apps/api/src/app.module.ts`, `apps/api/test-manifest/1230-shipment-update.txt`, `prisma/schema.prisma`, `prisma/migrations/20261204130000_feat_shp_05_shipment_update/**`, A2: `prisma/migrations/20261206270000_feat_shp_05_a2_update_reconcile/**`, `apps/api/test-manifest/1235-shipment-update-a2.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, B: `apps/web/src/features/shipment-update/**`, `apps/web/src/features/shipment-drafts/ShipmentDraftPage.tsx`, `apps/web/src/tests/shipment-update*.test.ts`, `apps/web/e2e/shipment-update.interactions.spec.ts`, `apps/web/e2e/shipment-update-fixtures.ts`, this Work Item, its register row and its TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-shp-05-b` |
| Pull Request | A1 #890 (merged). A2 #1024 (merged). B pending, proposed title `[FEAT-SHP-05] Slice B: an operator updates a created shipment from its screen, confirms a requote and sees the carrier's outcome`. |

## Business outcome

After the carrier created a shipment, an operator corrects its weight, size, COD, declared value, fee payer or note. The change is sent to the carrier only when the carrier account can update (and update COD, when COD changes) and the shipment is still in a state that allows it. A change that can move the fee is not sent until the operator confirms a requote, and the result either carries the carrier's new fee or marks the shipment as needing a requote; the old fee is never kept silently. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-SHIP-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-ship-01-shipment-detail)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SHP-05: capability/status constrained; requote when price-affecting. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md#shipment-commands) | BR-SHP-01 (update constrained by canonical and carrier status), BR-SHP-02 (price-affecting update triggers requote and requires confirmation), BR-QTE-02 (a changed price-affecting input invalidates quotes). |
| [State machines](../docs/02-business/STATE-MACHINES.md#shipment) | ST-SHIPMENT: `CREATED` is the only state on main before pickup. |
| [Carrier adapter](../docs/05-api-integrations/CARRIER-ADAPTER.md) | `updateShipment(input, idem)`; capability checks precede commands; normalised outcomes. |
| [Capability matrix](../docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md) | Update shipment and Update COD: GHN official/status constrained; GHTK, Viettel Post, J&T partner confirmation required. |
| [Error and idempotency](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | Store tenant, operation, key, request hash, command state and result. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Create/update shipment": `shipment:create_update`. |
| [Screen specifications](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-ship-01-shipment-detail) | SCR-SHIP-01: update allowed fields; requote affected changes. |

## Preconditions and dependencies

FEAT-SHP-02 marks a shipment created by the draft status `CREATED` with a create command holding the waybill and account. No carrier update adapter exists and no account has update evidence from a live call. Quotes (`FEAT-QTE-01`) are not merged, so no fee is stored for a shipment yet.

## Decisions and clarification markers

Decided by Claude under the Operator's standing authorization (2026-12-01); the Operator may override.

1. **D1 — Route.** `POST /api/v1/shipment-drafts/{id}/update` with `Idempotency-Key` (16–128) and the FEAT-SHP-01 PATCH fields (`version` plus at least one content field) and optional `confirm_requote`. A created shipment is still addressed by its draft id because `shipments` is not written until FEAT-SHP-02 A2. Every recorded command state is 200 with the state in the body.
2. **D2 — Content stays versioned.** The new content is the next append-only `shipment_draft_versions` row, written with the command. The draft points at it only when the carrier applied the update; a failed or unknown update keeps the old version current, and the next update takes the next free version number.
3. **D3 — Price-affecting fields.** Weight, the three dimensions, COD, declared value (insurance) and fee payer (who is charged and what the carrier collects) are price-affecting; only the note is not. An unconfirmed price-affecting change is 409 `REQUOTE_REQUIRED` with `price_affecting_fields`, nothing written or sent.
4. **D4 — One update at a time; status.** Only a shipment in `CREATED` whose create command is `CREATED` with a waybill can be updated (`DRAFT` gets `SHIPMENT_NOT_UPDATABLE` with `EDIT_DRAFT`, others `RELOAD_SHIPMENT`). A partial unique index allows one unsettled (`UPDATING`, `UPDATE_OUTCOME_UNKNOWN`) update per shipment; another is 409 `SHIPMENT_UPDATE_IN_PROGRESS`. A P2002 race on key, open update or version row is retried once, then 409.
5. **D5 — Capability and account.** The shipment's own carrier account must still be `ACTIVE` with the `ACTION` profile and granted to the acting user (Owner or `carrier_account_scopes`), else 400 `ACCOUNT_NOT_USABLE`. Before any write the adapter must support update and `CapabilityRegistry.check` must allow `UPDATE`, and `UPDATE_COD` too when COD changes; a refusal is 422 `CARRIER_UNSUPPORTED` or retryable `CARRIER_UNAVAILABLE`.
6. **D6 — Carrier port (confirmation required).** `CARRIER_UPDATE_GATEWAY`; the production binding `UnconfirmedCarrierUpdateGateway` refuses every carrier, so in production every update is 422 until an adapter with confirmed evidence lands. The request is plain frozen data: account, environment, waybill, client reference, changed field names and the full new content.
7. **D7 — Outcome and requote.** One call outside any transaction with the FEAT-SHP-02 20 s deadline; a throw, malformed answer or the deadline is `UPDATE_OUTCOME_UNKNOWN` (`MANUAL_RECONCILIATION`, no automatic retry in A1). The outcome is written by a conditional update on `status = UPDATING`. A success keeps the carrier's fee only for a price-affecting change and only as a safe non-negative integer (`REQUOTED`); otherwise the applied update reads `REQUOTE_REQUIRED` with `next_action: REQUOTE`. An `UPDATING` row older than the 60 s lease reads `MANUAL_RECONCILIATION`.
8. **D8 — Transport and audit.** The FEAT-SHP-01 route-scoped body reader (repeated keys, hidden non-integers, `%FF` → 404) covers the route; a fraction kept by JSON.parse is `NON_INTEGER_NUMBER`. `SHIPMENT_UPDATE_REQUESTED` and `SHIPMENT_UPDATE_OUTCOME` audit rows hold ids, versions, field names, codes and the correlation id only when it is a UUID; never values, the note or the fee. Same key and body replays the stored state without a carrier call; another body is `IDEMPOTENCY_CONFLICT`.

## Author boundary and scope

In scope (A1): the update route, claim/call/record flow, requote rule, capability and account gates, migration, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests. Out of scope: real carrier update adapters, reconciling an unknown update (A2), statuses after `CREATED` (tracking, A2), storing quotes, the web screen.

## Business rules and edge cases

- Tenant comes from the session only; the shipment, its order and its account belong to the same shop.
- A note-only change needs no requote; any other change needs `confirm_requote: true`.
- A carrier update is called at most once per command and never while another update of the shipment is unsettled.

## API, event and data impact

New `updateCreatedShipment`; new `ShipmentUpdateInput`, `ShipmentUpdateCommand(Envelope)`, `ShipmentUpdateConflictError`. Migration `20261204130000_feat_shp_05_shipment_update` adds `shipment_update_commands` with explicit CHECKs (status IN list, versions, field-name list, `price_affecting` consistent with the fields, fee only for an applied price-affecting update, failure code exactly when failed) and the one-open-update partial unique index. No outbox event in A1.

## WHERE (key files)

- `apps/api/src/shipment-update/shipment-update.controller.ts:43` — route, guards, shop session check first.
- `apps/api/src/shipment-update/shipment-update.service.ts:70` — keyed claim and one P2002 retry; `:95` claim snapshot (status, open update, version, `:155` requote, account); `:212` capability gate; `:226` one carrier call and conditional outcome.
- `apps/api/src/shipment-update/shipment-update-policy.ts:13` — price-affecting fields; `:40` input; `:91` result; `:141` view.
- `apps/api/src/shipment-update/carrier-update-gateway.ts:38` — unconfirmed binding; `:65` outcome normalisation.
- `apps/api/src/shipment-drafts/shipment-draft-error.filter.ts:57` — passes `price_affecting_fields` (field names only).
- `prisma/schema.prisma:1111` and `prisma/migrations/20261204130000_feat_shp_05_shipment_update/migration.sql`.
- `docs/product-spec/contracts/openapi.yaml:3461` — route; `:7001` `ShipmentUpdate*` schemas.
- A2: `apps/api/src/shipment-update/shipment-update-stage.ts` (D9 before-pickup gate), `carrier-update-gateway.ts` (D10 lookup port and `normalizeUpdateLookup`), `shipment-update-reconcile.ts` (D11 decision table), `shipment-update-outcome.ts` (shared conditional settle and audit), `shipment-update-reconciler.ts` (D12 timer and sweep), `prisma/migrations/20261206270000_feat_shp_05_a2_update_reconcile/migration.sql`.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SHP-05-01 | A1. A note change on a created shipment; the request repeated; the key reused with another body. | 200 UPDATED, NOT_NEEDED, version 2 current; the repeat returns the same command without a carrier call; 409 IDEMPOTENCY_CONFLICT. | integration, HTTP + PostgreSQL |
| AC-SHP-05-02 | A1. An update of a draft, a stale version and a missing key. | 409 SHIPMENT_NOT_UPDATABLE (EDIT_DRAFT); 409 VERSION_CONFLICT with current_version; 400; no command. | unit + integration |
| AC-SHP-05-03 | A1. A weight change without confirmation, then confirmed with a carrier fee, then a size change without a fee. | 409 REQUOTE_REQUIRED with price_affecting_fields and no carrier call; REQUOTED with fee_vnd; REQUOTE_REQUIRED with next_action REQUOTE. | unit + integration |
| AC-SHP-05-04 | A1. The carrier rejects a COD change. | 200 UPDATE_FAILED with failure_code; the old version stays current; the next update uses the next free version. | unit + integration |
| AC-SHP-05-05 | A1. The carrier does not answer. | 200 UPDATE_OUTCOME_UNKNOWN with MANUAL_RECONCILIATION; another update is 409 SHIPMENT_UPDATE_IN_PROGRESS; content unchanged. | unit + integration |
| AC-SHP-05-06 | A1. No update adapter; a COD change while UPDATE_COD is temporarily unavailable. | 422 CARRIER_UNSUPPORTED; 422 CARRIER_UNAVAILABLE retryable; no carrier call, command or version row. | integration, HTTP + PostgreSQL |
| AC-SHP-05-07 | A1. Shop B updates shop A's shipment; a body with a repeated key; an undecodable id; fractional numbers. | 404 RESOURCE_NOT_FOUND with correlation ID and nothing in either shop; 400 DUPLICATE_KEY; 404; NON_INTEGER_NUMBER. | unit + integration |
| AC-SHP-05-08 | A1. No session; a role without shipment:create_update; a user scoped to another warehouse; a user without the account grant. | 401; 403; 404; 400 ACCOUNT_NOT_USABLE; no command. | integration, HTTP + PostgreSQL |
| AC-SHP-05-09 | A2. An unknown update is reconciled from carrier state; updates follow statuses after CREATED once tracking writes them. | Unknown settled from the carrier; READY_TO_PICK allowed, later states refused. | integration, HTTP + PostgreSQL |
| AC-SHP-05-10 | B. SCR-SHIP-01 edits allowed fields, asks to confirm a requote and shows the result. | The screen freezes the command and key and shows REQUOTE_REQUIRED. | e2e, browser + live API |

## Slice A2 — reconcile unknown updates, statuses after CREATED

Status: MERGED (#1024). Covers AC-SHP-05-09. Decided by Claude under the Operator's standing authorization; the Operator may override.

- **D9 — Statuses after CREATED.** Once FEAT-SHP-02 A2 materialised the `shipments` row (`create_command.shipment_id`), an update also needs the parcel to be before pickup, read exactly as the FEAT-SHP-07 switch reads it (`switchStage`): the stored `current_status`, the status the latest tracking event reports (`currentState`, `EVENT_ORDER`) and a FEAT-PUP-02 `HANDED_OVER` item. ST-SHIPMENT `READY_TO_PICK` (stored `DRAFT` or `PICKING`) is allowed; any later or final status, or a handover, is 409 `SHIPMENT_NOT_UPDATABLE` with `CONTACT_CARRIER`, checked in the claim snapshot before anything is written. A created command without a shipment row keeps the A1 rule.
- **D10 — Carrier lookup port.** `CarrierUpdateGateway` gains `supportsLookup(carrier_code)` and `lookup(request)`: account, environment, waybill and client reference in, the carrier's current parcel content (any of the eight draft fields, plus an optional recomputed fee) out. The answer is normalised once: `FOUND` keeps only well-typed fields (safe non-negative integers, a dimension may be null, a known fee payer, a note string or null), and anything else is `UNKNOWN`. The production binding supports no lookup, so every unknown update waits for a person until an adapter with evidence lands.
- **D11 — Decision table.** For an `UPDATE_OUTCOME_UNKNOWN` command, compared on its changed fields only: carrier shows the new values → `UPDATED` (the new version becomes current if the base is still current; a fee is kept under the A1 rule, else `REQUOTE_REQUIRED`); carrier shows the old values and the update is older than the 5-minute reconcile window → `UPDATE_FAILED` with the new failure code `UPDATE_NOT_APPLIED`; old values inside the window, or an unanswered lookup → kept for the next tick; values matching neither, a missing field, no lookup support or no usable account → `manual_reconciliation` (next action `MANUAL_RECONCILIATION`). An unknown command still waiting for the background lookup reads `REMOTE_RECONCILIATION`. A request-time unknown on a carrier without lookup is marked manual at once.
- **D12 — Background reconciler.** `ShipmentUpdateReconciler` runs in the API process like the FEAT-SHP-02 reconciler: every 60 s, timer unref'd and cleared on destroy, a tick still running skips the next. It picks up to 50 open commands (`UPDATE_OUTCOME_UNKNOWN` not manual, or `UPDATING` past the 60 s lease) oldest first through a new partial index and reconciles each under its own tenant (`runWithTenant`). A stale `UPDATING` is recorded `UPDATE_OUTCOME_UNKNOWN` first. It never sends an update. Every write is the A1 conditional update on the open status and `manual_reconciliation = false`, so a tick racing a late answer changes the state at most once; the `SHIPMENT_UPDATE_OUTCOME` audit row carries `reconciled: true`, `manual_reconciliation` and a null user. One command's failure does not stop the others; only error class names are logged.
- **Migration** `20261206270000_feat_shp_05_a2_update_reconcile`: `manual_reconciliation BOOLEAN NOT NULL DEFAULT false` (only on an unknown command), `UPDATE_NOT_APPLIED` added to the failure-code CHECK, partial index for the sweep.
- **Deferred from A2:** a person settling an update that waits for manual reconciliation (route and screen, with Slice B); carrier update and lookup adapters (still none wired, D6); RLS on `shipment_update_commands`.

## Slice B — the update action on SCR-SHIP-01

Status: IN_PROGRESS on `feat/feat-shp-05-b`. Covers AC-SHP-05-10. Decided by Claude under the Operator's standing authorization; the Operator may override.

- **D13 — Where and what.** A created shipment (draft status `CREATED`) shows an update section under the read-only draft on `/shipment-drafts/{id}`. It edits the eight content fields with the FEAT-SHP-01 form rules (`parseValues`, `buildPatch`), so only the fields that differ from the current version are sent with that `version`. Nothing is offered for any other status; the API still decides (D4, D9).
- **D14 — Requote confirmation.** When a changed field is price-affecting (the D3 list), the send button stays disabled until the operator ticks a confirmation naming the changed fields, and only then is `confirm_requote: true` sent. A 409 `REQUOTE_REQUIRED` (nothing written) shows the fields the API named and asks for the same confirmation.
- **D15 — Key and freeze.** One press makes one `Idempotency-Key`; the key and exact body are frozen in the section the moment the request leaves. An answer that proves nothing was recorded (400, 409 `VERSION_CONFLICT`/`REQUOTE_REQUIRED`/`SHIPMENT_NOT_UPDATABLE`/`SHIPMENT_UPDATE_IN_PROGRESS`/`IDEMPOTENCY_CONFLICT`, 422) releases the key on a first send; any other answer (no answer, 5xx, an unreadable 200) and every answer to a resend keeps it, and the only action is resending exactly that key and body, which returns the stored command (D8). A settled command (UPDATED or UPDATE_FAILED) releases the key and re-reads the draft; the next change is a new command. The key lives in the mounted section only (not across a reload): the API's background reconciler settles an unknown update and a second update meanwhile is 409 `SHIPMENT_UPDATE_IN_PROGRESS`.
- **D16 — Outcomes in fixed words.** Every answer is shown from its status, codes and numbers only, never server text: applied (with the carrier's new fee when `REQUOTED`, or "requote needed" when `REQUOTE_REQUIRED`), failed by failure code (including A2 `UPDATE_NOT_APPLIED`), running, `REMOTE_RECONCILIATION`, `MANUAL_RECONCILIATION`, and 409 `SHIPMENT_NOT_UPDATABLE` with `CONTACT_CARRIER` (the parcel is past pickup) apart from its other next actions. A 200 that is not a well-formed command of this draft and body (closed keys, base version, changed fields inside the sent fields, consistent requote, fee, failure and next action) is treated as no answer. A 401 ends the session through the page's existing sign-out (no frozen update survives it).
- **Deferred from B:** a person settling an update that waits for manual reconciliation (no settle route yet); keeping the key across a page reload; storing a quote record (FEAT-QTE-01).

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 (#890, merged) | Update command, requote rule, capability, status and account gates. AC-01 to AC-08. |
| A2 (#1024, merged) | Reconcile unknown updates in the background; statuses after CREATED. AC-09. |
| B (this branch) | SCR-SHIP-01 update action. AC-10. |

- [x] T01 Plan, decisions D1–D8, register and traceability rows.
- [x] T02 A1 tests per AC; causal RED on the unit tests.
- [x] T03 A1 implementation, migration and contracts.
- [ ] T04 Isolated PostgreSQL run of the supertest (controller gate), cross-family review.
- [x] T05 A2 plan, decisions D9–D12.
- [x] T06 A2 unit tests, reconciler, status gate, migration and contracts.
- [x] T07 B plan, decisions D13–D16.
- [x] T08 B update section, unit tests and the browser interaction spec.

## Constitution check

- [x] Tenant from session on every query; cross-tenant negative test.
- [x] Integer VND only; a carrier fee is kept only as a safe non-negative integer and read back range-checked.
- [x] No PII or values in the command's audit.
- [x] A timed-out update is never guessed; no success without an explicit carrier answer.
- [x] Additive migration.

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/shipment-update/shipment-update.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/shipment-update/shipment-update.supertest.spec.ts
```

| AC | Test | Observed |
|---|---|---|
| AC-SHP-05-02, 03, 04, 05, 07 | `apps/api/src/shipment-update/shipment-update.unit.spec.ts` | RED (Claude, 2026-12-04): with only COD treated as price-affecting, any numeric carrier fee trusted and fractions left as INVALID, 4 pass / 3 fail. GREEN: 7 pass / 0 fail. |
| AC-SHP-05-09 | `apps/api/src/shipment-update/shipment-update-reconcile.unit.spec.ts`, `shipment-update-reconciler.unit.spec.ts`, `shipment-update-stage.unit.spec.ts` | GREEN (Claude, 2026-12-06): 4 + 5 + 1 pass / 0 fail; the A1 unit spec (next action now REMOTE_RECONCILIATION for a lookup-able unknown) 7 pass. |
| AC-SHP-05-09 | `apps/api/src/shipment-update/shipment-update-reconciler.unit.spec.ts` | Follow-up (Claude, 2026-12-09): the "audit never holds the new weight" check used a substring search for `900` over the whole audit, which failed now and then when a random correlation id contained `900`. It now checks each audit value for 900 or the 41000 fee and checks no `weight_gram` or `fee_vnd` key appears. 6 pass / 0 fail. Test change only. |
| AC-SHP-05-10 | `apps/web/src/tests/shipment-update-api.test.ts` | GREEN (Claude, 2026-12-04): 6 pass / 0 fail with `bun test` (decoder, error kinds, key release, fixed texts, frozen resend). |
| AC-SHP-05-10 | `apps/web/e2e/shipment-update.interactions.spec.ts` | Written, not run by the author (no local browser runner by rule); runs in the CI interactions job. |
| AC-SHP-05-01 to 09 | `apps/api/src/shipment-update/shipment-update.supertest.spec.ts` | Written and type-checked, not run by the author (no local database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |

## Verification commands

```sh
pnpm.cmd exec prisma generate
pnpm.cmd contract:generate
pnpm.cmd contract:check
pnpm.cmd format:check
pnpm.cmd lint
pnpm.cmd typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SHP-05 --file docs/product-spec/work-items/FEAT-SHP-05.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
git diff --check origin/main...HEAD
```

## Residual limitations

No real carrier update adapter is wired, so in production every update is refused with CARRIER_UNSUPPORTED (D6). An unknown update blocks further updates until A2 reconciles it. No fee is stored for a shipment before FEAT-QTE-01, so "requote" here is the carrier's recomputed fee on the update answer or an explicit REQUOTE_REQUIRED mark; the quote record itself is refreshed by FEAT-QTE-01. `shipment_update_commands` is merchant-scoped in every query but not yet under an RLS policy.
