# FEAT-SEL-03 — Auto-routing: policy selection with deterministic fallback and override

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SEL-03` |
| Feature ID | `FEAT-SEL-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 51, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Stacked on `FEAT-SEL-01` A1 (`feat/feat-sel-01-a1` `018c9327`, PASSed, not yet merged), which itself carries `FEAT-QTE-01` A1: reuses its comparison (eligibility, badges, tie-breaks), route guards, body reader, fan-out and error filter. Needs nothing from `FEAT-SEL-02`. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A wrong pick routes a parcel to a dearer, slower or unbookable carrier; a silently ignored override would make the operator believe their choice stands. |
| Allowed paths | `apps/api/src/quotes/routing-*.ts`, the `CODE` and `invalid` exports in `apps/api/src/quotes/quote-input.ts`, the route in `apps/api/src/quotes/quote-body-parser.ts` and `quotes.module.ts`, `apps/api/test-manifest/1450-routing-decision.txt`, `docs/product-spec/contracts/openapi.yaml`, generated `packages/contracts/src/openapi.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh independent cross-family review of the exact implementation head |
| Branch | `feat/feat-sel-03-a1` |
| Implementation checkout | `.worktrees/sel03` from `feat/feat-sel-01-a1` `018c9327`. |
| Pull Request | Pending. Proposed title `[FEAT-SEL-03] Plan + Slice A1: route to one bookable quote by policy, with fallback and override`. |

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

## Author boundary and scope

In scope: the pure decision, the route, its input, OpenAPI and generated types, unit and HTTP + PostgreSQL tests.

Out of scope: stored or enabled shop policies and their permission (A2), SEL-02 weights, booking or selection records, override audit (QTE-03), carrier performance, the SCR-QUOTE-01 screen (Slice B).

## Business rules and edge cases

- Money is integer VND; the decision only orders the carrier totals.
- Expired, unavailable, timed-out and malformed answers are never selected nor in the fallback chain.
- A foreign account named in `account_ids` or `override` is never quoted; the override is REJECTED.

## API, event and data impact

`POST /api/v1/shipping-options/routing-decision` takes `RoutingDecisionRequest` and returns `RoutingDecisionResponse` `{ data: { results[], truncated, compared_at, decision }, meta }` where `decision` is `{ strategy, source, selected, fallback[], override, reason_code }`. Errors as `compareQuotes`. No migration, event, job or persisted row.

## WHERE (key files)

- `apps/api/src/quotes/routing-decision.ts:65` — ranking, fallback and override (D2–D4).
- `apps/api/src/quotes/routing-input.ts:31` — body (D6).
- `apps/api/src/quotes/routing-decision.controller.ts:49` — route (D1, D5).
- `docs/product-spec/contracts/openapi.yaml:3399` — `decideRoute`, `RoutingDecision*`, `RoutingStrategy`, `RoutingOverride*`.

## Acceptance matrix

AC IDs are local to this plan. Each ID names one executable test.

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SEL-03-01 | A1. Four options with mixed fees and SLAs, one without SLA, under each strategy. | The selection holds the matching SEL-01 badge; the fallback ranks every other option; no-SLA options last under FASTEST and BALANCED. | unit |
| AC-SEL-03-02 | A1. Equal fees and SLAs; repeated runs. | Ties resolve by fee, SLA, then position; equal input gives an equal decision; the options are not changed. | unit |
| AC-SEL-03-03 | A1. Expired, unavailable and live options; no options. | Only the live option is routed; none gives `NONE`, null selection and `NO_ELIGIBLE_OPTION`. | unit |
| AC-SEL-03-04 | A1. Override naming an eligible option (upper-case UUID). | `OVERRIDE`, that option selected, policy order kept as fallback, `APPLIED`. | unit |
| AC-SEL-03-05 | A1. Override naming an unknown account, a wrong-case service, or with nothing eligible. | `REJECTED`, `OPTION_NOT_ELIGIBLE`; the policy (or `NONE`) decides. | unit |
| AC-SEL-03-06 | A1. Missing or unknown strategy, malformed override, unknown key, `__proto__`, bad COD, array body. | 400 VALIDATION_ERROR naming the field, no value echoed. | unit |
| AC-SEL-03-07 | A1. Owner, three ACTIVE accounts, one hangs; then an override. | 200 FASTEST selects EXP with fallback STD, ECO; the override selects ECO with fallback EXP, STD; no audit row. | integration, HTTP + PostgreSQL |
| AC-SEL-03-08 | A1. Tenant B names tenant A's account in `account_ids` and `override`. | 200 with no results, `NONE`, override REJECTED; foreign account never asked. | integration, HTTP + PostgreSQL |
| AC-SEL-03-09 | A1. No session, WAREHOUSE role, unknown strategy, malformed JSON. | 401, 403, 400 naming `strategy`, 400 canonical; no carrier asked. | integration, HTTP + PostgreSQL |
| AC-SEL-03-10 | A1. Only untimed options under FASTEST and BALANCED, without, with a rejected and with an applied override; the same under CHEAPEST. | `FALLBACK` / `NO_BADGE_HOLDER` with the fee order, never `POLICY`; a rejected override keeps `FALLBACK`; an applied one is `OVERRIDE` with null reason; CHEAPEST stays `POLICY`. | unit |

## UI states

Slice B shows the routed option on SCR-QUOTE-01 with its policy, the fallback order, and an override control whose REJECTED outcome is shown inline. A1 ships no UI.

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — Routing decision API (this branch) | Route, pure decision, contract. AC-01 through AC-10. |
| A2 — Shop policy | Stored, versioned policy enabled by Owner/ops managers; BALANCED with SEL-02 weights. |
| B — SCR-QUOTE-01 | Needs its own matrix. |

- [x] T01 — Record D1–D6 and the matrix.
- [x] T02 — Write unit tests; observe RED.
- [x] T03 — Implement module and contract; reach GREEN.
- [ ] T04 — Isolated HTTP + PostgreSQL run of `routing-decision.supertest.spec.ts` (controller gate).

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

The policy comes from the request until A2 stores shop policies; BALANCED uses SEL-01's fixed 50/50 score. No carrier is reachable until adapters bind, so production decisions are `NONE`. The decision is advisory: booking does not yet consume it.
