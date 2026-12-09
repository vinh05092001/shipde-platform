# FEAT-SEL-03 — Auto-routing: policy selection with deterministic fallback and override

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SEL-03` |
| Feature ID | `FEAT-SEL-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 51, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). A1 (#893, merged) carries `FEAT-QTE-01` A1 and `FEAT-SEL-01` A1: reuses their comparison (eligibility, badges, tie-breaks), route guards, body reader, fan-out and error filter. Slice A2 uses `FEAT-SEL-02` A1 (#767, merged): its weight versions, default profile, access rechecks, canonical filter and route-scoped body reader. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04); `GEMINI` (Slice B1, 2026-12-05; Slice B2, 2026-12-06; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A wrong pick routes a parcel to a dearer, slower or unbookable carrier; a silently ignored override would make the operator believe their choice stands. |
| Allowed paths | B1: `apps/web/src/app/settings/routing-policy/page.tsx`, `apps/web/src/features/routing-policy/routing-policy-api.ts`, `apps/web/src/features/routing-policy/RoutingPolicyPanel.tsx`, `apps/web/src/components/shell/navigation.ts`, `apps/web/src/tests/routing-policy.test.ts`, `apps/web/e2e/routing-policy.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A2: `apps/api/src/quotes/routing-*.ts`, the `snapshot` hook in `apps/api/src/quotes/live-quotes.service.ts` and the matching destructure in `live-quotes.controller.ts`, the weights argument of `compareQuotes` in `apps/api/src/quotes/quote-comparison.ts`, the controller line in `quotes.module.ts`, the path of `apps/api/src/recommendation-weights/weights-body-parser.ts` and one doc-comment sentence in `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/1451-routing-policy.txt`, `prisma/schema.prisma` (one model and one Merchant relation line), `prisma/migrations/20261206142000_feat_sel_03_routing_policy/`, `packages/contracts/src/index.ts`, `docs/product-spec/contracts/openapi.yaml`, generated `packages/contracts/src/openapi.ts`, this Work Item, its register row and one TRACEABILITY row. A1: `apps/api/src/quotes/routing-*.ts`, the `CODE` and `invalid` exports in `apps/api/src/quotes/quote-input.ts`, the route in `apps/api/src/quotes/quote-body-parser.ts` and `quotes.module.ts`, `apps/api/test-manifest/1450-routing-decision.txt`, `docs/product-spec/contracts/openapi.yaml`, generated `packages/contracts/src/openapi.ts`, this Work Item, its register row and one TRACEABILITY row. Field-error slice (09/12): `apps/web/src/features/routing-decision/RoutingDecisionPanel.tsx`, `apps/web/src/features/routing-decision/routing-decision-api.ts`, `apps/web/e2e/routing-decision.interactions.spec.ts`. |
| Reviewer | Self-review P0/P1 at exact pushed SHA (Operator standing waiver, 2026-12-05) |
| Branch | `feat/feat-sel-03-b2-routing-decision-ui` |
| Implementation checkout | B1: `.worktrees/20261205-sel03b-delivery` from `origin/main` `c8354700d`; B2: `.worktrees/20261206-mimi-delivery` from `origin/main` `6e165132d`. |
| Pull Request | A1: #893 (merged). A2: merged on main. B1: #1052 (merged). B2: #1133 merged at `97aa86039463af0c488eabef4b6d146b3973fa3c`. |

## Business outcome

For one parcel and route, Ship Dễ picks the carrier option a shop's routing policy prefers (cheapest, fastest or balanced), lists the exact order it would fall back to if that booking fails, and lets an operator override the pick with any other bookable option, so routing is automatic but never opaque or forced (DEC-006). [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-SHIP-02](../docs/02-business/USE-CASES.md)

## Source references

| Authority in precedence order | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SEL-03 "Policy selection with deterministic fallback and override". |
| [Baseline DEC-006](../docs/00-control/BASELINE-AND-DECISIONS.md) | Human selection and configurable auto-routing are both supported; recommendations remain explainable and overridable. |
| [BR-AVL-03, BR-SEL-01, BR-QTE-03](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Automatic routing selects only AVAILABLE, unexpired options; cheapest is total payable cost; an expired quote must be refreshed. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Quote/select carrier: Owner, ops, order operator. Enable auto-routing: Owner/ops manager (Slice A2). |
| [FEAT-SEL-01](FEAT-SEL-01.md) | Comparable options (D2), badges and tie-breaks (D3), score (D4). |
| [FEAT-SEL-02](FEAT-SEL-02.md) | Weight versions and the default profile (D2, D3), access rechecks (D5, D6), filter and body reader (D7), masked audit (D8). |

## Preconditions and dependencies

SEL-01 A1 provides `compareQuotes`: the bookable options of one live fan-out with CHEAPEST, FASTEST and BALANCED badges. No shop routing policy, quote snapshot (QTE-03) or shipment booking from a quote exists yet, and no carrier adapter is deployed, so production decisions are `NONE` until adapters bind.

## Decisions and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. The author recorded these decisions under the Operator's standing authorization; each may be overridden in review.

1. **D1 — Route and base.** `POST /api/v1/shipping-options/routing-decision` (`decideRoute`), synchronous 200: the `compareQuotes` read with the same body reader, guards, permission `shipment:quote_carrier`, account scope, budget and errors, plus a required `strategy` and an optional `override` in the body. Stacked on SEL-01 because the decision must route over the options SEL-01 already judged bookable; a separate eligibility rule would drift. The response keeps the per-account `results` so unavailable carriers stay explained.
2. **D2 — Policy.** `strategy` is `CHEAPEST`, `FASTEST` or `BALANCED` and selects the option holding that SEL-01 badge; only then is `source` `POLICY`. When options are eligible but none holds the requested badge (SEL-01 never gives FASTEST or BALANCED to an option without an SLA, so only untimed options under those strategies), the first option of the same D3 order (by fee) is selected with `source` `FALLBACK` and `reason_code` `NO_BADGE_HOLDER`: still deterministic and bookable, but never presented as the policy's choice. Decided in review round 1 (Codex P1) over returning `NONE`, which would hide a bookable option. A1 takes the policy from the request; a stored per-shop policy that Owner/ops managers enable (RBAC "Enable auto-routing") and SEL-02 weights for BALANCED are Slice A2.
3. **D3 — Deterministic fallback.** Every other eligible option is ranked behind the selection with the strategy's SEL-01 tie-breaks (lower fee, shorter SLA, then account creation and carrier order). Options without an SLA can be selected under CHEAPEST but rank after every timed option, by fee, under FASTEST and BALANCED. The final key is the comparison position, so equal input always gives an equal decision.
4. **D4 — Override.** `override { carrier_account_id, service_code }` is applied only when it names an eligible option of this request (UUID case-insensitive, service code exact); the policy order then stays as fallback. Anything else (unknown, another shop's, unavailable or expired) is reported `REJECTED` with `OPTION_NOT_ELIGIBLE` and the policy choice stands, so an override can never select what BR-AVL-03 excludes and is never silently ignored. With nothing eligible, `source` is `NONE`, `selected` null and `reason_code` `NO_ELIGIBLE_OPTION`.
5. **D5 — A read.** Nothing is booked, stored or audited. Recording the chosen option and a manual override belongs with the selection snapshot (FEAT-QTE-03) and shipment create.
6. **D6 — Input.** `strategy` is required and must be one of the three strings; `override` is absent, null or exactly the two keys with a UUID and a `^[A-Za-z0-9_-]{1,32}$` code. Every other key goes through the unchanged `liveQuoteInput`, so unknown keys (including `merchant_id` and `__proto__`) are still 400 and errors name fields without echoing values.

7. **D7 — Stored policy (A2).** A shop's auto-routing policy is a numbered version (1, 2, …) of `{ enabled, strategy }` in `routing_policy_versions`, one row per save, unique `(merchant_id, version)`, with a CHECK on the strategy and `version >= 1`. Until a shop saves one it has the default, served as version 0 with `source: DEFAULT`, `enabled: false` and `strategy: BALANCED`; the default is code, not a row. A save carries `expected_version` (0 for the default) and runs under a lock on the shop row exactly as FEAT-SEL-02 D4: a stale version is 409 CONFLICT and writes nothing; a residual unique collision is a retryable 409. Each save writes a masked `routing_policy.version_saved` AuditLog row in the same transaction with the previous and new version, `enabled`, `strategy` and the correlation id only when it is a UUID (SEL-02 D8).
8. **D8 — Policy routes and permission (A2).** `GET /api/v1/shipping-options/routing-policy` (`getRoutingPolicy`, 200) needs `shipment:quote_carrier`, so whoever routes can see the policy; `POST` (`saveRoutingPolicy`, 201) needs `iam:shop_config`, the permission of the RBAC matrix's "Shop configuration" row (Owner A, ops manager S), which is also who may "Enable auto-routing". No new permission or role change. The read and the save reuse SEL-02's session, user and permission rechecks (D6 there: RepeatableRead plain reads; shop lock then `lockAndAuthorizeActor`), its canonical no-store filter and its route-scoped body reader, whose path now also covers this route (4 KB, integer literals only, any body on the read is 400). The save body is exactly `expected_version` (integer), `enabled` (boolean) and `strategy` (one of the three); unknown keys, `merchant_id` included, are 400 naming the field without echoing values.
9. **D9 — Routing with the stored policy (A2).** `strategy` in the routing-decision body becomes optional. When given, it decides as in A1 and `decision.policy` is `{ source: REQUEST, version: null }`: an operator can always choose explicitly (DEC-006). When absent, the shop's current policy is read in the same RepeatableRead snapshot as the account eligibility, before any carrier is asked. If it is enabled its strategy decides and `decision.policy` is `{ source: SHOP, version }`; if it is not (default or a saved disabled version) the answer is 409 `AUTO_ROUTING_DISABLED`, naming `strategy`, and no carrier is asked.
10. **D10 — BALANCED with SEL-02 weights (A2).** The routing response scores the BALANCED badge with the shop's effective FEAT-SEL-02 weights (its latest version, or the default 50/30/20 as version 0), read in the same snapshot: `round((cost × price_scale + speed × speed_scale) × 100 / (cost + speed))` over SEL-01's linear scales. No carrier performance source exists (FEAT-DASH-02 not on main), so under BR-SEL-03 the reliability weight is not applied and cost and speed are renormalised; if both are 0 SEL-01's 50/50 applies. `decision.weights` echoes `{ id, version, source, cost_weight, speed_weight, reliability_weight, reliability_applied: false }`, so the score is explainable (BR-SEL-02). With 50/50 the score is exactly SEL-01's. For a shop that never saved weights, BALANCED routing therefore moves from A1's 50/50 to the SEL-02 default (62.5/37.5 after renormalising). The comparison route keeps SEL-01's fixed 50/50; scoring it with shop weights is FEAT-SEL-02 Slice A2.
11. **D11 — Still a read (A2).** The decision, the policy version and the weight version it used are returned, not stored; recording them with the selection belongs to FEAT-QTE-03.
12. **D12 — Shop policy settings UI (B1).** `/settings/routing-policy` renders inside `SessionScreen` using `GET`/`POST /api/v1/shipping-options/routing-policy` with closed-schema decoding (`decodeRoutingPolicy`), optimistic `expected_version` locking, in-flight submission lock, inline `409 CONFLICT` reload recovery, inline `403` edit notice without leaking raw server text, and full `401` session termination. Navigation exposes the screen under `Cấu hình` for `shipment:quote_carrier` and `iam:shop_config`. The quote-comparison/override screen (`SCR-QUOTE-01`) stays in Slice B2.

## Author boundary and scope

In scope: the pure decision, the route, its input, OpenAPI and generated types, unit and HTTP + PostgreSQL tests.

A2 in scope: the policy table and migration, `getRoutingPolicy` and `saveRoutingPolicy`, the optional `strategy` with the stored policy, BALANCED with SEL-02 weights, OpenAPI and generated types, unit and HTTP + PostgreSQL tests.

Out of scope: booking or selection records, override audit (QTE-03), carrier performance, the SCR-QUOTE-01 screen (Slice B).

## Business rules and edge cases

- Money is integer VND; the decision only orders the carrier totals.
- Expired, unavailable, timed-out and malformed answers are never selected nor in the fallback chain.
- A foreign account named in `account_ids` or `override` is never quoted; the override is REJECTED.

## API, event and data impact

`POST /api/v1/shipping-options/routing-decision` takes `RoutingDecisionRequest` and returns `RoutingDecisionResponse` `{ data: { results[], truncated, compared_at, decision }, meta }` where `decision` is `{ strategy, source, selected, fallback[], override, reason_code, policy, weights }` (`policy` and `weights` from A2). Errors as `compareQuotes`, plus 409 `AUTO_ROUTING_DISABLED` (A2). A2 adds `GET`/`POST /api/v1/shipping-options/routing-policy` (`RoutingPolicy`, `RoutingPolicySaveRequest`, `RoutingPolicyResponse`), the additive `routing_policy_versions` table (migration `20261206142000_feat_sel_03_routing_policy`) and the `routing_policy.version_saved` audit action. No event or job.

## WHERE (key files)

- `apps/api/src/quotes/routing-decision.ts:65` — ranking, fallback and override (D2–D4).
- `apps/api/src/quotes/routing-input.ts:31` — body (D6).
- `apps/api/src/quotes/routing-decision.controller.ts:49` — route (D1, D5).
- `docs/product-spec/contracts/openapi.yaml:3399` — `decideRoute`, `RoutingDecision*`, `RoutingStrategy`, `RoutingOverride*`.
- A2: `apps/api/src/quotes/routing-settings.ts:62` — policy and weights read in the eligibility snapshot (D9, D10); `:79` strategy resolution and 409 `AUTO_ROUTING_DISABLED`.
- A2: `apps/api/src/quotes/routing-policy.service.ts:31` — read and optimistic save with masked audit (D7, D8); `routing-policy.controller.ts:42` routes; `routing-policy-input.ts:31` save body.
- A2: `apps/api/src/quotes/quote-comparison.ts:88` — `compareQuotes` weights argument (D10); `live-quotes.service.ts:104` — the snapshot hook (D9).
- A2: `docs/product-spec/contracts/openapi.yaml:9588` — `getRoutingPolicy`, `saveRoutingPolicy`; `RoutingPolicy*`, `RoutingWeightsUsed`.

## Acceptance matrix

AC IDs are local to this plan. Each ID names one executable test.

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SEL-03-01 | A1. Four options with mixed fees and SLAs, one without SLA, under each strategy. | The selection holds the matching SEL-01 badge; the fallback ranks every other option; no-SLA options last under FASTEST and BALANCED. | unit |
| AC-SEL-03-02 | A1. Equal fees and SLAs; repeated runs. | Ties resolve by fee, SLA, then position; equal input gives an equal decision; the options are not changed. | unit |
| AC-SEL-03-03 | A1. Expired, unavailable and live options; no options. | Only the live option is routed; none gives `NONE`, null selection and `NO_ELIGIBLE_OPTION`. | unit |
| AC-SEL-03-04 | A1. Override naming an eligible option (upper-case UUID). | `OVERRIDE`, that option selected, policy order kept as fallback, `APPLIED`. | unit |
| AC-SEL-03-05 | A1. Override naming an unknown account, a wrong-case service, or with nothing eligible. | `REJECTED`, `OPTION_NOT_ELIGIBLE`; the policy (or `NONE`) decides. | unit |
| AC-SEL-03-06 | A1. Unknown or null strategy (a missing one defers to the shop policy since A2, D9), malformed override, unknown key, `__proto__`, bad COD, array body. | 400 VALIDATION_ERROR naming the field, no value echoed. | unit |
| AC-SEL-03-07 | A1. Owner, three ACTIVE accounts, one hangs; then an override. | 200 FASTEST selects EXP with fallback STD, ECO; the override selects ECO with fallback EXP, STD; no audit row. | integration, HTTP + PostgreSQL |
| AC-SEL-03-08 | A1. Tenant B names tenant A's account in `account_ids` and `override`. | 200 with no results, `NONE`, override REJECTED; foreign account never asked. | integration, HTTP + PostgreSQL |
| AC-SEL-03-09 | A1. No session, WAREHOUSE role, unknown strategy, malformed JSON. | 401, 403, 400 naming `strategy`, 400 canonical; no carrier asked. | integration, HTTP + PostgreSQL |
| AC-SEL-03-10 | A1. Only untimed options under FASTEST and BALANCED, without, with a rejected and with an applied override; the same under CHEAPEST. | `FALLBACK` / `NO_BADGE_HOLDER` with the fee order, never `POLICY`; a rejected override keeps `FALLBACK`; an applied one is `OVERRIDE` with null reason; CHEAPEST stays `POLICY`. | unit |
| AC-SEL-03-11 | A2. Policy save bodies: unknown key, `merchant_id`, `__proto__`, non-boolean `enabled`, unknown strategy, negative or fractional `expected_version`, array; a valid body. | 400 VALIDATION_ERROR naming the field, no value echoed; the valid body is accepted unchanged. | unit |
| AC-SEL-03-12 | A2. No saved policy; a saved version; a save with a current and a stale `expected_version`, a phone-number and a UUID correlation id. | Default version 0 disabled BALANCED; the stored row mapped with `source: SHOP`; save writes version n+1 and one masked audit row (UUID kept, phone number dropped); stale is 409 CONFLICT with nothing written. | unit |
| AC-SEL-03-13 | A2. Routing body without `strategy`, with the shop policy enabled, disabled and default; with `strategy` given. | Absent uses the enabled policy (`SHOP`, its version); disabled or default is 409 `AUTO_ROUTING_DISABLED` naming `strategy`; given uses it (`REQUEST`, null version). | unit |
| AC-SEL-03-14 | A2. Two timed options, one cheap and slow, one dear and fast, scored with cost-heavy, speed-heavy, 50/50 and reliability-only weights. | BALANCED moves with the weights; 50/50 equals SEL-01's score; reliability-only falls back to 50/50; `decision.weights` echoes the version with `reliability_applied: false`. | unit |
| AC-SEL-03-15 | A2. Owner saves an enabled FASTEST policy; a stale save; an order operator saves; routing without `strategy`; the policy disabled; tenant B reads. | 201 v1 with an audit row; 409; 403; 200 `SHOP` v1 FASTEST; 409 `AUTO_ROUTING_DISABLED` with no carrier asked; tenant B sees the default. | integration, HTTP + PostgreSQL |
| AC-SEL-03-16 | B1. Strict decoder for DEFAULT and SHOP policy responses, extra keys, version/source mismatches, bad UUID/timestamp/strategy. | Valid DEFAULT (v0) and SHOP (v>=1) decode; every malformed shape returns null. | unit |
| AC-SEL-03-17 | B1. Real Chromium settings screen loads DEFAULT v0, passes axe a11y, enables auto-routing with FASTEST, locks submit while pending and saves v1 SHOP. | `POST` sends `{ expected_version: 0, enabled: true, strategy: 'FASTEST' }`, updates version badge to v1, disables save until dirty again, 0 axe violations. | interaction, Chromium |
| AC-SEL-03-18 | B1. Real Chromium error and recovery paths: `409` stale version reload to v2, `403` on save (inline notice) and load (`ForbiddenPanel`), `401` on load and save (`signed-out`), malformed payload retry. | No server message leaked; 409 reloads latest v2; 401 ends session with correlation ID; retry recovers cleanly. | interaction, Chromium |
| AC-SEL-03-19 | B2. Operator opens `/shipping-options/routing-decision`, runs shop-policy routing, applies inline override on a fallback option, and meets `409 AUTO_ROUTING_DISABLED` or `401`. | Strategy omitted when `SHOP_AUTO` selected; closed decoder verifies selected/fallback/policy/weights; inline override switches selection to `OVERRIDE`/`APPLIED`; 409 shows distinct alert without raw text; 401 signs out; 0 axe violations. | unit (`routing-decision.test.ts`); Playwright + axe (`routing-decision.interactions.spec.ts`) |

## UI states

Slice B1 ships `/settings/routing-policy` with loading, ready (DEFAULT v0 / SHOP vN), dirty, saving (in-flight lock), success, 409 conflict + reload recovery, 403 inline edit notice / full `ForbiddenPanel`, 401 signed-out recovery, and retryable error states. Slice B2 shows the routed option at `/shipping-options/routing-decision` with its policy, fallback order, and inline override control.

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — Routing decision API (merged, #893) | Route, pure decision, contract. AC-01 through AC-10. |
| A2 — Shop policy API (merged) | Stored, versioned policy enabled by Owner/ops managers (D7, D8); routing without `strategy` uses it (D9); BALANCED with SEL-02 weights (D10). AC-11 through AC-15. |
| B1 — Shop policy settings UI (this branch) | `/settings/routing-policy` screen, closed-schema API client, navigation target, unit decode tests and 7 Chromium interaction specs. AC-16 through AC-18. |
| B2 — SCR-QUOTE-01 (merged, #1133) | Quote decision, fallback chain and inline override UI at `/shipping-options/routing-decision`. AC-19. |

- [x] T01 — Record D1–D6 and the matrix.
- [x] T02 — Write unit tests; observe RED.
- [x] T03 — Implement module and contract; reach GREEN.
- [x] T04 — Isolated HTTP + PostgreSQL run of `routing-decision.supertest.spec.ts` (controller gate).
- [x] T05 — A2: record D7–D11 and AC-11…15.
- [x] T06 — A2: policy table, routes, stored-policy routing and weighted BALANCED with unit tests GREEN.
- [x] T07 — A2: isolated HTTP + PostgreSQL run of `routing-policy.supertest.spec.ts` (CI gate).
- [x] T08 — B2: `/shipping-options/routing-decision` UI with unit tests (`routing-decision.test.ts`) and Playwright + axe (`routing-decision.interactions.spec.ts`).

## Constitution check

- [x] Tenant and scope come from the QTE-01 eligibility read; nothing new is read from the database.
- [x] SessionGuard plus PermissionsGuard on the route.
- [x] No PII, credential or provider text in responses or logs; no audit event because nothing changes.
- [x] Integer VND only.
- [x] RED observed before GREEN on the unit rows.

## Verify & RED

A1 writer receipt, 2026-12-03. The unit file runs locally; the supertest runs in the isolated gate:

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/quotes/routing-decision.unit.spec.ts
```

| AC | Test location | Observed evidence |
|---|---|---|
| AC-SEL-03-01–06 | `apps/api/src/quotes/routing-decision.unit.spec.ts` | RED with `decideRoute` stubbed to keep input order and ignore the override: 5 of 6 failed (the input row, which the stub does not touch, passed). Logs `.sel03-red.log`, `.sel03-green.log` in the worktree. |
| AC-SEL-03-01–06 | same file | GREEN: 6 passed, 0 failed; SEL-01/QTE-01 unit files still 10 passed. |
| AC-SEL-03-10 | `apps/api/src/quotes/routing-decision.unit.spec.ts` | Round 1 RED on `ca3433c6`: 6 passed, 1 failed (`POLICY`, null where `FALLBACK`, `NO_BADGE_HOLDER` expected). Log `.sel03-r2-red.log`. |
| AC-SEL-03-01–10 | same file | Round 1 GREEN: 7 passed, 0 failed; SEL-01 comparison unit file still 5 passed. Log `.sel03-r2-green.log`. |
| AC-SEL-03-07–09 | `apps/api/src/quotes/routing-decision.supertest.spec.ts` | Written and type-checked, not run locally: needs the isolated PostgreSQL gate. |
| AC-SEL-03-13, 14 | `apps/api/src/quotes/routing-policy.unit.spec.ts` | A2 RED (2026-12-04): with the weights argument ignored and a disabled policy treated as enabled, 2 passed, 2 failed (AC-13, AC-14). |
| AC-SEL-03-11–14 | same file | A2 GREEN: `bun test` 4 passed, 0 failed; with the A1 routing, SEL-01 comparison, QTE-01 and SEL-02 unit files 28 passed, 0 failed. AC-06 now expects an absent `strategy` to defer to the shop policy (D9) and `null` to stay 400. |
| AC-SEL-03-15 | `apps/api/src/quotes/routing-policy.supertest.spec.ts` | Written and type-checked, not run locally: runs in CI (test manifest 1451). |
| AC-SEL-03-16 | `apps/web/src/tests/routing-policy.test.ts` | B1 GREEN (2026-12-05): `bun src/tests/routing-policy.test.ts` passed all DEFAULT/SHOP and negative schema assertions. |
| AC-SEL-03-17–18 | `apps/web/e2e/routing-policy.interactions.spec.ts` | B1 GREEN (2026-12-05): 7/7 serial Chromium cases passed (0 axe violations, optimistic v0->v1 save, in-flight lock, 409 conflict reload, 403 load/save, 401 load/save, malformed payload retry). |
| AC-SEL-03-19 | `bun test apps/web/src/tests/routing-decision.test.ts` | 3 passed at tracked main `3d254d8e3540f3cd2631c02f8ab2d7fd06edaf08` (shop-policy request, response decoding, disabled-policy error). |
| AC-SEL-03-19 | From `apps/web`, run `bun run test:interactions routing-decision.interactions.spec.ts`. | #1133 added `src/app/shipping-options/routing-decision/page.tsx` and three Chromium cases mounting its production panel with stubbed HTTP responses. They cover fallback selection and inline override with axe, the 409 alert, and 401 sign-out. Browser execution was not repeated for this receipt. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SEL-03 --file docs/product-spec/work-items/FEAT-SEL-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate && pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/quotes/routing-decision.unit.spec.ts src/quotes/routing-decision.supertest.spec.ts
pnpm lint && pnpm format:check && pnpm typecheck
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach the AC-to-test mapping, isolated supertest result and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- Review round 1 (Codex, `018c9327..ca3433c6`): CHANGES_REQUIRED. P1: with eligible options but no holder of the requested badge (only an untimed option under FASTEST or BALANCED), the decision claimed `POLICY` for a non-badge-holder. Fix: the badge holder leads the chain by construction; without one the source is `FALLBACK` with `NO_BADGE_HOLDER` (D2), in code, OpenAPI and generated contracts; AC-SEL-03-10 RED then GREEN.
- Review round 2: pending.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

The feature remains `IN_PROGRESS`. The production quote module still binds `UnconfiguredCarrierQuoteClient`, and the author checklist above still has open verification and review receipts.

At the time of A2, the reliability weight is stored but not applied until a carrier performance source exists (BR-SEL-03); the comparison route still scores BALANCED 50/50 until FEAT-SEL-02 A2; B1 provides the policy editor at `/settings/routing-policy`. No carrier is reachable until adapters bind, so production decisions are `NONE`. The decision is advisory: booking does not yet consume it.

## Field error verification

On `/shipping-options/routing-decision`, a rejected submit now marks every field behind a listed problem `aria-invalid` (each bad pickup or delivery code, weight, declared value, COD, and the override account or service code), ties them to the `role="alert"` list through `aria-describedby` and moves focus to the first one. `validateRoutingDecisionDraft` also returns the rejected field names; its messages and rules are unchanged. Editing a field clears its mark and nothing is sent. `apps/web/e2e/routing-decision.interactions.spec.ts` covers an empty pickup district with a zero weight. It failed on the original build and passed after the fix (4/4 in the spec), with `bun test ./src/tests/routing-decision.test.ts` 3/3, typecheck, Biome and Oxlint on the changed files.
