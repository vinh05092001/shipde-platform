# FEAT-CAR-09 — Show when a carrier action must go through a manual or file fallback

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CAR-09` |
| Feature ID | `FEAT-CAR-09` |
| Status | `IN_PROGRESS` |
| Delivery order | 38, S02, Carrier accounts and configuration |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). A1 reads carrier accounts from merged `FEAT-CAR-02` A1 code and reuses its scope filter, `FEAT-AUTH-06` sessions and `FEAT-RBAC-01/02` grants. B consumes `FEAT-CAR-07`/`FEAT-CAR-08` health and breaker state once merged. |
| Assigned author | `CLAUDE` |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A false "API ready" sends an operator into a failing carrier call. An outage shown as "unsupported" breaks BR-AVL-02. A cross-tenant probe could reveal another shop's account. |
| Allowed paths | A1 and B paths listed under Author boundary and scope, this Work Item, its delivery register row and its traceability row. |
| Reviewer | Codex, fresh independent review of the exact implementation head |
| Branch | `feat/feat-car-09-b-live-fallback-checklist` |
| Implementation checkout | A1 `.worktrees/car09-a1` on main `7beca86c`; B `.worktrees/car09b` on main `3a5a3a11`. |
| Pull Request | A1 #724 (merged). B pending, proposed title `[FEAT-CAR-09] Slice B: live carrier availability and the manual fallback checklist on the accounts tab`. |

## Business outcome

An operator about to act through a connected carrier account needs to know, before acting, whether Ship Dễ can call the carrier API or whether the work must be done on the carrier portal or through a file. The answer must be explicit and must say why: the capability is not supported (partner confirmation required or unverified), or the account cannot be used right now (not yet verified, temporarily unavailable, inactive or observe-only). [Carrier catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md#3-carrier-accounts-and-configuration) · [Capability matrix](../docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md)

## Source references

| Authority in precedence order | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md#3-carrier-accounts-and-configuration) | FEAT-CAR-09: "Explicit when API is unavailable or unsupported". FEAT-CAR-03 owns permission profiles, FEAT-CAR-04 verification, FEAT-CAR-06 the capability registry, FEAT-CAR-07/08 health and isolation. |
| [Vision](../docs/01-product/PRODUCT-VISION-SCOPE.md) and [spec README](../README.md) | Every user action maps to a backend command or a documented manual fallback. |
| [Business rules BR-AVL-01/02](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Timeout, authentication error and provider outage produce UNKNOWN_ERROR, never UNSUPPORTED. A1 keeps "unsupported" and "unavailable" as separate states. |
| [State machine, Carrier account](../docs/02-business/STATE-MACHINES.md#carrier-account) | DRAFT → TESTING → ACTIVE/INVALID; ACTIVE ↔ DEGRADED; EXPIRED; REVOKED. Only ACTIVE may call the carrier. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md#enforcement) | Permission evaluation includes tenant, branch, warehouse and carrier-account scope. |
| [Capability matrix](../docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md) and [Viettel Post](../docs/05-api-integrations/VIETTELPOST.md) | Evidence date 2026-08-24. O/P/U per carrier and capability. "Until partner confirmation, Ship Dễ supports manual/file workflows … and returns PARTNER_CONFIRMATION_REQUIRED." Settlement is U/file fallback for every carrier. |
| [Retry policy, Circuit breaker](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md#circuit-breaker) | Open breaker: fail fast with TEMPORARILY_UNAVAILABLE/manual fallback, per carrier account and capability. |
| [Screen specifications SCR-SHIP-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | Shipment detail offers "Open manual fallback checklist". |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md#api-conventions) and [OpenAPI](../contracts/openapi.yaml) | Session-derived tenant, canonical errors with correlation. |
| [Register](../docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv) and [traceability](../docs/00-control/TRACEABILITY.md#initial-traceability) | Order 38, S02. A1 adds its traceability row. |

## Preconditions and dependencies

`carrier_accounts` carries `carrier_code`, `status`, `environment` and `permission_profile` (FEAT-CAR-02). CAR-02 A1 creates accounts in `TESTING` and no verification consumer is deployed, so today no account reaches `ACTIVE` through the product; A1 reports those accounts honestly as not verified. Legacy rows keep lowercase `active` and no environment and cannot prove verification (CAR-02 D10). CAR-06 (registry) and CAR-07/08 (health, breaker) are not merged, so A1 takes capability evidence from the documented matrix and account readiness from the account state only.

## Decisions and clarification markers

Each decision was taken by the author (Claude) under the Operator's standing authorization; the Operator may override. No `[NEEDS CLARIFICATION]` marker remains.

1. **D1 — Audience.** Use `iam:carrier_catalog:read`, held by Owner, Ops/CSKH and Finance, the people who act on carriers or settle with them. CAR-02's connect permission is too narrow: Ops would never see the fallback. Rows are further limited by the same carrier-account and warehouse scope filter CAR-02 uses (`accountScope`, imported, not modified). Platform admins are denied.
2. **D2 — Evidence source and qualified cells.** Pin the matrix of `CARRIER-CAPABILITY-MATRIX.md` (2026-08-24) as data in one file, returned with `evidence_date`. A qualified cell takes its weakest part: GHN claim "O ticket surface; business fit P" is P, GHTK "P/response-dependent" and "Account/flow dependent P" are P, GHTK "O/partial" and "O/solution/fee response" are O, J&T "Public web only; partner API P" is P. An unknown carrier code is U throughout. CAR-06 replaces this source per account and environment when it merges.
3. **D3 — Route, isolation and errors.** `GET /api/v1/carrier-accounts/{id}/fallback`, served by a separate `carrier-fallback` module so CAR-02's folder stays untouched. The permission, scopes and account row are read in one RepeatableRead snapshot: `lockAndAuthorizeActor` re-checks `iam:carrier_catalog:read` under the locked actor row before the scope read, so a concurrent role or scope change cannot pair an old permission with a new scope, with `merchant_id` from the session in the same `where` as the ID. A foreign, missing or out-of-scope account returns the same 404 RESOURCE_NOT_FOUND. A malformed ID is 400 VALIDATION_ERROR. The read writes nothing, so no audit row.
4. **D4 — Decision order.** For each capability: evidence P or U → `UNSUPPORTED` with that evidence as reason. Otherwise the account decides: no environment, a missing or unknown permission profile, DRAFT, TESTING, legacy or unknown status → `ACCOUNT_NOT_VERIFIED`; DEGRADED → `TEMPORARILY_UNAVAILABLE`; EXPIRED, REVOKED, INVALID → `ACCOUNT_INACTIVE`; an action capability on a non-ACTION profile → `OBSERVE_ONLY`; all yield `UNAVAILABLE`. Only an ACTIVE, verified account gets `API_READY`. Unknown values fail closed. Label is treated as an action capability until CAR-03 says otherwise.
5. **D5 — Channel.** `API` only when `API_READY`. Settlement falls back to `FILE` (matrix "file fallback"), every other capability to `MANUAL` (carrier portal). Checklist content belongs to B.
6. **D6 — Error envelope.** The module's `@Catch()` filter returns `{ error, meta.correlation_id }` for every error, guard failures included, and sets the header when it has to generate the correlation. A non-HTTP exception becomes 500 INTERNAL_ERROR with a fixed message; only the exception class name (`constructor.name`, never the writable `name` property) and correlation are logged, as a structured `console.error(formatStructuredLog(...))` line because production runs Nest with `logger: false`. An `HttpException` body passes through only with string `code`, string `message` and boolean `retryable`; anything else is mapped by status (503 → SERVICE_UNAVAILABLE, other 5xx → INTERNAL_ERROR, unmapped 4xx → HTTP_ERROR). The OpenAPI operation declares the reachable 503 of the RBAC seed guard. Responses are `Cache-Control: private, no-store`.
7. **D7 — Size and slices.** A1 is about 280 production lines plus contract types. B is a separate review unit.
8. **D8 — Live inputs (B).** The plan read also takes, in the same RepeatableRead snapshot, the account's FEAT-CAR-07 health status (`accountStatuses`, the health view's own policy) and its FEAT-CAR-06 capability evidence (`CapabilityRegistry.evidenceFor` through `effectiveCapabilities`), and, after the snapshot, the in-process FEAT-CAR-08 circuits of that merchant's account (`CarrierIsolationService.snapshot`). Registry and circuit names map to the A1 vocabulary through one table (CREATE → CREATE_SHIPMENT, TRACKING_POLL → TRACKING_POLLING, SETTLEMENT_API → SETTLEMENT, …). Order: pinned matrix P/U → UNSUPPORTED; registry `PARTNER_CONFIRMATION_REQUIRED` → UNSUPPORTED with that reason, registry `UNSUPPORTED` or no row → UNSUPPORTED/UNVERIFIED; then the A1 account reasons and OBSERVE_ONLY; then, for action capabilities only (the ones command paths gate with `registry.check`), support the registry has not proven for this account and environment (`decideCapability`) → UNAVAILABLE/ACCOUNT_NOT_VERIFIED; then registry `TEMPORARILY_UNAVAILABLE`, health DEGRADED or DOWN, or a circuit of that capability that is OPEN or HALF_OPEN → UNAVAILABLE/TEMPORARILY_UNAVAILABLE. STALE and UNKNOWN health are not outages (no calls is not a failure). Health is per account, so it marks every verified capability of that account; a circuit marks only its own capability. No contract change: every reason already exists in `CarrierFallbackItem`.
9. **D9 — Checklist UI (B).** SCR-CAR-01 accounts tab: each account row gets "Phương án thủ công", which opens the existing `Sheet` with the plan per capability ("Dùng API", "Làm thủ công trên cổng hãng", "Trao đổi bằng file"; "Chưa hỗ trợ" kept apart from "Tạm thời không dùng được") and, per non-API capability, "Xem các bước": the Vietnamese reason and the portal or file steps. The steps never offer an API resend. Each of the 17 capabilities has its own step set: read-only capabilities (address mapping, serviceability, quote, delivery date, lookup by reference, label, tracking, status webhook) look the answer up on the portal and hand it to the order owner; a status webhook cannot be received on a portal, so its steps read the shipment's current status by waybill code. Every capability that changes something at the carrier (create, update, cancel, pickup, COD, redelivery, return, claim) checks the portal for an earlier result first, stops and records that result if it exists, and acts only when it does not (cancel also stops once the parcel was picked up), for every reason, so a timed-out request that reached the carrier is never done twice. The only retry re-reads the plan (a GET). The decoder is a closed schema that also checks the contract pairing (API only when API_READY, the fallback channel and an allowed reason otherwise), the requested account id and a real calendar `evidence_date`. A 403 locks the sheet for that token as soon as the status line arrives; another token's answer is never shown; 401 offers "Đăng nhập lại", which calls `logout()` first. No permission is read from the login payload: the server answer decides. Shipment detail (SCR-SHIP-01) has no carrier-account context in the web app yet, so its entry point follows with that screen. Steps never name a Ship Dễ screen that cannot take the work: the only import screen on main (SCR-IMPORT-01, "Nhập dữ liệu") accepts the branches template only and no screen accepts a carrier statement (FEAT-IMP-04 B) or records a waybill made on a portal, so the file steps keep the downloaded statement unchanged and hand it to the shop's reconciliation owner, and the portal steps hand the returned code to the order owner. The 403 lock and its correlation ID are kept per token, not per open sheet, so a reopened sheet still shows the lookup code: the lock takes the header `x-correlation-id` at the status line, closing the sheet never aborts the body read of a 403, and the body's correlation ID then fills the same lock. The lock lives in module memory (`fallback/lock-store.ts`), keyed by (token, account id) and read through `useSyncExternalStore`, so it also survives the account row unmounting (switching to the catalog tab and back); every auth change (restore, sign-in, sign-out, announced by `AuthProvider` through `apps/web/src/context/auth-events.ts`, the same listener FEAT-COD-01 B adds) clears all locks, and a late 403 for a token other than the current session never writes one.
10. **D10 — AC-CAR-09-08 evidence level.** No CI job runs a browser against the real API (the FEAT-COM-09 `e2e/live` suite is manual only). AC-08 evidence is therefore the live API supertest plus contract-checked browser stubs, as FEAT-CAR-06 B (D10.6) did: the browser spec stubs only `apps/web/e2e/carrier-fallback-fixtures.json`; `carrier-fallback-contract.unit.spec.ts` validates every stubbed answer against the `getCarrierAccountFallback` response schemas of `openapi.yaml` and checks the stubbed plan equals what the planner returns for the supertest account; `carrier-fallback-live.supertest.spec.ts` (HTTP + PostgreSQL, CI) asserts the real endpoint returns exactly that plan for the account with an open CREATE circuit.

## Author boundary and scope

A1 paths: `apps/api/src/carrier-fallback/**`, one import and one module entry in `apps/api/src/app.module.ts`, test registration in `apps/api/package.json`, `docs/product-spec/contracts/openapi.yaml`, generated `packages/contracts/src/openapi.ts`, type aliases in `packages/contracts/src/index.ts`, this Work Item, register row 38 and its traceability row.

In scope for A1: the scoped read, the per-capability decision, canonical errors and contracts. Out of scope: changing account state, executing a carrier call, health probing, the breaker, permission-profile grants, the checklist UI, settlement file import and any write.

B paths: `apps/api/src/carrier-fallback/**`, `apps/api/test-manifest/1700-carrier-fallback-live.txt`, `apps/web/src/features/carriers/fallback/**`, `apps/web/src/context/auth-events.ts` and its one emit effect in `apps/web/src/context/AuthContext.tsx` (identical to FEAT-COD-01 B's), one import and one element in `apps/web/src/app/settings/carriers/page.tsx`, `apps/web/src/tests/carrier-fallback.test.ts` and its entry in `apps/web/package.json`, `apps/web/e2e/carrier-fallback.interactions.spec.ts`, its stub answers `apps/web/e2e/carrier-fallback-fixtures.json` and its `testMatch` entry in `apps/web/playwright.interactions.config.ts`. In scope for B: D8 and D9. Out of scope: any write, the shipment detail entry point, settlement file import itself.

## Business rules and edge cases

- Session tenant only; a client-supplied merchant is never read. Empty carrier-account scope lists deny through the shared filter.
- Unsupported and unavailable are never interchanged (BR-AVL-02); an outage on an unsupported capability stays unsupported.
- A repeated GET is safe and changes nothing.
- No credential, vault reference or external account reference appears in the response.

## API, event and data impact

New read `GET /api/v1/carrier-accounts/{id}/fallback` returning `CarrierFallbackResponse`: `data.account_id`, `carrier_code`, `account_status`, `evidence_date` and 17 `capabilities` items, each with `capability`, `evidence`, `state` (API_READY, UNSUPPORTED, UNAVAILABLE), `channel` (API, MANUAL, FILE) and `reason`. No migration, event or outbox change. Existing operations are unchanged.

## WHERE (key files)

- `apps/api/src/carrier-fallback/fallback-plan.ts:36` — pinned matrix; `fallback-plan.ts:93` the per-capability decision.
- `apps/api/src/carrier-fallback/carrier-fallback.service.ts:50` — tenant and scope-qualified account read.
- `apps/api/src/carrier-fallback/carrier-fallback.controller.ts:21` — guarded route.
- `apps/api/src/carrier-fallback/carrier-fallback.filter.ts:35` — catch-all canonical error filter.
- `docs/product-spec/contracts/openapi.yaml:2576` — `getCarrierAccountFallback`; `openapi.yaml:4008` the `CarrierFallback*` schemas.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CAR-09-01 | A1. Plan Viettel Post, J&T, GHN claim, GHTK pickup and settlement for every carrier, including on a degraded account. | Each is UNSUPPORTED with reason PARTNER_CONFIRMATION_REQUIRED or UNVERIFIED and channel MANUAL, or FILE for settlement. None is API. An outage does not change it. | unit, decision table |
| AC-CAR-09-02 | A1. Plan a GHN action for an ACTIVE ACTION account, then for TESTING, DRAFT, legacy, no-environment, unknown, DEGRADED, EXPIRED, REVOKED, INVALID and observe-only accounts. | Only the first is API_READY. The others are UNAVAILABLE with MANUAL and the matching reason. Observe-only still reads tracking through the API. | unit, decision table |
| AC-CAR-09-03 | A1. An owner reads the fallback plan of an ACTIVE GHN account and a TESTING Viettel Post account with a chosen correlation ID, and repeats the read. | 200 with 17 capabilities, GHN create API and settlement FILE, Viettel Post all non-API. Metadata and header carry the correlation. No credential appears. The account is unchanged. | integration, HTTP + PostgreSQL |
| AC-CAR-09-04 | A1. A caller without a session, and a warehouse user without the permission, read the plan. | 401 UNAUTHENTICATED and 403 FORBIDDEN, each with meta.correlation_id and no data. | integration, HTTP |
| AC-CAR-09-05 | A1. Another shop's owner, a random ID and an Ops user scoped to a different account probe accounts; a malformed ID is sent. | The three probes return the same 404 RESOURCE_NOT_FOUND without the ID. The scoped user reads its own account. The malformed ID is 400 VALIDATION_ERROR. | integration, HTTP + PostgreSQL |
| AC-CAR-09-06 | A1. The route's filter receives a non-HTTP error holding a secret, a canonical error and a plain Nest error. | Non-HTTP gives 500 INTERNAL_ERROR with a fixed message. Every response is the canonical envelope with meta.correlation_id. No secret appears. | unit, filter |
| AC-CAR-09-07 | B. The breaker for one account and capability is open, or health reports the account degraded. | That capability is UNAVAILABLE with TEMPORARILY_UNAVAILABLE and MANUAL. Other accounts and capabilities are unaffected. | integration, HTTP + PostgreSQL |
| AC-CAR-09-08 | B. An operator opens the manual fallback checklist from shipment detail or the account screen. | The Vietnamese checklist names the reason and the portal or file steps, is keyboard accessible and never offers a blind API retry. | e2e, browser over contract-checked stubs + live API supertest (D10) |

## UI states

B. On SCR-CAR-01 and SCR-SHIP-01, show per capability "Dùng API", "Làm thủ công trên cổng hãng" or "Trao đổi bằng file" with the reason in Vietnamese. Distinguish "Chưa hỗ trợ" (unsupported) from "Tạm thời không dùng được" (unavailable). Loading, forbidden, not found and failure states show the correlation ID.

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — Explicit fallback read | Pinned matrix plus account state → guarded HTTP read → OpenAPI response. About 280 production lines. AC-01 through AC-06. |
| B — Live availability and checklist | Consume CAR-07/08 breaker and health, CAR-06 registry when merged; checklist UI. AC-07 and AC-08. |

- [x] T01 — Record D1–D7 and the acceptance matrix.
- [x] T02 — Write the A1 tests and observe RED on the decision table and filter.
- [x] T03 — Implement the route, decision and contract; tests GREEN.
- [x] T04 — B tests and implementation (D8, D9); RED then GREEN below.

## Constitution check

- [x] Tenant and scope are enforced server-side in the same query as the account ID; foreign and out-of-scope look missing.
- [x] No credential or reference leaves the server; errors carry no internal detail.
- [x] No money, no carrier call, no state change.
- [x] RED then GREEN captured for the unit rows; integration rows run in the isolated gate.

## Verify & RED

A1 writer receipt, 2026-12-02. RED and GREEN both ran from `apps/api`:

```sh
npx tsx --tsconfig tsconfig.json --test src/carrier-fallback/carrier-fallback.unit.spec.ts
```

| AC | Test location | Observed evidence |
|---|---|---|
| AC-CAR-09-01 | `carrier-fallback.unit.spec.ts` | RED with partner-confirmation cells read as verified: 1 failed. GREEN: pass. |
| AC-CAR-09-02 | `carrier-fallback.unit.spec.ts` | RED with the account state ignored: expected UNAVAILABLE/ACCOUNT_NOT_VERIFIED, got API_READY. GREEN: pass. |
| AC-CAR-09-06 | `carrier-fallback.unit.spec.ts` | RED with the filter limited to HttpException: the non-HTTP error escaped. GREEN: pass. |
| AC-CAR-09-03–05 | `carrier-fallback.supertest.spec.ts` | Written, typechecked, not run locally (no private database by rule). The controller runs it in the isolated gate. |
| AC-CAR-09-07 | `carrier-fallback-live.unit.spec.ts` | B. RED with the live signals ignored: 3 failed (open CREATE circuit read API_READY). GREEN: 3 pass; A1 unit spec still passes. |
| AC-CAR-09-07 | `carrier-fallback-live.supertest.spec.ts` | B. HTTP + PostgreSQL: an opened CREATE circuit and DEGRADED health on two accounts, a third unaffected. Written and typechecked; runs in the isolated gate. |
| AC-CAR-09-08 | `apps/web/src/tests/carrier-fallback.test.ts`, `apps/web/e2e/carrier-fallback.interactions.spec.ts` | B. Decoder and checklist unit: 3 pass. Interactions (stubbed transport, axe on the sheet): 4 passed, 0 failed, 0 skipped. RED with the 403 lock removed: the 403 test failed (second open read again and showed a 500). AC-08 names "browser + live API"; see D10. |
| AC-CAR-09-08 | round 2: `carrier-fallback.test.ts` | RED with the round-1 steps ("Nhập dữ liệu", "Cập nhật kết quả vào đơn trên Ship Dễ"): the new screen test failed. GREEN: 4 pass. |
| AC-CAR-09-08 | round 2: `carrier-fallback.interactions.spec.ts` | RED with the lock cleared on close: the reopened 403 sheet lacked `corr-403` (1 failed, 3 passed, on the new fixtures). GREEN with the lock keyed to the token: 4 passed, 0 failed, 0 skipped. |
| AC-CAR-09-08 | round 2: `carrier-fallback-contract.unit.spec.ts` | RED with the round-1 stubs (4 capabilities, error code `X`, an extra meta key): both tests failed (`$.meta.page: not allowed`, plan differs from the planner). GREEN: 2 pass. |
| AC-CAR-09-08 | round 2: `carrier-fallback-live.supertest.spec.ts` | The live answer for the open-CREATE account equals the fixture plan. Written and typechecked; runs in the isolated gate. |
| AC-CAR-09-08 | round 3: `carrier-fallback.test.ts` | RED with the round-2 checklist: the per-capability step-set test failed (no `checklist`) and the outage test failed on the unconditional "Thực hiện" step. RED with the round-2 `api.ts`: closing during a 403 body read returned null and the status callback carried no header code (1 failed, 6 passed). GREEN: 7 pass. |
| AC-CAR-09-08 | round 3: `carrier-fallback.interactions.spec.ts` | Create checklist starts with login, then the portal check, the stop when a waybill exists and the conditional create. GREEN: 4 passed, 0 failed, 0 skipped. |
| AC-CAR-09-08 | round 4: `carrier-fallback.interactions.spec.ts` | Harness now has the accounts and catalog tabs (the catalog unmounts the row). RED with the round-3 component-state lock: 403, close, catalog, accounts, reopen sent a second GET (undeclared HTTP 500), 1 failed. GREEN with the module-memory lock: 5 passed, 0 failed, 0 skipped. |
| AC-CAR-09-08 | round 4: `carrier-fallback.test.ts` | Lock store: keyed by token and account, first code kept, a body code never creates a lock, an auth change clears every lock, a late 403 or body for the old token never writes. GREEN: 8 pass. |

## Verification commands

```sh
pnpm contract:generate
pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-fallback/carrier-fallback.unit.spec.ts src/carrier-fallback/carrier-fallback.supertest.spec.ts
pnpm lint
pnpm format:check
pnpm typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-CAR-09 --file docs/product-spec/work-items/FEAT-CAR-09.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm test:specs
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach the AC-to-test mapping, the isolated supertest result and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

B review record:

- Round 1 on `c3dce2ab` (Codex): CHANGES_REQUIRED, three P1. (1) The file steps sent operators to "Nhập dữ liệu", which accepts only the branches template; the portal steps also named an order update screen that does not exist. Fixed: the steps keep the file unchanged and hand it, or the returned code, to a person (D9). (2) `close()` cleared the state holding the 403 correlation ID. Fixed: the lock holds the token and its correlation ID. (3) AC-08 lacked browser-to-live-API evidence. Fixed per D10: shared fixtures, OpenAPI contract test, live supertest equality.
- Round 2 on `e4fb3258` (Codex): CHANGES_REQUIRED, three P1. (1) Closing the sheet aborted the 403 body read, so a reopened sheet lost the lookup code. Fixed: the lock records the header correlation ID at the status line and `getFallback` never aborts the body read of a 403; the body ID fills the same lock. (2) The outage checklist said to check for the earlier request, then to perform the operation unconditionally (duplicate waybill risk). Fixed: every action step is conditional on the check (stop and record if found, act only if not), for all eight action capabilities. (3) The status-webhook steps told the operator to receive webhooks on the portal. Fixed: read the shipment's current status on the portal by waybill code and tell the order owner; all 17 capability step sets reviewed and pinned by a unit test (D9).
- Round 3 on `01989594` (Codex): CHANGES_REQUIRED, one P1. Switching carrier tabs unmounted the account rows and dropped the component-state 403 lock, so a reopened sheet read again and lost the lookup code. Fixed: the lock moved to a module-memory store keyed by (token, account id), read with `useSyncExternalStore`, cleared on every auth change and never written for a token other than the current session (D9).
- Round 4: pending.

## Residual limitations

B: the checklist opens from the accounts tab only; no browser journey runs against the live API in CI (D10); SCR-SHIP-01 follows when shipment detail has its carrier account. Circuits are per API process (CAR-08), so a plan reflects the circuits of the process that answers.


Until CAR-04 moves accounts to ACTIVE, every GHN and GHTK action capability reads "not verified": that is the true state, not a defect. Evidence is the documented matrix, not a per-account registry. Breaker and health inputs and the checklist UI are B.

## One read per repeated checklist open (2026-12-09)

"Phương án thủ công" sent a second fallback GET when activated twice before React re-rendered. The action now keeps an in-flight flag per token and ignores a repeat while the read is pending; closing the sheet, a token change or unmount clears it, so a later open reads again. `apps/web/e2e/carrier-fallback.interactions.spec.ts` activates the button twice in one task and asserts one read.
