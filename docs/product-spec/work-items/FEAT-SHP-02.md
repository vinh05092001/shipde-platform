# FEAT-SHP-02 — An operator sends a shipment draft to the carrier once, and an unknown outcome is reconciled before any retry

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SHP-02` |
| Feature ID | `FEAT-SHP-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 53, S04, Shipment, pickup and labels |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged `FEAT-SHP-01` A1 shipment drafts, `FEAT-CAR-02` carrier accounts (status, environment, permission profile, warehouse binding), `FEAT-CAR-06` capability registry (`CapabilityRegistry.check`), `FEAT-RBAC-01`/`FEAT-RBAC-02` permissions and scopes. Does not depend on the unmerged `FEAT-QTE-01`, `FEAT-AVL-01` or `FEAT-SEL-01`. |
| Assigned author | `CLAUDE` |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. The command books a real parcel with COD at a carrier; a blind retry after a timeout creates a duplicate shipment and a duplicate COD collection. |
| Allowed paths | `apps/api/src/shipment-create/**`, `apps/api/src/shipment-drafts/shipment-drafts.service.ts`, `apps/api/src/shipment-drafts/shipment-draft-access.ts`, `apps/api/src/shipment-drafts/shipment-draft-body-parser.ts`, `apps/api/src/app.module.ts`, `apps/api/test-manifest/710-shipment-create.txt`, `prisma/schema.prisma`, `prisma/migrations/20261203120000_feat_shp_02_shipment_create/**`, A2: `prisma/migrations/20261205130000_feat_shp_02_a2_shipment_materialise/**`, `apps/api/test-manifest/712-shipment-create-a2.txt`, B: `apps/web/src/features/shipment-create/**`, `apps/web/src/features/shipment-drafts/DraftSection.tsx`, `apps/web/src/features/shipment-drafts/ShipmentDraftPage.tsx`, `apps/web/src/features/shipment-drafts/frozen-store.ts` (store prefix parameter only), `apps/web/src/features/shipment-drafts/frozen-store.ts` (session sweep takes a prefix), `apps/web/src/tests/shipment-create-*.test.ts`, `apps/web/e2e/shipment-create*.ts`, C: `apps/web/src/features/shipment-create/**`, `apps/web/src/tests/shipment-create-*.test.ts`, `apps/web/e2e/shipment-create*.ts`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and its TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-shp-02-c` |
| Pull Request | A1 #789 (merged), A2 #906 (merged), B #948 (merged). C pending, proposed title `[FEAT-SHP-02] Slice C: a person settles a create that waits for manual reconciliation from the shipment screen`. |

## Business outcome

An order operator sends a saved shipment draft to a chosen carrier account. A double click, a network retry or a second operator never books the parcel twice: one key names one command, one draft has one command, and when the carrier does not answer in time the command is recorded as outcome unknown instead of guessed. Repeating the request then first asks the carrier whether the order exists by its client reference; only a verified not-found after a waiting window allows another attempt, and when the carrier cannot be asked a person reconciles it. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-SHIP-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-ship-01-shipment-detail)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SHP-02: idempotent command; unknown outcome reconciled before retry. |
| [State machines](../docs/02-business/STATE-MACHINES.md#shipment) | `DRAFT → CREATING → CREATED / CREATE_FAILED / CREATE_OUTCOME_UNKNOWN`; `CREATE_OUTCOME_UNKNOWN → CREATED` (reconcile found) or `→ CREATING` (safe retry). |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md#shipment-commands) | BR-IDEM-01 (create key: tenant, draft lineage), BR-IDEM-02 (query remote state by client reference before a retry), create command decision table, BR-SHP-01 (no edits once sent). |
| [Error and idempotency](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | Store tenant, operation, key, request hash, command state and result; never blind-retry a create with unknown outcome. |
| [Carrier adapter](../docs/05-api-integrations/CARRIER-ADAPTER.md) | `createShipment`, `findShipmentByClientRef`; normalized outcomes SUCCEEDED, REJECTED, OUTCOME_UNKNOWN, UNSUPPORTED, TEMPORARILY_UNAVAILABLE; capability check before commands. |
| [Internal API](../docs/05-api-integrations/INTERNAL-API.md) | Unknown carrier outcome is a valid command state, not an HTTP success or failure guess; `next_action: REMOTE_RECONCILIATION`. |
| [Use cases](../docs/02-business/USE-CASES.md) | UC-SHIP-03: validate, idempotency record, call adapter, reconcile, store waybill. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Create/update shipment": `shipment:create_update`. |
| [Capability matrix](../docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md) | Create: GHN/GHTK official, Viettel Post/J&T partner confirmation required. |

## Preconditions and dependencies

FEAT-SHP-01 stores drafts (`shipment_drafts`, `shipment_draft_versions`) with status `DRAFT` only. No carrier create adapter exists in the repository and no account holds confirmed create evidence from a live call. Quotes and routing decisions (`FEAT-QTE-01`, `FEAT-SEL-01`) are not merged, so the planned `POST /shipments` with `routing_decision_id` cannot be served yet.

## Decisions and clarification markers

Decided by Claude under the Operator's standing authorization (2026-12-01); the Operator may override.

1. **D1 — Command table, draft carries the status.** A1 adds `shipment_create_commands`: the idempotency record (key, request hash), the booked draft version, the carrier account, the attempt lineage (`attempt`, `claimed_at`), the outcome (`waybill_code`, `failure_code`) and `manual_reconciliation`. The draft row's status follows ST-SHIPMENT (`DRAFT`, `CREATING`, `CREATED`, `CREATE_FAILED`, `CREATE_OUTCOME_UNKNOWN`); its column widens from VARCHAR(16) to VARCHAR(24) so the 22-character unknown state fits. The legacy `shipments` table is not written in A1 (it needs fields the draft lacks); materialising a created shipment there for tracking and labels is A2.
2. **D2 — One command per draft, one live shipment per order.** A draft has at most one command (unique), and a new key for a draft that already has one is 409 `SHIPMENT_CREATE_EXISTS`. `CREATE_FAILED` is terminal for that draft and frees the order for a new draft (the open-draft index now excludes only `CREATE_FAILED`); every other state keeps the order. Draft edits return 409 `SHIPMENT_NOT_EDITABLE` once the draft left `DRAFT` (BR-SHP-01).
3. **D3 — Claim, call, record.** One repeatable-read snapshot authorises (permission via `lockAndAuthorizeActor`, order write scope), reads the key, checks state, version, account and capability, moves the draft `DRAFT → CREATING` with a conditional update and inserts the command; it commits before the carrier is called. The carrier call runs outside any transaction with a 20 s deadline; a throw, a malformed answer or the deadline is `CREATE_OUTCOME_UNKNOWN`, never success or failure. The outcome is written by a conditional update on `(id, attempt, status in CREATING/UNKNOWN, not manual)`, so a late answer for a superseded attempt changes nothing. Snapshot retries (serialization) can never repeat a carrier call. A P2002 race on key or draft is retried once, then 409.
4. **D4 — Reconcile before retry.** Repeating the same key and body returns the stored state. For `CREATE_OUTCOME_UNKNOWN`, or `CREATING` older than the 60 s lease (a crashed request), it first looks the order up by `client_reference` (`SD` + command id, the same for every attempt). FOUND confirms `CREATED`; NOT_FOUND inside the 5-minute window or an unanswered lookup keeps the outcome unknown (`REMOTE_RECONCILIATION`), whatever the attempt; NOT_FOUND after the window allows another create only below 3 attempts. Before that retry writes anything, the same snapshot rechecks the account (active, not bound to another warehouse than the order's, granted to the acting user, create capability); if any check fails nothing is written and the command becomes `MANUAL_RECONCILIATION`, otherwise a conditional claim bumps `attempt` so concurrent replays send at most one. No lookup support or the attempt cap also sets `MANUAL_RECONCILIATION`, after which nothing automatic happens. Outcome and retry audit rows and draft updates name the acting user.
5. **D5 — Account and scope.** The account must belong to the shop, be `ACTIVE` with the `ACTION` permission profile and a known environment; the system Owner may use any such account, others need it in `carrier_account_scopes` (`*` or its id); an account bound to a warehouse ships only from the order's sender warehouse. Foreign, missing and unusable accounts get the same 400 `ACCOUNT_NOT_USABLE`. A same-key replay that would reconcile (and so may reach the carrier) also needs the replaying user's grant on the command's account, else 400 `ACCOUNT_NOT_USABLE` with no carrier call; a replay of a settled or running command only returns its state. The reconcile decision is taken once, in the claim snapshot together with the grant check, and dispatch follows it; the lease is not re-read afterwards, so a lease that expires between the two cannot send an ungranted replay to the carrier. Foreign, missing, malformed and out-of-read-scope drafts are the same 404; a readable but not writable draft is 403 `SCOPE_FORBIDDEN`.
6. **D6 — Capability and the carrier port (confirmation required).** Before any state change the command needs a wired adapter for the carrier and `CapabilityRegistry.check(..., 'CREATE')` allowing it (production: verified for the account; sandbox: official or partner evidence). A refusal is 422 `CARRIER_UNSUPPORTED` (or `CARRIER_UNAVAILABLE`, retryable) with nothing sent and the draft unchanged. The production binding is `UnconfirmedCarrierGateway`: no carrier create adapter has confirmed capability evidence yet, so it refuses every carrier and never invents a waybill. Real adapters plug into `CARRIER_CREATE_GATEWAY` with their own Work Items; tests use a scripted gateway. Lookup is a read and is not capability-gated beyond adapter support.
7. **D7 — Route.** `POST /api/v1/shipment-drafts/{id}/create` with `{version, carrier_account_id}` and `Idempotency-Key` (16–128). Every recorded command state is 200 with the state in the body (INTERNAL-API: unknown is a command state, not an HTTP guess). The placeholder `POST /shipments` (routing decision) is left untouched until FEAT-SEL-01.
8. **D8 — Transport.** The FEAT-SHP-01 route-scoped body reader also serves the create route; it now refuses a body with a repeated object key (`DUPLICATE_KEY`) or a fraction or exponent literal that JSON.parse turns into an integer (`1.0`, `1e3`: `NON_INTEGER_NUMBER`), because JSON.parse would hide both. A literal that stays fractional (`1.5`) reaches field validation, so FEAT-SHP-01 still lists every invalid field; the create command reports a fractional `version` with field code `NON_INTEGER_NUMBER` (AC-SHP-02-08). An undecodable draft id (`%FF`) is rewritten to a fixed non-UUID before routing, so the guards run first and the answer is the canonical 404, not Express's 400. Responses use `Cache-Control: private, no-store` and no ETag.
9. **D9 — Audit.** `SHIPMENT_CREATE_REQUESTED`, `SHIPMENT_CREATE_RETRY` and `SHIPMENT_CREATE_OUTCOME` rows hold ids, attempt, status, failure code and the correlation id only when it is a UUID; never parcel content, notes or the waybill.
10. **D10 — Test database.** The supertests use `DATABASE_URL`; they fall back to the `.env.example` URL only when `GITHUB_ACTIONS === 'true'`, otherwise fail fast, and require a postgres URL with host and database. Fixture keys are unique per run and cleanup is scoped to the run's merchants.

## Author boundary and scope

In scope (A1): `POST /api/v1/shipment-drafts/{id}/create`, the claim/call/record flow, reconcile-before-retry on replay, the migration, OpenAPI and generated contracts, unit and HTTP + PostgreSQL tests, and the draft status/edit-lock changes in FEAT-SHP-01 code. Out of scope: real carrier adapters, a background reconciler, materialising into `shipments`, labels, the manual reconciliation action, notifications (`create_unknown`), quotes and routing, and the web screen.

## Business rules and edge cases

- Tenant comes from the session only; the draft, its order and the carrier account must belong to the same shop.
- The booked content is the draft version named in the request, which must be current.
- Same key and body returns the command; another body is `IDEMPOTENCY_CONFLICT`; the key's scope is the shop.
- A carrier create is called at most once per attempt and at most three times per command, never while an attempt is running or its outcome is unknown and unreconciled.

## API, event and data impact

New `createShipmentFromDraft`; `ShipmentDraft.status` gains the create states; `updateShipmentDraft` documents `SHIPMENT_NOT_EDITABLE`. Migration `20261203120000_feat_shp_02_shipment_create` widens the draft status CHECK, replaces the open-draft index and adds `shipment_create_commands` with explicit CHECKs (status IN list, waybill exactly when CREATED, failure code exactly when CREATE_FAILED, attempts 1..3, manual only when unknown). No outbox event in A1.

## WHERE (key files)

- `apps/api/src/shipment-create/shipment-create.controller.ts:43` — route, SessionGuard + PermissionsGuard, `shipment:create_update`, shop session check first.
- `apps/api/src/shipment-create/shipment-create.service.ts:73` — keyed create and one P2002 retry; `:106` claim snapshot and replay grant; `:157` draft claim; `:184` one carrier call; `:196` reconcile; `:219` attempt re-claim; `:243` conditional outcome record.
- `apps/api/src/shipment-create/shipment-create-policy.ts:18` — closed body; `:84` decision table; `:99` lease; `:118` view.
- `apps/api/src/shipment-create/shipment-create-account.ts:82` — account use and warehouse binding; `:99` capability gate; `:132` frozen carrier request; `:161` retry recheck.
- `apps/api/src/shipment-create/carrier-create-gateway.ts:91` — outcome normalisation; `:121` deadline.
- `apps/api/src/shipment-drafts/shipment-draft-body-parser.ts:29` — `%FF` rewrite; `:45` repeated keys and non-integer literals.
- `prisma/schema.prisma:976` and `prisma/migrations/20261203120000_feat_shp_02_shipment_create/migration.sql`.
- `docs/product-spec/contracts/openapi.yaml:3251` — route; `:6467` `ShipmentCreate*` schemas.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SHP-02-01 | A1. An operator sends the current draft version to an usable account and the carrier answers with a waybill; the request is repeated; the draft is edited. | 200 CREATED with the waybill, attempt 1; the repeat returns the same command without a carrier call; the draft reads CREATED; the edit is 409 SHIPMENT_NOT_EDITABLE. | integration, HTTP + PostgreSQL |
| AC-SHP-02-02 | A1. A stale version, a missing key, a reused key with another body and a new key for a draft that already has a command. | 409 VERSION_CONFLICT with current_version; 400; 409 IDEMPOTENCY_CONFLICT; 409 SHIPMENT_CREATE_EXISTS; one command row. | unit + integration |
| AC-SHP-02-03 | A1. The carrier does not answer; the request is repeated with lookup NOT_FOUND inside the window, NOT_FOUND after it, FOUND, and with no lookup support. | CREATE_OUTCOME_UNKNOWN with REMOTE_RECONCILIATION; no second create inside the window; after it one more attempt with the same client_reference; FOUND gives CREATED without a create call; no lookup gives MANUAL_RECONCILIATION. | unit + integration |
| AC-SHP-02-04 | A1. The carrier explicitly rejects the order. | 200 CREATE_FAILED with failure_code and next_action CREATE_NEW_DRAFT; the order accepts a new draft. | unit + integration |
| AC-SHP-02-05 | A1. Partner-confirmation, unwired, non-active and foreign accounts. | 422 CARRIER_UNSUPPORTED or 400 ACCOUNT_NOT_USABLE; no carrier call, no command, draft stays DRAFT. | integration, HTTP + PostgreSQL |
| AC-SHP-02-06 | A1. Shop B sends shop A's draft with its own account. | 404 RESOURCE_NOT_FOUND with correlation ID; no command in either shop. | integration, HTTP + PostgreSQL |
| AC-SHP-02-07 | A1. No session; a role without shipment:create_update; a user scoped to W2 on a W1 draft; a user without the account grant. | 401; 403; 404; 400 ACCOUNT_NOT_USABLE; the W2 user succeeds on a W2 draft. | integration, HTTP + PostgreSQL |
| AC-SHP-02-08 | A1. A body with a repeated key, a fractional version, and an undecodable draft id. | 400 DUPLICATE_KEY, 400 NON_INTEGER_NUMBER, 404 RESOURCE_NOT_FOUND, each with meta.correlation_id. | unit + integration |
| AC-SHP-02-09 | A2. Created shipments appear in `shipments` for tracking and labels; an operator settles a manual reconciliation with an audited outcome; a background job reconciles unknown commands. | Shipment row with waybill; manual settle recorded; unknown commands reconciled without a user request. | integration, HTTP + PostgreSQL |
| AC-SHP-02-10 | B. SCR-SHIP-01 sends a draft and shows CREATED, failed or unknown with its next action. | The screen freezes the command and key, never resends after unknown without reconciling. | e2e, browser + live API |
| AC-SHP-02-11 | C. A command this tab sent reads MANUAL_RECONCILIATION; the person records the carrier's waybill or that the carrier did not create it. | Only after confirming the check with the carrier, at the attempt on screen: CREATED shows the waybill, NOT_CREATED shows the new-draft next action; an invalid waybill is refused before sending; a 409 re-reads the command; an unanswered settle keeps the chosen outcome and only resends it. | unit + e2e, browser (stubbed API) |

## Slice A2 — materialise, settle by hand, reconcile in the background, notify

Status: IN_PROGRESS on `feat/feat-shp-02-a2`. Covers AC-SHP-02-09. Decided by Claude under the Operator's standing authorization; the Operator may override.

- **D11 — Materialise in the settling transaction.** Whenever a command becomes `CREATED` (create answer, reconcile FOUND, background FOUND or a manual settle), the same snapshot that records the outcome inserts a `shipments` row from the booked draft version: order id, code, branch and warehouse as the order stores them, the command's carrier account and code, `tracking_code` = the waybill upper-cased, weight, dimensions and COD, `last_modified_by` the acting user or `system`. The row keeps the default `current_status` (`DRAFT`), exactly as the FEAT-SHP-04 waybill link does, so tracking and labels (which key on `tracking_code`) see it. The command gains nullable `shipment_id` (unique, composite FK to `shipments(merchant_id, id)`). When the shop already has a shipment with that tracking code, nothing is inserted, `shipment_id` stays null and the outcome audit says `materialised: false`; the command is still `CREATED` because the carrier confirmed the waybill.
- **D12 — Manual settle.** `POST /api/v1/shipment-drafts/{id}/create/reconcile` with `{attempt, outcome, waybill_code?}` settles a command that waits for a person (`CREATE_OUTCOME_UNKNOWN` with `manual_reconciliation`). `outcome` is `CREATED` (requires a well-formed `waybill_code`, materialised per D11) or `NOT_CREATED` (`CREATE_FAILED` with the new failure code `CONFIRMED_NOT_CREATED`, freeing the order for a new draft per D2). Same guards as the create route: session, `shipment:create_update`, order write scope; foreign, missing and malformed drafts are the same 404. `attempt` must equal the command's attempt (a stale screen gets 409 `VERSION_CONFLICT`); a command that does not wait for a person is 409 `RECONCILIATION_NOT_REQUIRED`. Repeating a settle that already produced the same result returns 200 with the command, so a double click is harmless. The write is a conditional update on `(id, attempt, status unknown, manual)`, and the audit row `SHIPMENT_CREATE_MANUAL_SETTLED` holds the outcome and the acting user, never the waybill text. The same body reader as the create route parses the body (no new reader).
- **D13 — Background reconciler.** `ShipmentCreateReconciler` runs in the API process every 60 s (timer unref'd, no overlap), picks up to 50 commands that need reconciliation (`CREATE_OUTCOME_UNKNOWN` not manual, or `CREATING` past the 60 s lease), oldest first, through a new partial index, and for each runs the lookup step under the command's tenant (`runWithTenant`). It never sends a create: FOUND settles `CREATED` (D11), no lookup support or the attempt cap settles `MANUAL_RECONCILIATION`, an unanswered lookup or NOT_FOUND keeps the command for the next tick or an operator's replay, which alone may claim a retry under that operator's account grant (D4, D5). A stale `CREATING` past the lease is recorded as `CREATE_OUTCOME_UNKNOWN` first. Writes are the A1 conditional updates, so a tick racing a user replay changes the state at most once. One command's failure does not stop the others; only error class names are logged. The FEAT-SHP-02 test harness stops the timer after start, so the scripted carrier's queued answers are consumed only by the requests and explicit `sweep` calls of a test.
- **D14 — `create_unknown` notification.** The first time an attempt is recorded as `CREATE_OUTCOME_UNKNOWN`, the same transaction writes one EVT-COM-09-05 outbox row (FEAT-COM-09 envelope, validated with `validateNotificationEnvelope`): `shipment_id` = the draft id (the draft carries ST-SHIPMENT until materialised), `create_attempt_id` = `<command id>:<attempt>`, the order's resolved branch and warehouse as source scope (payload `UNASSIGNED` when the order has none). The outbox key is the contract's `buildNotificationOutboxKey`, checked before insert, so a later write for the same attempt (manual flag) does not notify again. Resolution notices on settle are deferred.
- **Deferred from A2:** resolution notices for EVT-COM-09-05 when the command settles; a carrier create adapter (still none wired, D6); RLS policy on `shipment_create_commands`; SCR-SHIP-01 (Slice B).

## Slice B — SCR-SHIP-01 create action

Status: MERGED in #948. Covers AC-SHP-02-10. A1 merged in #789, A2 merged in #906. Uses the merged A1 route `createShipmentFromDraft` and the A2 `shipment_id`; no API, schema or migration change. Decided by Claude under the Operator's standing authorization; the Operator may override.

- **D15 — Where and when.** The create action is a section of the shipment draft page (`/shipment-drafts/{id}`, SCR-SHIP-01) below the editor, given to `DraftSection` through an optional `action` slot so the FEAT-SHP-01 editor and its harness are unchanged. Sending is offered only while the read draft is `DRAFT`, the form has no unsaved or unknown save (no typed change, no save in flight, nothing frozen, not locked), and an account is chosen. The request books exactly the version on screen (`version` = the read version); a stale one is the API's 409, shown with a reload.
- **D16 — Account choice.** The account list is the FEAT-CAR-02 `listCarrierAccounts` read, reused as is; only `ACTIVE` accounts with the `ACTION` profile are offered. A refused or failed list offers no send (the operator is told why); the API still decides use, grant and warehouse binding (`ACCOUNT_NOT_USABLE`, `CARRIER_UNSUPPORTED`).
- **D17 — Frozen command.** Before the request leaves, the Idempotency-Key (random, 16–128) and the exact body are written to this tab's sessionStorage under (hash of the session token, draft id), the same keying as the FEAT-SHP-01 frozen save; if that write fails nothing is sent. Every later press (check again, reload of the page) resends exactly that key and body, so the API returns the stored state or reconciles by client reference first (D4); the screen never makes a second key for a draft it has sent. The entry is dropped only when the answer to a first send proves nothing was recorded: 400, 409 (`VERSION_CONFLICT`, `SHIPMENT_CREATE_EXISTS`, `IDEMPOTENCY_CONFLICT`) or 422. A 401, 403, 404, 5xx, a lost connection or a 200 that does not decode as the command of this draft, key and body is outcome unknown and keeps it; any refusal of a resend also keeps it. A recorded command keeps it, so a reload can show the state again: a tab reopened on a draft that is no longer `DRAFT` while it holds the command asks once with that key and body; on a `DRAFT` the resend waits for a press, so a reload never sends an unpressed request that could book. Signing out drops the entries of the ended session.
- **D18 — What each state shows.** `CREATED`: the waybill and that the shipment was recorded. `CREATE_FAILED`: the failure code in words and the next action, a new draft from the source order. `CREATE_OUTCOME_UNKNOWN` with `REMOTE_RECONCILIATION` and `CREATING` with `WAIT_FOR_RESULT`: a blocking reconciliation banner whose only action is "check again" (D17 resend); `MANUAL_RECONCILIATION`: a blocking banner with no action (the settle form is Slice C). A draft read as `CREATING` or `CREATE_OUTCOME_UNKNOWN` with no frozen command in this tab (another tab or user sent it) shows the same blocking banner with only a reload; no create button is ever shown for a draft that is not `DRAFT`. After every recorded answer the draft is re-read so its status follows the command. Server text is never shown; correlation IDs are.
- **Deferred from B:** the manual settle form (Slice C); account choice from a quote or routing decision (FEAT-SEL-01); a live-API browser run (no carrier create adapter is wired, D6), so the browser spec serves answers checked against the OpenAPI schema.

## Slice C — SCR-SHIP-01 manual settle form

Status: IN_PROGRESS on `feat/feat-shp-02-c`. Covers AC-SHP-02-11. Uses the merged A2 route `settleShipmentCreate` (D12) and the merged Slice B create section; no API, schema or migration change. Decided by Claude under the Operator's standing authorization; the Operator may override.

- **D19 — Where.** The settle form is shown only in the B `manual` panel: this tab holds the command (D17) and its last recorded answer is `CREATE_OUTCOME_UNKNOWN` with `MANUAL_RECONCILIATION`. That answer gives the attempt the settle must name. A draft read as unknown with no command in this tab stays the B `blocked` banner with only a reload: the screen knows neither the attempt nor whether a person must settle it, and no command read exists to ask.
- **D20 — The form.** Two outcomes: the carrier created it (the waybill is required and checked against the API pattern, letters, digits, `.`, `_`, `-`, at most 64, first a letter or digit, after trimming spaces) or the carrier confirmed it did not create it (no waybill, `waybill_code: null`). Sending also requires ticking that the person checked with the carrier. The body is `{attempt, outcome, waybill_code}` with the attempt of the command on screen; an invalid waybill is refused on screen and nothing is sent.
- **D21 — Answers.** A 200 is the settle only when it decodes as the command of this draft, version and account (the B decoder) at the sent attempt with the sent outcome (`CREATED` with the sent waybill, or `CREATE_FAILED` with `CONFIRMED_NOT_CREATED`); the create section then shows it as B does (`created`, or `failed` with the new-draft next action) and the draft is re-read. A 409 (`RECONCILIATION_NOT_REQUIRED`, `VERSION_CONFLICT`) or a 200 for another outcome means someone settled it first: the screen says so and re-reads the command by resending the frozen create key (D17), which only returns the stored state. A 400 names the waybill when the API refused it, otherwise the request. 401 signs out; 403 and 404 say why. A lost connection, a 5xx or an undecodable 200 is unknown: the settle may be recorded, so the chosen outcome and waybill are locked and the only action resends exactly that body (a repeat of the same settle returns the command, D12). Server text is never shown; correlation IDs are.
- **Deferred from C:** settling from a tab that did not send the command (needs a command read on the draft); resolution notices for EVT-COM-09-05 (A2 deferral); a live-API browser run (no carrier create adapter is wired, D6).

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 (merged #789) | Create command, reconcile on replay, capability and account gates. AC-01 to AC-08. |
| A2 (merged #906) | Materialise into `shipments`, manual reconciliation action, background reconciler, `create_unknown` notification. AC-09. |
| B (merged #948) | SCR-SHIP-01 create action with CREATED, failed and unknown states. AC-10. |
| C (this branch) | SCR-SHIP-01 manual settle form for MANUAL_RECONCILIATION (A2 route). AC-11. |
| Later | Carrier adapters per carrier with confirmed evidence; routing decision input with FEAT-SEL-01. |

- [x] T01 Plan, decisions D1–D10, register and traceability rows.
- [x] T02 A1 tests per AC; causal RED on the unit tests.
- [x] T03 A1 implementation, migration and contracts.
- [x] T04 Isolated PostgreSQL run of the supertests (controller gate), cross-family review (A1 merged #789).
- [x] T05 A2 plan D11–D14, unit tests per rule, implementation, migration and contracts.
- [x] T06 A2 HTTP + PostgreSQL supertest in the CI gate, cross-family review (merged #906).
- [x] T07 B plan D15–D18, unit tests per rule, browser interaction spec, implementation.
- [x] T08 B cross-family review and CI interactions run (merged #948).
- [x] T09 C plan D19–D21, unit tests per rule, browser interaction spec, implementation.
- [ ] T10 C independent review and CI interactions run.

## Constitution check

- [x] Tenant from session on every query; cross-tenant negative test.
- [x] Integer VND only; money read back within the safe-integer range enforced by FEAT-SHP-01 CHECKs.
- [x] No PII in the command or its audit.
- [x] Timed-out create reconciled before retry; no success without a carrier waybill.
- [x] Additive migration; existing draft rows keep status DRAFT.

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/shipment-create/shipment-create.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/shipment-create/shipment-create.supertest.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/shipment-create/shipment-create-reconcile.supertest.spec.ts
```

