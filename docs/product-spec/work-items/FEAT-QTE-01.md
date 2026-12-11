# FEAT-QTE-01 — Ask every eligible carrier account for a live quote at once

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-QTE-01` |
| Feature ID | `FEAT-QTE-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 46, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses `FEAT-CAR-02` A1 account storage and scope helpers present on main (`apps/api/src/carrier-accounts`, imported read-only). No code from the unmerged `FEAT-CAR-06`, `FEAT-CAR-07`, `FEAT-CAR-08` or `FEAT-SRC-01` branches. |
| Assigned author | `CLAUDE` (Plan + Slice A1); `MIMI` (Slice B, 2026-12-06; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A quote can leak another tenant's account, one slow carrier can stall the screen, or a timeout can be shown as "route unsupported". |
| Allowed paths | Slice B: `apps/web/src/features/live-quotes/**`, `apps/web/src/app/shipping-options/quotes/**`, `apps/web/src/tests/live-quotes.test.ts`, `apps/web/e2e/live-quotes.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1: `apps/api/src/quotes/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/package.json`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-qte-01-b-live-quotes-ui` |
| Implementation checkout | Slice B: `.worktrees/20261206-mimi-delivery` from `origin/main` at `dc4e465ca`. A1: `.worktrees/qte01-a1`. |
| Pull Request | A1 merged. Slice B pending, proposed title `[FEAT-QTE-01] Slice B: parallel live carrier quotes UI (/shipping-options/quotes)`. |

## Business outcome

An order operator can ask all of the shop's connected carrier accounts for a price on one parcel and route in a single request. Each account answers on its own clock. A slow or broken carrier is reported as an unknown result for that account only, and the others' prices arrive within the quote budget. This is the fan-out under UC-SHIP-01 and the input to normalized quotes (FEAT-QTE-02) and snapshots (FEAT-QTE-03). [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-SHIP-01](../docs/02-business/USE-CASES.md#uc-ship-01-find-shipping-options)

## Source references

| Authority in precedence order | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-QTE-01 "Query eligible connected accounts with timeout isolation". QTE-02 owns components/VAT/SLA/expiry normalization, QTE-03 owns snapshots. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | "Quote/select carrier": Owner, Ops manager and Order operator act; CS and Finance view; Warehouse denied. Seeded as `shipment:quote_carrier`. |
| [BR-AVL-01, BR-AVL-02](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md#address-and-availability) | An answer is valid only for the exact account, origin, destination, parcel, service and COD. Timeout, auth error and outage are never UNSUPPORTED. |
| [Quote state machine](../docs/02-business/STATE-MACHINES.md#quote) and [Quote data dictionary](../docs/04-data/DATA-DICTIONARY.md#quote) | REQUESTED → AVAILABLE / UNSUPPORTED / UNKNOWN_ERROR; availability enum adds ACCOUNT_ACTION_REQUIRED. Fees are integer VND. |
| [NFR targets](../docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md#nfr-targets) and [system architecture](../docs/06-architecture/SYSTEM-ARCHITECTURE.md) | Quote aggregation presents partial results within a configured budget, default 8 seconds, with missing/unknown carriers explicit. |
| [Carrier adapter contract](../docs/05-api-integrations/CARRIER-ADAPTER.md) | One canonical `getQuotes` per account; adapters keep provider payloads; domain owns permission and routing. |
| [Internal API](../docs/05-api-integrations/INTERNAL-API.md) and [OpenAPI](../contracts/openapi.yaml) | `/shipping-options` holds serviceability and quotes. Canonical error envelope with `meta.correlation_id`. |
| [AC-AVL-01](../docs/08-testing/ACCEPTANCE-AND-E2E.md#ac-avl-01) | Supported/rejected/timeout map to AVAILABLE/UNSUPPORTED/UNKNOWN_ERROR and timeout never becomes unsupported. |
| [Register](../docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv) and [traceability](../docs/00-control/TRACEABILITY.md) | Order 46. Traceability row added for FEAT-QTE-01 A1. |

## Preconditions and dependencies

Main carries `carrier_accounts` with `environment`, `warehouse_id` and `status`, and `accountScope()` that turns live user grants into a row filter. The `shipment:quote_carrier` permission is seeded for OWNER, OPS_CSKH and ACCOUNTANT. No carrier adapter is deployed: CAR-04/06/07/08 are unmerged. A1 therefore defines the adapter seam and binds a client that answers `ADAPTER_UNAVAILABLE` until real adapters land.

## Decisions and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. The author recorded these decisions under the operator's standing authorization; each may be overridden in review.

1. **D1 — Route.** `POST /api/v1/shipping-options/live-quotes`, synchronous 200. INTERNAL-API puts quotes under `/shipping-options`; the existing `POST /orders/{id}/shipping-options` is the order-bound 202 command that needs FEAT-SRC-01 orders and QTE-03 snapshots, so it stays untouched. The request is a read with no external effect: no Idempotency-Key and nothing persisted.
2. **D2 — Eligibility.** An account is eligible when it belongs to the session tenant, its status is ACTIVE (case-insensitive, so legacy `active` rows count), it has an environment (CAR-02 connected, same rule as the CAR-02 list), and it lies inside the caller's live account scope through CAR-02 `accountScope()`. An empty scope yields no accounts. Optional `account_ids` only narrows this set; foreign or out-of-scope IDs are silently absent, never an error that confirms existence. At most 25 accounts are asked; `truncated` says when more were eligible.
3. **D3 — Timeouts.** Every account call starts at once. Each gets `min(6 s per account, budget left)` where the 8 s budget is measured from request receipt and bounds the eligibility transaction and the carrier fan-out. Receipt is stamped as `quoteReceivedAt` by the route-scoped body reader (D8), the first code that sees the request; a module-local middleware stamps it before the guards when the reader is absent. The fan-out races the adapter against its own timer and aborts the adapter's `AbortSignal`, so an adapter that ignores the abort still cannot hold the response. A budget already spent asks no carrier. Receipt is stamped before the body is read, so body upload time counts, and the session and permission checks that follow cannot be interrupted but their time counts too. Errors raised before the controller runs (body reader, session and permission guards) keep their own status and code regardless of elapsed time; QUOTE_BUDGET_EXHAUSTED is only produced by the quote handler. So a guard's 401, 403 or SERVICE_UNAVAILABLE stands even after the budget. When the guards allow the request, the controller first validates the body in memory (400 VALIDATION_ERROR whatever the time left), then checks the time left from receipt; if body reading and the checks spent it (nothing left, <= 0 ms), it answers 503 QUOTE_BUDGET_EXHAUSTED (retryable) at once, with no carrier call and without resolving the actor or opening a transaction. With under 2 ms left no transaction can fit a 1 ms connection wait plus a 1 ms timeout, so the service opens none and answers the same 503 once the budget is spent. The eligibility read then gets only the time left, split so Prisma's `maxWait` (min(a quarter, 1 s)) plus `timeout` never exceed it: Prisma itself abandons the connection wait or rolls the transaction back and frees the connection by the deadline. A non-4xx transaction failure is classified by the transaction's own clock: it maps to 503 QUOTE_BUDGET_EXHAUSTED when P2028 is the error or in its `cause` chain, or when it arrives at or after `start + timeout` (the earliest moment Prisma's timeout can fire, never later than the receipt deadline). That covers a P2028 that `RbacService` wrapped as SERVICE_UNAVAILABLE without a cause; no account list exists yet to mark. A 4xx from the read (403 FORBIDDEN) keeps its status, a SERVICE_UNAVAILABLE that arrives earlier keeps its code, and any other earlier failure (a Prisma or driver error) becomes 503 SERVICE_UNAVAILABLE (retryable) with a structured log line carrying only the error's class name. A budget spent after the read marks every account UNKNOWN_ERROR TIMEOUT. Circuit breaking and bulkheads stay with FEAT-CAR-08.
4. **D4 — Adapter seam.** `CarrierQuoteClient.quote(account, request, signal)` behind the `CARRIER_QUOTE_CLIENT` token. The production binding is `UnconfiguredCarrierQuoteClient`, which rejects with `ADAPTER_UNAVAILABLE` (UNKNOWN_ERROR). No price is ever invented. Tests bind a stub; no network call exists in A1.
5. **D5 — Availability vocabulary.** Results use the data-dictionary enum (AVAILABLE, UNSUPPORTED, UNKNOWN_ERROR, ACCOUNT_ACTION_REQUIRED) plus a `reason_code` (TIMEOUT, PROVIDER_ERROR, INVALID_RESPONSE, ADAPTER_UNAVAILABLE, NO_MATCHING_SERVICE or the carrier's code). The controller's suggested OK/TIMEOUT/UNAVAILABLE/REJECTED was mapped onto the specified enum rather than adding a second vocabulary. Adapter output is untrusted: a non-integer, negative or oversized fee makes the whole account INVALID_RESPONSE.
6. **D6 — Consistency and connections.** Permissions, grants and account rows are read in one RepeatableRead transaction that closes before any carrier is asked, so slow carriers never hold a database connection.
7. **D7 — Errors.** The module has its own catch-all filter. An HTTP error passes through only when its `code` and `message` are strings and `retryable` is a boolean (well-formed `fields` and `next_action` follow); any other HTTP error keeps its status under a generic HTTP_ERROR. Anything else is 500 INTERNAL_ERROR without detail. `meta.correlation_id` always matches the response header. Validation `fields` entries are rebuilt from the documented keys `field`, `code` and `message`, so no submitted value is echoed. The log is a `formatStructuredLog` line on `console.error` (production runs Nest with `logger: false`) and carries only the class name of a thrown `Error`, read from its prototype so an own `constructor` property cannot supply it, else the value's `typeof`; never the message or the writable instance `name`. Log lines (the filter's and the eligibility-read failure's) carry the correlation ID only when it is a UUID; any other client-supplied value, which could be a phone number, is logged as `withheld:<fresh randomUUID()>`, never verbatim or hashed. The response header and `meta.correlation_id` are unchanged.
8. **D8 — Body reader.** The route reads its own body before the global JSON parser, following `address-body-parser.ts` on main, so parser failures keep the canonical envelope. Only uncompressed `application/json` (optional `charset=utf-8`) up to 16 KiB is read. A malformed, empty, non-JSON or compressed body is 400 VALIDATION_ERROR, which makes the global parser's 415 unreachable; an oversized one is 413 PAYLOAD_TOO_LARGE. Both answer before authentication with `meta.correlation_id`. `registerQuoteBodyParser(app)` sits in `applyBodyParsers` (`apps/api/src/body-parsers.ts`) next to `registerAddressBodyParser(app)`, ahead of the global JSON parser, so `main.ts` and HTTP specs share the production order.
9. **D9 — Carrier output and contract.** `expires_at` must be null or a full RFC 3339 date-time with any number of fractional-second digits; a date-only value or an impossible date such as 2026-02-30 (checked by round-tripping the UTC components) is malformed. Second 60 is valid only as a real leap-second position, 23:59:60 UTC after applying the offset on June 30 or December 31; any other `:60` is INVALID_RESPONSE. A carrier `reason_code` must be a string matching the declared code pattern. Any malformed field makes that account UNKNOWN_ERROR INVALID_RESPONSE and is never passed through. OpenAPI expresses all-or-none parcel dimensions with `dependentRequired`, declares 413 and the 503 `RbacSeedGuard` answers while the permission catalog initializes, and the supertest uses the injected `DATABASE_URL`, falls back to the CI runner's localhost:5433 database only when `GITHUB_ACTIONS` is `true` (CI does not export `DATABASE_URL`), and otherwise fails fast with `[FAIL_CLOSED]` (FEAT-CLP-01 D11).

## Author boundary and scope

In scope: the route, input validation, eligibility read, parallel fan-out with per-account and overall timeouts, result classification, error envelope, OpenAPI contract and generated types, unit and HTTP + PostgreSQL tests.

Out of scope: real carrier adapters and credential unsealing (CAR-04/06), circuit breaker and health (CAR-07/08), fee components, VAT, SLA, pickup window and expiry normalization (QTE-02), persisted requests or snapshots and `input_hash` (QTE-03), recommendation (SEL), address normalization, the order-bound command, and the SCR-QUOTE-01 screen (Slice B).

## Business rules and edge cases

- BR-AVL-02: a timeout, thrown error, malformed answer or missing adapter is UNKNOWN_ERROR with a reason; only an explicit carrier rejection or an empty service match is UNSUPPORTED.
- BR-AVL-01: every result names its account; the request echoes nothing that could be mistaken for another account's inputs.
- Money is integer VND on input (`declared_value_vnd`, `cod_amount_vnd`) and output (`total_fee_vnd`).
- Validation errors name fields only and never echo submitted values. Unknown body fields, including a client `merchant_id`, are rejected.
- Repeating the request asks the carriers again; nothing is cached or stored.

## API, event and data impact

`POST /api/v1/shipping-options/live-quotes` with `LiveQuoteRequest` returns `LiveQuoteResponse` `{ data: { results[], truncated }, meta: { correlation_id } }`. Errors: 400 VALIDATION_ERROR (including unreadable bodies, D8), 401 session, 403 FORBIDDEN, 413 PAYLOAD_TOO_LARGE, 500 INTERNAL_ERROR, 503 SERVICE_UNAVAILABLE while the permission catalog initializes, when a guard's permission read fails, or when the eligibility transaction fails with a non-4xx error before its timeout, or QUOTE_BUDGET_EXHAUSTED (only from the quote handler) when the guards allow the request but the budget (counted from receipt, body reading included) runs out before any carrier is asked (D3). Errors raised before the controller keep their own status and code regardless of elapsed time. No migration, event, job or persisted row. Existing operations are unchanged.

## WHERE (key files)

- `apps/api/src/quotes/quote-fanout.ts:138` — parallel fan-out and budget; `quote-fanout.ts:90` per-account race, abort and classification.
- `apps/api/src/quotes/live-quotes.service.ts:45` — permission, grants and eligible accounts in one snapshot.
- `apps/api/src/quotes/carrier-quote-client.ts:46` — adapter seam and the unconfigured production binding.
- `apps/api/src/quotes/quote-body-parser.ts` — route-scoped body reader and receipt stamp (D3, D8), registered in `apps/api/src/body-parsers.ts`.
- `apps/api/src/quotes/quote-input.ts:70` — input validation; `live-quotes.controller.ts:47` route; `quotes-error.filter.ts:57` envelope.
- `docs/product-spec/contracts/openapi.yaml:2636` — `getLiveQuotes` and `LiveQuote*` schemas.

## Acceptance matrix

AC IDs are local to this plan. Each ID names one executable test.

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-QTE-01-01 | A1. Three accounts: one answers at 100 ms, one never answers and ignores abort, one fails at 50 ms; per-account timeout 1 s. | All three are asked at t=0. The call settles at exactly 1 s: AVAILABLE in 100 ms, UNKNOWN_ERROR TIMEOUT with its signal aborted, UNKNOWN_ERROR PROVIDER_ERROR, never UNSUPPORTED. | unit, fake timers |
| AC-QTE-01-02 | A1. 7.5 s of the 8 s budget is spent before fan-out; later the budget is fully spent. | A hung account times out after the 0.5 s left, not its 6 s ceiling. With no budget left no carrier is called and the result is TIMEOUT. | unit, fake timers |
| AC-QTE-01-03 | A1. Adapter answers quoted, unsupported, account action, adapter missing, fractional fee, or only non-requested services. | AVAILABLE, UNSUPPORTED, ACCOUNT_ACTION_REQUIRED, UNKNOWN_ERROR ADAPTER_UNAVAILABLE, UNKNOWN_ERROR INVALID_RESPONSE, UNSUPPORTED NO_MATCHING_SERVICE; options are empty unless AVAILABLE. | unit, classification |
| AC-QTE-01-04 | A1. Body has fractional COD, half the dimensions, a script in a ward code, a client merchant_id, or a malformed account ID. | 400 VALIDATION_ERROR naming the field, with no submitted value in the error. | unit, input |
| AC-QTE-01-05 | A1. A non-HTTP error with secret-looking text reaches the filter. | 500 INTERNAL_ERROR with request correlation, a fixed message and no detail. | unit, filter |
| AC-QTE-01-06 | A1. Owner with two ACTIVE accounts and one TESTING account; one ACTIVE account hangs. | 200 within the budget with exactly the two ACTIVE accounts: one AVAILABLE with integer VND fee, one UNKNOWN_ERROR TIMEOUT. Body correlation equals the header. | integration, HTTP + PostgreSQL |
| AC-QTE-01-07 | A1. Tenant B's owner names tenant A's account in account_ids. | 200 with no results and no carrier asked about the foreign account. | integration, HTTP + PostgreSQL |
| AC-QTE-01-08 | A1. No session; WAREHOUSE and PLATFORM_ADMIN roles; OPS_CSKH with empty and with one-account scope. | 401 and 403 canonical errors with correlation and no data, never 503 QUOTE_BUDGET_EXHAUSTED, however long the guard took. Empty scope gives no results; scoped operator sees only the granted account. | integration, HTTP + PostgreSQL |
| AC-QTE-01-09 | A1. Owner sends a negative COD amount. | 400 VALIDATION_ERROR listing only cod_amount_vnd, correlation matches header, no carrier asked. | integration, HTTP |
| AC-QTE-01-10 | B. Operator submits parallel quote on `/shipping-options/quotes` with one AVAILABLE account and one UNKNOWN_ERROR TIMEOUT account, retries only the timed-out account, and handles 503 QUOTE_BUDGET_EXHAUSTED and 401 safely. | Keeps AVAILABLE options usable with integer VND, never labels TIMEOUT as unsupported, per-account retry sends `account_ids: [id]`, AxeBuilder 0 violations, safe 503/401 recovery without raw server text. | `apps/web/src/tests/live-quotes.test.ts` + `apps/web/e2e/live-quotes.interactions.spec.ts` |

## UI states

Slice B adds `/shipping-options/quotes` (SCR-QUOTE-01) inside `SessionScreen` showing one card per carrier account with availability, reason code and latency, keeping AVAILABLE options usable alongside UNKNOWN_ERROR accounts, offering per-account retry for UNKNOWN_ERROR without "unsupported" wording, empty-eligible-accounts state, truncation notice (>25 accounts), `503 QUOTE_BUDGET_EXHAUSTED`, forbidden (`403`), and signed-out (`401`) recovery states.

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — Parallel fan-out API (merged) | Route, eligibility, isolated timeouts, classification, contract. AC-01 through AC-09. |
| B — Shipping options screen (this branch) | Parallel live quotes UI at `/shipping-options/quotes` (SCR-QUOTE-01); AC-QTE-01-10. |
| Later | Real adapters bind `CARRIER_QUOTE_CLIENT` (CAR-04/06); circuit breaker wraps it (CAR-08); QTE-02 normalizes components; QTE-03 persists the chosen snapshot. |

- [x] T01 — Record D1–D9 and the matrix.
- [x] T02 — Write the A1 unit tests and observe RED.
- [x] T03 — Implement the module and contract; reach GREEN.
- [ ] T04 — Isolated HTTP + PostgreSQL run of `live-quotes.supertest.spec.ts` (controller gate).

## Constitution check

- [x] Every account read is scoped by session `merchant_id` and live grants; an empty scope denies; client tenant hints are rejected.
- [x] SessionGuard plus PermissionsGuard on the route, and the permission is re-read in the eligibility transaction.
- [x] No PII, credential or provider text in responses, errors or logs. No audit event: the read changes nothing.
- [x] Integer VND only. No external command, so no reconciliation is needed.
- [x] RED observed before GREEN on the unit rows.

## Verify & RED

A1 writer receipt, 2026-12-02. The unit file runs locally; the supertest runs in the isolated gate:

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/quotes/quotes.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/quotes/live-quotes.supertest.spec.ts
```

| AC | Test location | Observed evidence |
|---|---|---|
| AC-QTE-01-02 | `apps/api/src/quotes/quotes.unit.spec.ts` | RED: the first fan-out built the carrier call even with no budget left, `2 !== 1` calls. GREEN after the exhausted budget skipped the call. |
| AC-QTE-01-01 | same file | RED by mutation: awaiting the adapter instead of racing it against the timer left the run hung until it was killed at 30 s. GREEN with the race restored. |
| AC-QTE-01-01–05 | same file | GREEN: 5 passed, 0 failed. |
| AC-QTE-01-06–09 | `apps/api/src/quotes/live-quotes.supertest.spec.ts` | Written, not run locally: needs the isolated PostgreSQL gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-QTE-01 --file docs/product-spec/work-items/FEAT-QTE-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate && pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/quotes/quotes.unit.spec.ts src/quotes/live-quotes.supertest.spec.ts
pnpm lint && pnpm format:check && pnpm typecheck
git diff --check origin/main...HEAD
```

## Author checklist, review record and receipt

- [ ] Attach the AC-to-test mapping, isolated supertest result and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

No real carrier is reachable until adapters bind the client, so production answers are UNKNOWN_ERROR ADAPTER_UNAVAILABLE for every account. Quotes are not persisted or normalized beyond total fee per service. More than 25 eligible accounts are truncated, not paged.

## Field error verification

On `/shipping-options/quotes`, a rejected "Hỏi báo giá song song" now marks every field the check names (for example each missing or invalid GSO code) `aria-invalid`, ties it to the `role="alert"` message through `aria-describedby` and moves focus to the first one. Nothing is sent. A mark clears as soon as that field's value changes. `buildLiveQuotePayload` now names the rejected fields; its messages and rules are unchanged. `apps/web/e2e/live-quotes.interactions.spec.ts` covers an empty origin district and destination ward; it failed on the original build. Typecheck, `live-quotes.test.ts`, Biome and Oxlint passed, and the spec file passed 7/7 locally in Chromium.

### 2026-12-11: GHN live quote adapter

In `CARRIER_MODE=live`, GHN uses the configured connector environment and the scoped account's current credential, respecting the QUOTE capability gate (production requires verified account evidence). Service discovery uses both mapped districts; fee and optional EDD use the mapped districts and ward codes. GHN's districtless API needs full street addresses, which the quote request does not carry; those mappings return no price rather than defaulting the route. Service codes use `GHN_<service_id>` (request filters and routing overrides use those same codes); GHN fee and EDD calls use the returned `service_type_id`. Integer fee components must reconcile to the provider total; undeclared VAT remains unknown. EDD is optional and separately capability-gated. Other carriers and non-live modes keep the unconfigured adapter. No change to quote capture, snapshots, tenant scope, or provider evidence.

### 2026-12-11 — GHN quote slice B: two-tier routes

- Quote addresses accept an explicit null district and an optional street line. GHN's province/ward labels come from the active canonical reference snapshot; the ward must belong directly to that province. Effective carrier mappings supply the GHN v3 IDs. A missing street uses only the official ward and province names, so GHN can still refuse an ambiguous route; a rejection is not a verified price or a definitive serviceability result.
- Fee and service discovery compose each end independently (legacy or two-tier). Any two-tier end disables standalone lead time without discarding the fee. Create's service-discovery preflight also forwards the new-address text. Existing integer-VND and fan-out rules remain unchanged.

### 2026-12-11 — J&T Vietnam sandbox fee quote

- Reuse the scoped J&T transport and effective carrier-address mapping for one `JT_EXPRESS` quote. Only the sandbox connector is enabled in this slice. Keep the J&T total as basic integer VND; do not infer VAT, a fee split, delivery promise or validity period.
- Recognize the documented `data.price` in the connection test. Verify the mapping's provider values and authorized sandbox account before making a real call. J&T label reads, where already enabled, use the original successful booking reference; missing references keep the normalized fallback. No onboarding expansion or carrier-label activation is included.
