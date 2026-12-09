# FEAT-SEL-02 — Shop-configurable, explainable recommendation weights

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SEL-02` |
| Feature ID | `FEAT-SEL-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 50, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions (`FEAT-AUTH-06`), RBAC (`FEAT-RBAC-01`) and shops (`FEAT-ORG-01`). Needs no quote, comparison or carrier code. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-02); `GEMINI` (Slice B1, 2026-12-05; Slice B2, 2026-12-06; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A weight saved by the wrong person, or silently overwritten, changes which carrier every later recommendation puts first; another shop's weights reveal its commercial priorities. |
| Allowed paths | B1: `apps/web/src/app/settings/recommendation-weights/page.tsx`, `apps/web/src/features/recommendation-weights/recommendation-weights-api.ts`, `apps/web/src/features/recommendation-weights/RecommendationWeightsPanel.tsx`, `apps/web/src/components/shell/navigation.ts`, `apps/web/src/tests/recommendation-weights.test.ts`, `apps/web/e2e/recommendation-weights.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1: `apps/api/src/recommendation-weights/**`, one import and one module line in `apps/api/src/app.module.ts`, the reader registration in `apps/api/src/body-parsers.ts`, the exported inactivity constant in `apps/api/src/session/session.service.ts`, `apps/api/test-manifest/640-recommendation-weights.txt`, `prisma/schema.prisma` (one model and one Merchant relation line), `prisma/migrations/20261206123000_feat_sel_02_recommendation_weights/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Field-error slice (09/12): `apps/web/src/features/recommendation-breakdown/RecommendationBreakdownPanel.tsx`, `apps/web/e2e/recommendation-breakdown.interactions.spec.ts`. |
| Reviewer | Self-review P0/P1 at exact pushed SHA (Operator standing waiver, 2026-12-05) |
| Branch | `feat/feat-sel-02-b2-reason-breakdown-ui` |
| Implementation checkout | B1: `.worktrees/20261205-sel02b-delivery` from `origin/main` `6357f17f3`; B2: `.worktrees/20261206-mimi-delivery` from `origin/main` `ac9516ccd`. |
| Pull Request | A1: #767 (merged). B1: #1053 (merged). B2: pending, proposed title `[FEAT-SEL-02] Slice B2: explainable recommendation score and reason breakdown UI (/shipping-options/recommendation-breakdown)`. |

## Business outcome

A shop decides how much cost, speed and delivery reliability count when Ship Dễ ranks carrier options for it. Each change is a numbered version, so a later recommendation can name the exact weights it used and explain its reason (BR-SEL-02). Until the shop saves its own weights it ranks with a published default. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [SCR-QUOTE-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SEL-02: shop-configurable weights and reason display. |
| [Business rules BR-SEL-01…03](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Cheapest uses total payable cost; score and inputs are stored and explainable; history influences ranking only after a minimum sample and never creates availability. |
| [Baseline DEC-006](../docs/00-control/BASELINE-AND-DECISIONS.md) | Recommendations remain explainable and overridable. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Shop configuration: Owner A, ops manager S. Quote/select carrier: Owner, ops, order operator A; CS and finance V. |
| [Acceptance](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | Balanced exposes its score; manual override is recorded. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/shipping-options` resource group, session-derived tenant, canonical errors. |

## Preconditions and dependencies

No recommendation, ranking or weight storage exists on main. FEAT-QTE-01 (quotes) and FEAT-SEL-01 (comparison) are not merged; this slice therefore stores and serves the weights only and computes no score. Concurrent writers own carrier accounts, capabilities and RBAC; this item adds its own module and table and does not touch their files.

## Ambiguity and clarification markers

All decisions were taken by the author (Claude) on 2026-12-02 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is configuration only.** A1 reads and saves the shop's weight profile. Scoring options with it, storing the score and inputs per recommendation and showing the reason are later slices that need quotes. No ranking behaviour changes in A1.
2. **D2 — Three factors, whole percents.** `cost_weight` (total payable cost, BR-SEL-01), `speed_weight` (comparable SLA) and `reliability_weight` (historical delivery performance) are integers 0–100 that add up to exactly 100. Integers keep the stored version exact and reproducible; a zero weight switches a factor off. A database CHECK mirrors the rule. The reliability weight is only a weight: BR-SEL-03's minimum sample is applied by the scoring slice and can never make an option available.
3. **D3 — Default profile.** A shop without a saved version ranks with cost 50, speed 30, reliability 20, served as version 0 with `source: DEFAULT` and no id. The default is code, not a row, so no migration back-fills shops.
4. **D4 — Versioned, optimistic save.** `POST` saves the next version (1, 2, …) and carries `expected_version`, the version the caller last read (0 for the default). The save runs under a lock on the shop row; if another save landed first, it returns 409 CONFLICT and writes nothing, so two editors cannot silently overwrite each other. A unique `(merchant_id, version)` index backs it; a residual collision is 409 CONFLICT (retryable). A replayed request after success also gets 409, which is the safe outcome for a configuration change with no external effect, so no Idempotency-Key is needed.
5. **D5 — Permissions.** Reading uses `shipment:quote_carrier` (everyone who may quote and select a carrier needs to see why options rank as they do); saving uses `iam:shop_config` (the matrix "Shop configuration" row). No new permission and no role change. Weights are tenant-wide, not branch or warehouse scoped. Platform sessions without a shop are denied.
6. **D6 — In-transaction recheck.** The read runs in one RepeatableRead transaction with plain reads (no row locks on a read path): the session row (ACTIVE, not revoked, before `expires_at`, active within the shared `INACTIVITY_DAYS` exported from `session.service.ts`), the user (active member of the session shop), its permissions and the weights. The save takes the shop lock, then `RbacService.lockAndAuthorizeActor`, then the same session rule (the locked recheck omits the inactivity limit). A lapsed session gets 401 SESSION_INVALID with `next_action: LOGIN`.
7. **D7 — Errors and caching.** The module's catch-all filter rebuilds a canonical error only from a string `code` and `message`, boolean `retryable`, string `next_action` and string-only `fields` entries; a 401 SESSION_INVALID always carries LOGIN; other HTTP errors get a generic code (any 5xx becomes 503); anything else is 500 INTERNAL_ERROR, logged with `formatStructuredLog` by class name only, with a non-UUID correlation id withheld. Every response, success or error, is written with `res.end` and `Cache-Control: private, no-store`, so no ETag or 304 exists. A route-scoped reader registered in `applyBodyParsers` before the global JSON parser answers a malformed, non-JSON or over 4 KB save body, and any body on the read, with the canonical 400 or 413.
8. **D8 — Masked audit.** Each save writes an `AuditLog` row in the same transaction with the previous and new version, the three weights and the correlation id when it is a UUID (a client-chosen non-UUID id is stored as `null`), passed through `redactSensitiveData`.

## Author boundary

Author owns the allowed paths above. No change to RBAC, carrier accounts, carrier capabilities, quotes or any existing operation.

## Slice sizing rule

| Slice | Deliverable |
|---|---|
| A1 — Weight profile (merged, #767) | Table, read and save API, contract, AC-01…06. About 450 production lines including the generated contract. |
| A2 — Scored recommendation | When FEAT-QTE-01/SEL-01 land: score eligible options with the effective weights, store score, inputs and weight version per recommendation, record a manual override. |
| B1 — Shop weight editor (this branch) | `/settings/recommendation-weights` editor with live 100% sum check, presets, BR-SEL-03 effective ratio preview, optimistic locking, 409/403/401 recovery, unit and Chromium interaction tests. AC-07…09. |
| B2 — SCR-QUOTE-01 reason display | Reason display and score breakdown UI at `/shipping-options/recommendation-breakdown` with BR-SEL-03 effective ratio preview. AC-10. |

## In scope

The `recommendation_weight_versions` table and migration, `GET` and `POST /api/v1/shipping-options/recommendation-weights`, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

## Out of scope

Scoring, ranking, recommendation records, override capture, history listing of old versions, per-branch weights, the UI, and any carrier call.

## Business rules and edge cases

- The tenant comes only from the session. A body carrying `merchant_id` or any unknown key (including `""`) is rejected with 400 and nothing is written.
- Validation errors name the field and never echo submitted values; a sum other than 100 names `weights`.
- Non-integers, negatives, values over 100 and a missing or negative `expected_version` are rejected.
- A stale `expected_version` returns 409 CONFLICT and leaves the current version unchanged.

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on both routes, plus the in-transaction recheck; a cross-tenant negative test per endpoint.
- [x] Audit metadata is structured and masked.
- [x] No money values, external calls or carrier data.

## UI states

Slice B1 ships `/settings/recommendation-weights`: loading, default profile notice (v0 50/30/20), editor with live 100% sum validation and presets, saving (in-flight lock), 409 conflict reload prompt, 403 inline edit notice / full `ForbiddenPanel`, 401 session termination, and retryable error recovery. Slice B2 will render recommendation reason breakdowns on SCR-QUOTE-01.

## API, event and data impact

New table `recommendation_weight_versions` (additive, unique `(merchant_id, version)`, CHECK on ranges and sum). New operations `getRecommendationWeights` and `saveRecommendationWeights` and schemas `RecommendationWeight*`; generated types exported from `@shipde/contracts`. `INACTIVITY_DAYS` in `session.service.ts` becomes exported (value unchanged). No outbox event, job or change to an existing operation.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SEL-02-01 | A1. A shop reads its weights before and after two saves. | First read is version 0 DEFAULT 50/30/20 with no-store and no ETag; saves with expected 0 then 1 return 201 versions 1 and 2; the read returns version 2. One masked audit row per save holds previous and new version and correlation. | integration, HTTP + PostgreSQL |
| AC-SEL-02-02 | A1. A body has an unknown key such as merchant_id, a non-integer or out-of-range weight, a sum other than 100, a bad expected_version, malformed JSON, an oversized body, or a read carries a body. | 400 VALIDATION_ERROR naming the field without echoing values, or 413 PAYLOAD_TOO_LARGE; canonical envelope; no row is written in any shop. | unit table + integration |
| AC-SEL-02-03 | A1. A save names a stale expected_version. | 409 CONFLICT; no row written; the current version is unchanged. | integration, HTTP + PostgreSQL |
| AC-SEL-02-04 | A1. Requests without a session, a save without iam:shop_config, a read without shipment:quote_carrier, a revoked session, and a session idle past the inactivity limit inside the transaction. | 401 UNAUTHENTICATED, 403 FORBIDDEN, or 401 SESSION_INVALID with next_action LOGIN; no data and no write. A quoting role without shop config can still read. | unit (recheck) + integration, HTTP |
| AC-SEL-02-05 | A1. Another shop's owner reads and saves. | It sees the default profile, its first save is its own version 1, a save naming this shop's version is 409, and this shop's profile is unchanged. | integration, HTTP + PostgreSQL |
| AC-SEL-02-06 | A1. A handler fails with a non-HTTP error, a non-canonical 5xx, or a canonical error carrying extra field data. | 500 INTERNAL_ERROR or 503 SERVICE_UNAVAILABLE with meta.correlation_id and no message, stack, driver detail or submitted value; no-store. | unit, exception filter |
| AC-SEL-02-07 | B1. Strict decoder for DEFAULT (v0) and SHOP (v>=1) weights, sum != 100, fractional/negative values, extra keys, bad UUID/timestamp, input parser 0..100. | Valid profiles decode cleanly; every malformed shape returns null. | unit |
| AC-SEL-02-08 | B1. Real Chromium editor loads DEFAULT 50/30/20, passes axe a11y, blocks save while sum != 100, locks submit while pending and saves v1 (70/20/10). | `POST` sends `{ expected_version: 0, cost_weight: 70, speed_weight: 20, reliability_weight: 10 }`, updates badge/version to v1 SHOP, 0 axe violations. | interaction, Chromium |
| AC-SEL-02-09 | B1. Real Chromium error and recovery paths: `409` conflict reload to v2, `403` on save (inline notice) and load (`ForbiddenPanel`), `401` session termination, malformed payload retry. | No server text leaked; 409 reloads v2; 401 ends session with correlation ID; retry recovers cleanly. | interaction, Chromium |
| AC-SEL-02-10 | B2. Operator opens `/shipping-options/recommendation-breakdown`, inspects active weights & BR-SEL-03 effective ratios, runs live quote comparison, views weighted scores and per-option reasons, and meets 403 or 401. | Effective ratios renormalize cost/speed (50/50 fallback when both 0); timed options scored and explained transparently; untimed options ranked last with SLA explanation; 403/401 handled cleanly without raw text; 0 axe violations. | unit (`recommendation-breakdown.test.ts`); Playwright + axe (`recommendation-breakdown.interactions.spec.ts`) |

## Task breakdown

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on the unit rows.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [x] T04 — Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] T05 — Slice B2 explainable score and reason breakdown UI (`/shipping-options/recommendation-breakdown`) with unit tests (`recommendation-breakdown.test.ts`) and Playwright + axe (`recommendation-breakdown.interactions.spec.ts`).

## Author checklist

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SEL-02 --file docs/product-spec/work-items/FEAT-SEL-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
cd apps/api && bun test ./src/recommendation-weights/recommendation-weights.unit.spec.ts ./src/recommendation-weights/recommendation-weights.supertest.spec.ts
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/recommendation-weights/recommendation-weights.controller.ts:34` — routes, guards, permission per route, session tenant, no-store `res.end`.
- `apps/api/src/recommendation-weights/recommendation-weights.service.ts:53` — RepeatableRead read with plain reads; `:74` versioned save under the shop lock with `expected_version` and masked audit.
- `apps/api/src/recommendation-weights/weights-access.ts:38` — session rule and in-transaction actor recheck; `:70` UUID-only correlation id for audit rows and log lines.
- `apps/api/src/recommendation-weights/weights-input.ts:40` — strict body validation.
- `apps/api/src/recommendation-weights/recommendation-weights.filter.ts:78` — catch-all canonical error envelope.
- `apps/api/src/recommendation-weights/weights-body-parser.ts:39` — strict parse: a number not written as a plain integer literal becomes NaN (`:26`); route-scoped body reader below.
- `prisma/migrations/20261206123000_feat_sel_02_recommendation_weights/migration.sql:1` — table, unique index, CHECK.

## Verify & RED

Unit rows, from `apps/api`: `bun test ./src/recommendation-weights/recommendation-weights.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-SEL-02-01 (audit) | `apps/api/src/recommendation-weights/recommendation-weights.unit.spec.ts:190` | Review round 1. RED before the fix: a save with `x-correlation-id: 0912345678` wrote `"correlation_id":"0912345678"` in `new_value` and `reason: correlation_id:0912345678`. GREEN: the audit row keeps `null` for a non-UUID id and the UUID for a UUID id. |
| AC-SEL-02-02 | `apps/api/src/recommendation-weights/recommendation-weights.unit.spec.ts:27` | RED with the sum check disabled: the `weights` row fails. GREEN: pass. |
| AC-SEL-02-02 (raw literals) | `apps/api/src/recommendation-weights/recommendation-weights.unit.spec.ts:43` | Review round 1. RED before the fix: `"cost_weight":99.999999999999999` parsed to 100 and was accepted (`actual: undefined, expected: 'cost_weight'`). GREEN: `99.999999999999999`, an escaped-key `25.0e0` and `1E0` each fail by field name. |
| AC-SEL-02-04 | `apps/api/src/recommendation-weights/recommendation-weights.unit.spec.ts:79`, `:89` | RED with the inactivity condition removed: both rows fail. GREEN: pass. |
| AC-SEL-02-06 | `apps/api/src/recommendation-weights/recommendation-weights.unit.spec.ts:157` | RED with raw `fields` forwarded: the submitted marker reaches the body. GREEN: pass. |
| AC-SEL-02-01…05 | `apps/api/src/recommendation-weights/recommendation-weights.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/640-recommendation-weights.txt` in the isolated gate. |
| AC-SEL-02-07 | `apps/web/src/tests/recommendation-weights.test.ts` | B1 GREEN (2026-12-05): `bun src/tests/recommendation-weights.test.ts` passed all DEFAULT/SHOP decoder and integer parser checks. |
| AC-SEL-02-08–09 | `apps/web/e2e/recommendation-weights.interactions.spec.ts` | B1 GREEN (2026-12-05): 6/6 serial Chromium tests passed (0 axe violations, live 100% sum guard, v0->v1 save lock, 409 conflict reload, 403 load/save, 401 save, malformed retry). |

## Codex review record

Round 1 (head `6338fb24`): FAIL, two P1.

1. A client-chosen correlation id such as a 10-digit phone number reached the audit row (`new_value.correlation_id` and `reason`). Fixed: the audit row keeps the correlation id only when it is a UUID, else `null`, through the helper the error filter's log line already used (`weights-access.ts:70`).
2. A fractional weight that JSON.parse rounds to an integer (`99.999999999999999`) passed the integer and sum checks and wrote version 1. Fixed: the body reader's JSON.parse reviver reads each number's raw source text and turns any number not written as `-?\d+` into NaN, so `weightsInput` rejects it by field name; keys are already decoded, so escaped keys and whitespace do not bypass it.

Round 2: pending.

## AC-SEL-02-10 browser scoring consistency (2026-12-07)

The operator assigned Codex the browser scorer, its ordinary unit test and this Work Item in detached checkout `20261207-sel02-consistent-explanation`, base `7f98fa6308cb20637ea5729931c098d8a7e89d30`. A2 durable recommendation storage is a separate slice.

The server comparison in `apps/api/src/quotes/quote-comparison.ts` accepts available, unexpired options. All candidates can be cheapest. Only candidates with an SLA set the fee and maximum-day ranges for weighted scoring. Each lowest value scores 1 on a 0–1 scale, including a constant range. The server renormalizes cost and speed, falls back to equal weights when both are zero, and rounds the combined score once. The browser receives the already-filtered comparison and applies shop weights with its existing scale helper. Untimed rows retain the price-only explanation against all fees and a null weighted score.

- Ordinary regression from `apps/web`: `bun test ./src/tests/recommendation-breakdown.test.ts`. With equal weights and the 18,000 VND untimed option, RED reproduced STD at 61 and ECO at 47. GREEN passed 3/3: STD at 63 (price 67, speed 60), ECO and EXP at 50, and the untimed option last.
- Server reference: `bun test --tsconfig-override <temporary-config> ./apps/api/src/quotes/quote-comparison.unit.spec.ts` passed 7/7. The temporary config resolved contracts and config from this checkout and dependencies from the parent workspace.
- Production build and UI audit passed. All three serial interaction cases passed. Two additional serial Chromium cases against the production Next.js server used synthetic quotes and passed at 1440x900 and 390x844, with zero Axe violations. Both screenshots were inspected. At 390 px the scoring table keeps readable columns and allows keyboard scrolling with a visible focus outline.

## PR receipt metrics

Recorded in the PR receipt: READY-to-merge time, repair rounds, gate time and cleanup.

## Residual limitations

The weights are not used by any ranking yet (A2). The HTTP + PostgreSQL suite and the migration were not executed locally. Old versions are kept but not listed through the API.

## Field error verification

On `/shipping-options/recommendation-breakdown`, a rejected submit now marks the fields behind the message `aria-invalid` (all empty route codes of the failing side, or the weight, declared value or COD field), ties them to the `role="alert"` message through `aria-describedby` and moves focus to the first one. Editing a field clears its mark. Nothing is sent and the validation rules are unchanged. `apps/web/e2e/recommendation-breakdown.interactions.spec.ts` covers an empty pickup province and ward. It failed on the original build and passed after the fix (4/4 in the spec), with typecheck, Biome and Oxlint on the changed files.