| AC | Test | Observed |
|---|---|---|
| AC-SHP-02-02, 03, 04, 08 | `apps/api/src/shipment-create/shipment-create.unit.spec.ts` | RED (Claude, 2026-12-03): with NOT_FOUND always retried, a waybill-less success trusted and the JSON check disabled, 4 pass / 3 fail. GREEN: 8 pass / 0 fail (with the reopen rule `resumesOnOpen`); whole web runner 49 files passed. Round 1 repair: with `1.5` refused by the JSON check and the attempt cap ahead of the window, 5 pass / 2 fail; GREEN 7 / 0. Round 2 repair: with a fractional version coded `INVALID` and dispatch re-reading the lease after the claim, 7 pass / 2 fail; GREEN 9 / 0. |
| AC-SHP-02-01, 02, 04 to 08 | `apps/api/src/shipment-create/shipment-create.supertest.spec.ts` | Written, not run by the author (no local database by rule). Run in the isolated gate with an injected `DATABASE_URL`. |
| AC-SHP-02-03 | `apps/api/src/shipment-create/shipment-create-reconcile.supertest.spec.ts` | Written, not run by the author; isolated gate. Covers the stored 22-character status, a replay by a user without the account grant (400, no carrier call) and a warehouse-rebound account (manual, attempt unchanged). |

