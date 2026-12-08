# FEAT-AVL-01 — Know which carrier accounts and services can take a shipment

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-AVL-01` |
| Feature ID | `FEAT-AVL-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 44, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). A1 uses merged `FEAT-AUTH-06` sessions, `FEAT-RBAC-01` capabilities, the `FEAT-CAR-01` catalog, `FEAT-CAR-02` connected accounts and the `FEAT-ADR-01` canonical codes and body reader. Unmerged `FEAT-CAR-06` (capability registry), `FEAT-ADR-02` (carrier address mapping), `FEAT-QTE-01` (live quote) and `FEAT-SRC-01` (source order) are not used; each has a seam below. |
| Assigned author | `CLAUDE` (Plan + Slice A1); `MIMI` (Slice B, 2026-12-05; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | IN_REPO — SessionGuard, RbacSeedGuard, PermissionsGuard, `RbacService.getActorPermissions`, `isSessionUsable` from sessions, `accountScope` from carrier accounts, the carrier catalog tables, the FEAT-ADR-01 reference units and the FEAT-ADR-01 route-scoped JSON reader. No new dependency. |
| Risk | MEDIUM. A false AVAILABLE sends a parcel to a carrier that refuses it; a false UNSUPPORTED hides a usable carrier. Route input is administrative codes only; no recipient contact data is accepted. |
| Allowed paths | Slice B: `apps/web/src/features/serviceability/**`, `apps/web/src/app/shipping-options/serviceability/**`, `apps/web/src/tests/serviceability.test.ts`, `apps/web/e2e/serviceability.interactions.spec.ts`, this Work Item, its register row and `docs/product-spec/docs/00-control/TRACEABILITY.md`. A1 (merged): `apps/api/src/serviceability/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/src/addresses/address-body-parser.ts`, `apps/api/src/session/session.service.ts`, `apps/api/package.json`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-avl-01-b-serviceability-ui` |
| Pull Request | A1 merged. Slice B pending, proposed title `[FEAT-AVL-01] Slice B: shipping serviceability checker UI (SCR-QUOTE-01)`. |

## Business outcome

Before quoting, an order operator learns for each connected carrier account and service whether it can take this shipment: the route, the parcel size and weight, the COD amount and the declared goods. Every refusal names its reason, so the operator can fix the input, the account or pick another carrier. A timeout or a carrier outage is reported as unknown, never as "not supported", so a usable carrier is never hidden by a transient failure. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-AVL-01: route, service, parcel, COD and restricted-goods eligibility. FEAT-AVL-02 owns no-option recovery. |
| [BR-AVL-01…03 and the serviceability decision table](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | AVAILABLE only for the exact account, origin, destination, parcel, service and COD; timeout, auth error and outage never UNSUPPORTED; outcome per carrier response. |
| [UC-SHIP-01](../docs/02-business/USE-CASES.md) and [AC-AVL-01](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | Normalize address → serviceability → quote. Supported/rejected/timeout show AVAILABLE/UNSUPPORTED/UNKNOWN_ERROR. |
| [Internal API](../docs/05-api-integrations/INTERNAL-API.md) | `/shipping-options` holds serviceability; session-derived tenant; canonical error envelope. |
| [Carrier adapter](../docs/05-api-integrations/CARRIER-ADAPTER.md) and [capability matrix](../docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md) | `checkServiceability` is an adapter method; P/U capabilities return PARTNER_CONFIRMATION_REQUIRED. |
| [State machines](../docs/02-business/STATE-MACHINES.md) and [data dictionary](../docs/04-data/DATA-DICTIONARY.md) | Account ACTIVE/DEGRADED/EXPIRED…; `CarrierQuote.availability`; `QuoteRequest.input_hash`; parcel weight in grams, VND integers. |

## Decisions

Recorded by the author (Claude) on 2026-12-02 under the Operator's standing authorization. The Operator may override; each choice is local to the slices named.

1. **D1 — API and access.** `POST /api/v1/shipping-options/serviceability`, shop session, capability `shipment:quote_carrier` (checking options is part of quoting, so no new permission), platform admins denied. Read-only: the check persists nothing (the shared session guard may still record an expired session as EXPIRED before its 401, as on every session route), responses are `private, no-store`. POST keeps route data out of URLs and access logs. A POST response cannot become 304 (Express only revalidates GET and HEAD).
2. **D2 — Input.** Canonical GSO codes (`province_code`, optional `district_code` and `ward_code`) as returned by the FEAT-ADR-01 preview, parcel `weight_g` (required) with all three dimensions or none (the contract states this structurally: `oneOf` weight-only, whose dimension members are `false` schemas, or all three required, so the generated type rejects partial dimensions), `cod_amount_vnd` as an integer (0 for none) and a closed list of `goods_categories`. Codes are checked against the FEAT-ADR-01 reference units (its seed, not a copy), each well-formed code looked up on its own (a malformed sibling does not hide it): an unknown code is `NOT_FOUND`, a district outside the province or a ward outside the district (or, without a district, outside the province) is `INVALID`, on that inner field, judged only when both sides are well-formed known units. No free text and no recipient contact. Seam: once FEAT-SRC-01 merges, a later slice may accept a source order ID and read the same fields from it.
3. **D3 — Rule data.** An in-code, versioned seed (`AVL-A1-RULES-1`) per carrier: address level the carrier needs, maximum weight, longest side and COD, unserved provinces, goods refused on every service (`FLAMMABLE`) and goods refused on a service type (`BATTERY`, `LIQUID` on `FAST`). The values are UNVERIFIED placeholders, bound through the `ELIGIBILITY_RULES` token; every response names `rules_version`. Seam: FEAT-CAR-06 (capability registry) and FEAT-ADR-02 (coverage) replace them per account and environment in Slice A2.
4. **D4 — Outcome per option, decided in a fixed order.** (a) Account not ACTIVE or DEGRADED, or credentials past `expires_at`: `ACCOUNT_ACTION_REQUIRED`. (b) Unconfirmed capability, i.e. no rule set for the carrier or a service whose catalog evidence is not `VERIFIED_OFFICIAL`: `UNKNOWN_ERROR` / `PARTNER_CONFIRMATION_REQUIRED`. This precedes the rule checks because CARRIER-CAPABILITY-MATRIX.md (higher priority) requires PARTNER_CONFIRMATION_REQUIRED until partner confirmation, and the A1 placeholder limits are no evidence that such a service refuses a parcel. (c) An address level the carrier needs is missing: `INPUT_REQUIRED` naming each missing field. (d) Rule violations: `UNSUPPORTED` listing every broken rule in a fixed order. (e) DEGRADED account: `UNKNOWN_ERROR` / `CARRIER_DEGRADED`. (f) Otherwise the carrier decides: supported is `AVAILABLE`, explicit rejection `UNSUPPORTED`, timeout or provider error `UNKNOWN_ERROR`, auth error `ACCOUNT_ACTION_REQUIRED`. Conflict noted: BR-AVL-02 lists auth errors under UNKNOWN_ERROR while the decision table says ACCOUNT_ACTION_REQUIRED; A1 follows the more specific table, and both keep auth errors out of UNSUPPORTED. A malformed request is a 400, not a per-option INPUT_REQUIRED.
5. **D5 — Carrier seam.** `SERVICEABILITY_PROBE` (the adapter's `checkServiceability`). No live adapter is merged, so A1 binds `UnconnectedProbe` and an option that passes every local check is `UNKNOWN_ERROR` / `CARRIER_CHECK_UNAVAILABLE`: nothing is AVAILABLE in production until a real adapter is bound (FEAT-QTE-01 or the adapter slices). Carriers are asked only after the database snapshot commits, in parallel, each within 5 seconds; a throw is `CARRIER_UNAVAILABLE`, a late answer `CARRIER_TIMEOUT`. Adapters deliver their answer through an `answer` callback, called synchronously from the callback that receives the carrier response, and the deadline is judged inside that call: in one JS thread a promise observer can only timestamp a settle in a later callback, which another adapter's blocking work can delay. Each probe starts in its own macrotask with its own deadline and timer; an overdue answer is a timeout even if it comes before the timer runs, and a timely answer stays timely whatever runs afterwards. Adapters must not block the event loop; a throw, rejection, or returned promise that settles without an answer is a provider error; each probe receives its own deep-frozen plain-data copy of the request (a JSON round trip: the credential expiry is an ISO string and no Date, Map, Set or typed array can be shared), the first `answer` call claims the probe before reading its argument (a re-entrant call, e.g. from a `kind` getter, is ignored), then the outcome is validated and snapshotted into a new frozen object inside that call (an unknown kind is a provider error), so mutating it afterwards changes nothing, so one slow carrier never blocks or downgrades another.
6. **D6 — Accounts in scope.** One RepeatableRead transaction re-reads the session with the guard's own validity rules (`isSessionUsable`: ACTIVE, not revoked, unexpired, within the inactivity limit; else 401 `SESSION_INVALID` with `next_action: LOGIN`), the user, the permissions (`getActorPermissions`) and the live grants, the accounts and the catalog services. The endpoint is read-only, so these are ordinary reads: `lockAndAuthorizeActor`'s FOR UPDATE locks would serialize every shop on the system role rows and can deadlock with role deletion. It the accounts and the catalog services. Accounts use the FEAT-CAR-02 list rule (`accountScope`: owners see all, others only granted warehouses and accounts, an empty scope sees none), legacy rows without an environment are excluded, at most 20 accounts, ordered by creation then ID, services by code. Every query carries the session's `merchant_id`.
7. **D7 — Exact-input binding.** Each option carries `input_hash`, the SHA-256 of account, service and normalized inputs (goods sorted and de-duplicated), so a later quote or selection can prove it uses the same inputs (BR-AVL-01). Hashes are taken from a frozen copy of the submitted input before any carrier is asked. A1 sets no expiry: BR-AVL-03 expiry belongs to the quote (FEAT-QTE-02).
8. **D8 — Errors.** The FEAT-ADR-01 JSON reader is generalized (`registerRouteJsonReader`, shared with FEAT-SUP-01) and registered for this route in `applyBodyParsers` before the global parser: malformed or non-JSON bodies give 400 `body`/`INVALID_JSON`, over 16 KiB gives 413, both canonical with `meta.correlation_id`. The catch-all filter passes a payload only when `code`, `message`, `retryable` (and any `next_action`) are well-formed, keeps only canonical members (field errors rebuilt from string `field`, `code`, `message`; other entries dropped; a 401 `SESSION_INVALID` without `next_action` gets `LOGIN`), writes with `res.end` and `private, no-store` so no ETag is added, maps other 4xx to `HTTP_ERROR` and anything else to retryable 503 `SERVICE_UNAVAILABLE`, logging the class name only as a structured console line (`formatStructuredLog`; production Nest logging is off). The correlation id is logged only when it is a UUID; any other client-chosen value is replaced by `withheld:<fresh UUID>` (not a hash, so it cannot be linked back).
9. **D9 — HTTP spec database.** The HTTP + PostgreSQL spec uses the injected `DATABASE_URL`; only when `GITHUB_ACTIONS` is `true` (CI copies `.env.example`, does not export `DATABASE_URL` and starts its own PostgreSQL on localhost:5433) does it fall back to that runner URL. Anywhere else, `CI=1` included, it fails fast with `[FAIL_CLOSED]` when the URL is missing, unparseable, not `postgres:`/`postgresql:`, or lacks a host or database name, so it never writes fixtures to a developer database.

## Out of scope

Persisting quote requests or results, prices, expiry, routing and recommendation (FEAT-QTE-*, FEAT-SEL-*), live carrier adapters, the capability registry, carrier address mapping, no-option recovery (FEAT-AVL-02) and UI. Each has a later slice below or another feature.

## Business rules and edge cases

- Only a carrier answer makes an option AVAILABLE; local rules can only refuse or defer (BR-AVL-01).
- Timeout, provider error, outage, degraded account and unconfirmed capability are UNKNOWN_ERROR, never UNSUPPORTED (BR-AVL-02).
- A rule at its exact limit passes; one unit over fails. All violations are listed, not only the first.
- Equal inputs give equal options, reasons and hashes in the same order. Submitted values never appear in errors or logs.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-AVL-01-01 | A1. The body has unknown fields, wrong types, bad codes, partial dimensions, a negative COD, unknown goods, or is not an object. | Field errors only, one unnamed entry per object with unknown fields, no submitted value echoed. | unit |
| AC-AVL-01-02 | A1. The account is TESTING, DRAFT, INVALID, EXPIRED, REVOKED, legacy, past expires_at or DEGRADED. | ACCOUNT_ACTION_REQUIRED before any rule; DEGRADED is UNKNOWN_ERROR unless a rule refuses. | unit |
| AC-AVL-01-03 | A1. A carrier needs a district or ward that is missing, or a province is unserved. | INPUT_REQUIRED naming each missing field, or UNSUPPORTED ROUTE_NOT_SERVED. | unit |
| AC-AVL-01-04 | A1. Weight, longest side or COD is at or over a limit, or goods are prohibited or not allowed on the service type. | At the limit passes; over lists every violation in a fixed order as UNSUPPORTED. | unit |
| AC-AVL-01-05 | A1. The carrier supports, rejects, times out, throws, fails auth or is unconfirmed. | AVAILABLE, UNSUPPORTED, UNKNOWN_ERROR, UNKNOWN_ERROR, ACCOUNT_ACTION_REQUIRED, UNKNOWN_ERROR; never UNSUPPORTED without a rejection. | unit |
| AC-AVL-01-06 | A1. The same inputs are sent in another goods order, then one input changes. | Same input_hash; any change of account, service, route, parcel or COD gives a new hash. | unit |
| AC-AVL-01-07 | A1. A permitted user checks two accounts; one carrier call throws. | One RepeatableRead read of permission, grants, accounts and services; carriers asked after commit; only that option is UNKNOWN_ERROR. | unit |
| AC-AVL-01-08 | A1. The actor lacks shipment:quote_carrier or is a platform admin. | 403 FORBIDDEN before any account or service is read. | unit |
| AC-AVL-01-09 | A1. An owner checks a shipment while the carrier supports, times out or rejects, and with COD over the limit. | 200 AVAILABLE, UNKNOWN_ERROR, UNSUPPORTED; over-limit COD is UNSUPPORTED without a carrier call; private no-store; no rows written. | integration, HTTP + PostgreSQL |
| AC-AVL-01-10 | A1. Users of shop A and shop B and an operator without account grants check the same shipment. | Each sees only own-shop accounts; the operator gets an empty list. | integration, HTTP + PostgreSQL |
| AC-AVL-01-11 | A1. No session, or a role without shipment:quote_carrier. | 401 or 403 in the canonical envelope with meta.correlation_id and no data. | integration, HTTP + PostgreSQL |
| AC-AVL-01-12 | A1. Bad fields, malformed or non-JSON body, null, or a body over 16 KiB. | 400 VALIDATION_ERROR with fields or 413, canonical, no echo; a corrected request succeeds. | integration, HTTP |
| AC-AVL-01-13 | A2. Rules come from the capability registry and carrier coverage for the account and environment. | Results name the registry version; an account without evidence is UNKNOWN_ERROR. | integration, HTTP + PostgreSQL |
| AC-AVL-01-14 | A3. A real carrier adapter answers supported, rejected, times out or fails auth. | The adapter outcome maps as in AC-05 with sanitized evidence kept. | integration, adapter mock |
| AC-AVL-01-15 | B. An operator checks options on `/shipping-options/serviceability` (SCR-QUOTE-01). | Each option shows its status and Vietnamese reasons; `UNKNOWN_ERROR` is never shown as `UNSUPPORTED`; partial parcel dimensions are blocked before submission; `403` and `401` are handled cleanly. | unit + Playwright Chromium + axe |

## WHERE (key files)

- `apps/api/src/serviceability/evaluate.ts:74` — precedence (D4); `:97` carrier answer mapping; `:115` input hash (D7).
- `apps/api/src/serviceability/eligibility-rules.ts:62` — A1 rule seed (D3).
- `apps/api/src/serviceability/serviceability-input.ts:162` — body validation; `:105` address consistency (D2).
- `apps/api/src/serviceability/serviceability-probe.ts:46` — answer-callback seam; `:59` unconnected probe; `:82` plain-data request; `:109` deadline and outcome snapshot (D5).
- `apps/api/src/serviceability/serviceability.service.ts:52` — hashes, then evaluation after commit; `:116` one-snapshot authorization and scope (D6).
- `apps/api/src/serviceability/serviceability.controller.ts:43` — route and guards (D1); `serviceability-exception.filter.ts:37` — canonical filter; `:9` correlation id for logs (D8).
- `apps/api/src/body-parsers.ts:17` and `apps/api/src/addresses/address-body-parser.ts:68` — route-scoped reader (D8).
- `docs/product-spec/contracts/openapi.yaml:2685` — operation; `:3311` schemas.

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — Deterministic eligibility and check API (merged) | Pure evaluator over the rule seed and the catalog, probe seam, one guarded read-only endpoint, OpenAPI and generated types. AC-01 to AC-12. |
| A2 — Registry-backed rules | Read rules from the FEAT-CAR-06 capability registry and FEAT-ADR-02 coverage per account and environment; accept a FEAT-SRC-01 source order. AC-13. |
| A3 — Live carrier answers | Bind the GHN adapter's `checkServiceability` to the probe seam with sanitized evidence (with FEAT-QTE-01). AC-14. |
| B — Quote screen (this branch) | SCR-QUOTE-01 `/shipping-options/serviceability` shows per-account/service options, Vietnamese reasons, unknown-vs-unsupported separation, and carrier-account recovery links. AC-15. |

- [x] T01 — Record D1–D9 and the slice plan.
- [x] T02 — Write the A1 unit specs and observe RED.
- [x] T03 — Implement A1 and the contract; unit specs GREEN; write the HTTP spec.
- [x] T04 — Isolated gate ran the HTTP spec and A1 merged.
- [x] T05 — Slice B: implement `/shipping-options/serviceability` UI (`serviceability-api.ts`, `ServiceabilityPanel.tsx`, `app/shipping-options/serviceability/page.tsx`), unit tests (`serviceability.test.ts`), and Playwright Chromium + axe suite (`serviceability.interactions.spec.ts`).

## Verify & RED

From `apps/api`: `bun test ./src/serviceability/evaluate.unit.spec.ts ./src/serviceability/serviceability.service.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-AVL-01-01–06 | `apps/api/src/serviceability/evaluate.unit.spec.ts` | RED (2026-12-02, Claude): with timeout mapped to UNSUPPORTED and the address-level and rule steps removed from `precheck`, AC-02 to AC-05 failed (2 pass, 4 fail). GREEN: 6 pass, 0 fail. |
| AC-AVL-01-07–08 | `apps/api/src/serviceability/serviceability.service.unit.spec.ts` | GREEN: 2 pass, 0 fail (call order, carrier isolation and denial before reads). |
| AC-AVL-01-09–12 | `apps/api/src/serviceability/serviceability.supertest.spec.ts` | Written and type-checked, not run locally (needs an injected PostgreSQL). Run by the isolated gate: `bun test ./src/serviceability/serviceability.supertest.spec.ts`. |
| AC-AVL-01-15 | `apps/web/src/tests/serviceability.test.ts`, `apps/web/e2e/serviceability.interactions.spec.ts` | Unit tests verify weight-only vs full-dimensions builder (rejecting partial dimensions) and closed-schema `ServiceabilityResult` decoding; Playwright Chromium + axe suite verifies AVAILABLE/UNKNOWN_ERROR/UNSUPPORTED/INPUT_REQUIRED rendering (never showing UNKNOWN_ERROR as unsupported), axe 0 violations, client-side partial-dimension guard, safe `403`, and `401` session end. |

## Verification

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-AVL-01 --file docs/product-spec/work-items/FEAT-AVL-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
BASE_SHA=$(git merge-base HEAD origin/main) pnpm test:specs
pnpm format:check
pnpm lint
pnpm typecheck
pnpm contract:generate
pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/serviceability/evaluate.unit.spec.ts src/serviceability/serviceability.service.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/serviceability/serviceability.supertest.spec.ts
pnpm ai:check
git diff --check origin/main...HEAD
```

## Residual limitations

The rule seed is unverified and coarse (carrier level, three goods restrictions); A2 replaces it. With no adapter bound, production never returns AVAILABLE, which is correct under BR-AVL-01 but means the endpoint only filters and explains until A3. The HTTP spec has not run outside the isolated gate.

## Field error verification

On `/shipping-options/serviceability`, "Kiểm tra khả năng phục vụ" is no longer disabled by invalid input, because a disabled button left keyboard and pointer users with no response. A rejected submit still sends nothing. It marks the fields behind the `role="alert"` message `aria-invalid`, ties them to it through `aria-describedby` and moves focus to the first one: the origin or destination province, the weight, the missing or invalid dimensions, COD, or the goods checkboxes. `buildServiceabilityInput` also returns those field names; its messages and rules are unchanged. Fixing the input clears the marks. `apps/web/e2e/serviceability.interactions.spec.ts` covers an empty origin province and partial dimensions (which are still blocked before submission, AC-AVL-01-15). Both cases failed on the original build and the spec passed 4/4 after the fix. Typecheck, Biome and Oxlint on the changed files and `bun test ./src/tests/serviceability.test.ts` passed. Every changed path is in the Slice B Allowed paths.