| AC-SHP-02-09 (A2) | `apps/api/src/shipment-create/shipment-create-a2.unit.spec.ts`, `shipment-create-reconciler.unit.spec.ts` | RED (Claude, 2026-12-04): with materialisation disabled and the reconciler handing a verified not-found to a person, 7 pass / 3 fail. GREEN: 10 pass / 0 fail. |
| AC-SHP-02-10 (B) | `apps/web/src/tests/shipment-create-api.test.ts`, `apps/web/src/tests/shipment-create-outcome.test.ts` | RED (Claude, 2026-12-04): with a resend allowed to let its key go and a frozen key ignored on a DRAFT read, 1 pass / 2 fail. GREEN: 8 pass / 0 fail (with the reopen rule `resumesOnOpen`); whole web runner 49 files passed. |
| AC-SHP-02-10 (B) | `apps/web/e2e/shipment-create.interactions.spec.ts` | Written, not run by the author (no Playwright locally by rule); CI interactions job. Each step waits for the answer it depends on. Created with waybill, unknown kept across a reload (the reopened tab asks once with the frozen key) and resent with the same key and body, failed with next action, blocked draft, unsaved edit. |
| AC-SHP-02-11 (C) | `apps/web/src/tests/shipment-create-settle.test.ts` | RED (Claude, 2026-12-04): with any recorded command accepted as the sent settle and any non-empty waybill accepted, 3 pass / 3 fail. GREEN: 6 pass / 0 fail; B specs still pass (14 in the three files); whole web runner 71 files passed. |
| AC-SHP-02-11 (C) | `apps/web/e2e/shipment-create.interactions.spec.ts` | Three settle cases added; written, not run by the author (no Playwright locally by rule); CI interactions job. Every settle answer is checked against the `settleShipmentCreate` OpenAPI schema before it is served. |
| AC-SHP-02-09 (A2) | `apps/api/src/shipment-create/shipment-create-a2.supertest.spec.ts` (manifest `712-shipment-create-a2.txt`) | Written, not run by the author (no local database); CI gate. Shipment row with waybill, notice once per attempt, manual settle with audit and replay, NOT_CREATED, 404/403 guards, background FOUND. |

Review rounds: round 1 (`9d611c74`) CHANGES_REQUIRED, fixed in `c0f5a483`. Round 2 (`c0f5a483`) CHANGES_REQUIRED: P0 a replay whose lease expired between the claim and dispatch reached reconciliation without the grant check (fixed: dispatch follows the claim's granted decision); P1 a fractional `version` returned field code `INVALID` (fixed: `NON_INTEGER_NUMBER`, unit + supertest). Round 3: pending.

## Verification commands

```sh
pnpm.cmd exec prisma generate
pnpm.cmd contract:generate
pnpm.cmd contract:check
pnpm.cmd format:check
pnpm.cmd lint
pnpm.cmd typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SHP-02 --file docs/product-spec/work-items/FEAT-SHP-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
BASE_SHA=$(git merge-base HEAD origin/main) "/c/Program Files/Git/bin/bash.exe" tools/openspec-check/run.sh
git diff --check origin/main...HEAD
```

## Residual limitations

No real carrier adapter is wired, so in production every create is refused with CARRIER_UNSUPPORTED until an adapter with confirmed evidence lands (D6). Unknown commands are reconciled only when the request is repeated; there is no background reconciler, manual settle action or `create_unknown` notification until A2. Created shipments are not yet written to `shipments`, so tracking and labels do not see them. `shipment_create_commands` is merchant-scoped in every query but not yet under an RLS policy.

Decision 2026-12-11 (UAT, owner-delegated): a create refused with 422 `CARRIER_ADDRESS_NOT_MAPPED` was shown as "Hãng chưa hỗ trợ tạo vận đơn cho tài khoản này", which sent the operator to the carrier account instead of the address. The web now reads that code as its own outcome and names the side to fix: the recipient address (open the source order and run "Kiểm tra địa chỉ") or, when a returned field starts with `pickup_address`, the warehouse address. Like the other 422 answers it proves nothing was recorded, so the key is released. `src/tests/shipment-create-outcome.test.ts` covers both sides and the unchanged `CARRIER_UNSUPPORTED` text.
