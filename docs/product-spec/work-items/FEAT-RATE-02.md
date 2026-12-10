# FEAT-RATE-02 — Record structured contract rate rules per carrier account and service

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-RATE-02` |
| Feature ID | `FEAT-RATE-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 82, S07, Rate, policy and import governance |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions, RBAC (`FEAT-RBAC-01`), connected carrier accounts (`FEAT-CAR-02`) and the in-transaction session reader of `FEAT-ADR-02`. Does not depend on `FEAT-RATE-01` (open PR #764). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice B1, 2026-12-06; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. A wrong bracket, rounding or VAT basis later makes an audit call a correct carrier charge wrong (or miss a real overcharge); a leaked rate version exposes another shop's negotiated contract. |
| Allowed paths | `apps/api/src/rate-versions/**`, one import line each in `apps/api/src/app.module.ts` and `apps/api/src/body-parsers.ts`, `apps/api/test-manifest/720-rate-versions.txt`, `prisma/schema.prisma` (two models, one CarrierAccount relation line), `prisma/migrations/20261203121000_feat_rate_02_rate_versions/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. Form-errors slice (0912): `apps/web/src/features/rate-version-author/**`, `apps/web/src/tests/rate-version-author.test.ts`, `apps/web/e2e/rate-version-author.interactions.spec.ts`. |
| Reviewer | `Codex — fresh independent task` |
| Branch | `feat/feat-rate-02-b1-structured-rules-ui` |
| Pull Request | A1 merged. B1 pending, proposed title `[FEAT-RATE-02] Slice B1: structured contract rate version authoring and bracket viewer UI (/reconciliation/rates/versions/new)` |

## Business outcome

A shop's rate author can type the negotiated price list of a carrier account into Ship Dễ as structured rules (service, zone, weight brackets, extra-weight step, weight rounding, volumetric divisor and VAT basis), each change a new numbered version with its contract source. Later slices approve a version (FEAT-RATE-03), select the effective one (FEAT-RATE-04) and compute expected freight from it (FEAT-RATE-05, FEAT-AUD-01), which must reproduce the golden examples below. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-RATE-01](../docs/02-business/USE-CASES.md) · [SCR-RATE-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-RATE-02: service, zone, weight, rounding, VAT and components. |
| [UC-RATE-01](../docs/02-business/USE-CASES.md) | RATE_AUTHOR normalizes rules with citations; approved version immutable; ambiguity explicit. |
| [BR-RATE-01/02](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Only approved effective rules can declare a charge wrong; unapproved or ambiguous rules give suspected or data-incomplete results. |
| [DEC-004](../docs/00-control/BASELINE-AND-DECISIONS.md) | Contract rate is its own evidence layer; store the rate version used. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | View contract rates; author rate/policy; approve by a reviewer different from the author. |
| [Domain model](../docs/04-data/DOMAIN-MODEL-ERD.md) | `CARRIER_ACCOUNT ||--o{ RATE_CONTRACT_VERSION`, `RateRule`. |
| [Data lifecycle](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md) | Expected charge uses the approved contract rate version, not a public quote. |
| [Vertical slice plan, Slice 7](../docs/07-ai-build/VERTICAL-SLICE-PLAN.md) | Exit: approved rate calculation reproduces golden examples. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/rates` resource group, session-derived tenant, canonical errors. |

## Preconditions and dependencies

On main: `carrier_accounts` (FEAT-CAR-02) with `(merchant_id, id)` unique, `users.carrier_account_scopes`, the two rate permissions in the RBAC seed, `readActorPermissions` (FEAT-ADR-02), `hasDuplicateKey` (FEAT-ADR-02 A2). The legacy prototype tables `rate_cards`/`rate_tiers` have no API, no tenant-scoped FK to the account and no source; they are left untouched. FEAT-RATE-01 (contract documents, PR #764) and FEAT-SET-01 (PR #730) are unmerged; this item uses its own module and tables and links the source as text until RATE-01 merges.

## Ambiguity and clarification markers

No open `[NEEDS CLARIFICATION]` marker. Decisions taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is draft authoring of base freight.** A1 creates and reads DRAFT versions. Approval (FEAT-RATE-03), effective selection (FEAT-RATE-04) and the calculation (FEAT-RATE-05) come later; a draft is never used for a finding (BR-RATE-01/02). Add-on components (COD, insurance, return, remote-area surcharge) are Slice A2, since each has its own basis (fixed, percent of COD or declared value, min/max).
2. **D2 — Version key, scope and locking.** A version belongs to one carrier account and one service code and is numbered from 1 per `(shop, account, service)`. Owners (system OWNER without a custom role) and `*` grants see every account; others only the account ids in `carrier_account_scopes`; an empty grant sees nothing (the RATE-01 D2 rule). The create runs in READ COMMITTED on purpose, set explicitly on the transaction so a REPEATABLE READ database default cannot keep the pre-lock snapshot: `lockAndAuthorizeActor` re-reads the author grant under row locks, the session is rechecked with SessionService's own expiry rule, the carrier account row is then locked `FOR NO KEY UPDATE` (tenant and grant checked first), and the next statement takes a fresh snapshot, so a create that waited sees the version committed before it. The unique index is the backstop; a collision is 409 CONFLICT (retryable). The read uses plain reads in one RepeatableRead transaction (no locks).
3. **D3 — Closed vocabularies.** Zones: `INTRA_PROVINCE` (nội tỉnh), `INTRA_REGION` (nội miền), `ADJACENT_REGION` (cận miền), `INTER_REGION` (liên miền), `SPECIAL` (tuyến đặc biệt). Mapping an address pair to a zone is a later item. Service code is an upper-case token (`^[A-Z0-9][A-Z0-9_]{0,63}$`); checking it against the carrier service catalog is part of approval (FEAT-RATE-03). VAT rounding: `HALF_UP`, `UP`, `DOWN`.
4. **D4 — Rule shape and integer money.** Per zone: 1–50 brackets with strictly ascending inclusive `up_to_g` (the first starts above 0 g) and `fee_vnd`, plus an optional `extra_step {step_g, fee_vnd}` above the last bracket; without it, heavier parcels are uncovered (data-incomplete, BR-RATE-02). Amounts are whole VND 0–1,000,000,000, weights 1–1,000,000 g, rounding step 1–10,000 g, divisor 1,000–20,000 cm³/kg or null (actual weight only), VAT 0–10,000 basis points. Every number must be a plain integer literal: the body reader checks each number's source token, so `15000.0`, `1.5e4` or `15000.0000000000001` (which JSON.parse would round) fail by field name. A repeated key at any level is rejected with the field path of the repeated key (for example `zones[0].brackets[0].fee_vnd`, code `DUPLICATE_KEY`); the code is always `DUPLICATE_KEY`, and a repeated key whose path is not a field of the published create body is shown as `body`, so a client-chosen key name is never echoed. The path is tracked as structured segments (object key or array index) and shown only when every segment is a key of the closed key set at its depth, or an index within its list bound (5 zones, 50 brackets); a literal key that only spells a path, such as a top-level `"zones[0].zone"`, is an unknown top-level key and is shown as `body`. Stored `BIGINT` amounts outside 0..2^53−1 fail the read closed with a non-retryable 500.
5. **D5 — Permissions.** Read: `reconciliation:view_contract_rates`; create: `reconciliation:author_rate_policy`. No new permission or role change. A session without a shop (or a platform admin) is 403 before any shop read.
6. **D6 — Masked audit.** One `rate_version.draft_created` audit row per create in the same transaction: account, service, version, status, zones and bracket count. The free-text source is excluded; the correlation id is recorded only when it is a UUID.
7. **D7 — Errors and transport.** A route-scoped reader in `applyBodyParsers` consumes every body on `/api/v1/rates/versions`: the create body must be identity-encoded UTF-8 `application/json` up to 32 KiB (Content-Length parsed as decimal), other bodies are drained unread. The module's catch-all filter rebuilds canonical errors from string code/message, boolean retryable and string next_action, adds `next_action: LOGIN` to a 401 SESSION_INVALID, maps other HTTP errors by status (5xx to 503) and anything else to 500 INTERNAL_ERROR with one structured log (class name only). Every answer is written with `res.end` and `Cache-Control: private, no-store`, so no ETag and no 304.
8. **D8 — No Idempotency-Key.** A draft has no external effect; a retried POST creates another visible draft version.
9. **D9 — One 404.** A foreign, out-of-grant, unknown or malformed id (including an undecodable `%FF` segment, rewritten before Express decodes it) is the same 404; the same 404 answers a create naming a carrier account outside the shop or the caller's grants.

## Golden examples (interpretation contract for FEAT-RATE-05 and FEAT-AUD-01)

Rule set GOLD-1: carrier account A, service `STANDARD`, divisor 5000, rounding step 500 g, VAT 800 bps on top of the price (`prices_include_vat: false`), `HALF_UP`. `INTRA_PROVINCE`: ≤500 g 15,000; ≤1,000 g 18,000; ≤2,000 g 22,000; extra step 500 g = 2,500. `INTER_REGION`: ≤500 g 30,000; ≤1,000 g 35,000; no extra step.

Interpretation: volumetric g = ⌈L×W×H(cm)×1000 / divisor⌉; chargeable g = max(actual, volumetric); rounded g = max(step, ⌈chargeable/step⌉×step); fee = first bracket with rounded ≤ `up_to_g`, else last fee + ⌈(rounded − last `up_to_g`)/`step_g`⌉ × step fee, else data-incomplete. VAT exclusive: VAT = round(fee × bps / 10,000); inclusive: pre-tax = round(fee × 10,000 / (10,000 + bps)), VAT = fee − pre-tax. Integer arithmetic only.

| ID | Input | Expected |
|---|---|---|
| GX-01 | INTRA_PROVINCE, 300 g, 10×10×10 cm | volumetric 200 g → 500 g → fee 15,000, VAT 1,200, total 16,200 |
| GX-02 | INTRA_PROVINCE, 900 g, 30×20×10 cm | volumetric 1,200 g → 1,500 g → fee 22,000, VAT 1,760, total 23,760 |
| GX-03 | INTRA_PROVINCE, 3,200 g, small | 3,500 g → 22,000 + 3 × 2,500 = 29,500, VAT 2,360, total 31,860 |
| GX-04 | INTER_REGION, 1,400 g | 1,500 g above 1,000 g with no extra step → data-incomplete, no amount |
| GX-05 | INTRA_PROVINCE, exactly 500 g | upper bound inclusive → 15,000, VAT 1,200 |
| GX-06 | INTRA_PROVINCE, 0 g | minimum one step 500 g → 15,000 |
| GX-07 | fee 15,569 at 800 bps exclusive | VAT 1,245.52 → HALF_UP 1,246, UP 1,246, DOWN 1,245 |
| GX-08 | fee 16,200 at 800 bps inclusive | pre-tax 15,000, VAT 1,200, total 16,200 |

A1 stores exactly the GOLD-1 structure and reads it back unchanged (AC-RATE-02-01); the calculation itself is not in A1.

## Author boundary

Claude authors API, data and contract within the allowed paths. No consequential product decision needs human approval beyond D1–D9, which follow the merged FEAT-CLP-01 pattern.

## Slice sizing rule

Plan + A1 is one vertical API slice (create and read one aggregate) of about 650 production TypeScript lines plus the migration; the rest is split below.

| Slice | Deliverable |
|---|---|
| A1 — Draft base-freight versions (this branch) | Tables, create/get API, contract, AC-01…06. |
| A2 — Components and list | COD, insurance, return and surcharge components with their basis; scoped, paged list of versions. |
| A3 — Link to contract documents | Page/clause citations against FEAT-RATE-01 documents once it merges. |
| B1 — Structured rules tab | SCR-RATE-01 structured rules tab: read view, then create form. |

## In scope

`POST /api/v1/rates/versions`, `GET /api/v1/rates/versions/{id}`, tables `rate_contract_versions` and `rate_rules`, OpenAPI and generated types, unit and HTTP + PostgreSQL tests.

## Out of scope

Editing or deleting a draft, approval, effective selection, the rate calculation and simulator, add-on components, version list, zone resolution from addresses, document upload, the SCR-RATE-01 screen, and the legacy `rate_cards` tables.

## Business rules and edge cases

- Tenant from the session only; `merchant_id` or any unknown key at any level is 400 `UNKNOWN_FIELD` reported on its container (`body`, `zones[0]`, …), never by its own name, and nothing is written.
- Validation errors name the contract field (for example `zones[0].brackets[1].up_to_g`) and never echo values or client-chosen key names.
- Impossible dates and `effective_to` before `effective_from` are rejected; duplicate zones, empty or non-ascending brackets are rejected.
- `source_reference` is required, trimmed, at most 512 code points and free of control characters.
- A version is immutable once written (no update route).

## Constitution check

- [x] **Tenant scope**: every query filters by the session `merchant_id`; the account FK is composite `(merchant_id, carrier_account_id)`, rules are `(merchant_id, version_id)`.
- [x] **RBAC & permissions**: guards plus in-transaction recheck on both routes; cross-tenant and cross-grant negative tests.
- [x] **Audit & sensitive data**: structured masked audit; no free text or non-UUID correlation id.
- [x] **VND integer arithmetic**: integer literals only, BIGINT storage, safe-integer read.
- [x] **Carrier reconciliation**: not applicable, no carrier call.
- [x] **Tests at the lowest useful level, test-first where executable**: see the matrix.

## UI states

No UI in A1 (SCR-RATE-01 structured rules tab is Slice B1).

## API, event and data impact

New additive tables `rate_contract_versions` (unique `(merchant_id, carrier_account_id, service_code, version)`, CHECK constraints with explicit IN lists and bounds) and `rate_rules` (one row per zone bracket, unique `(version_id, zone, weight_from_g)`, extra step on the zone's last bracket, both-or-neither CHECK with explicit `IS NOT NULL` so a half-set step cannot pass as UNKNOWN). New operations `createRateVersion`, `getRateVersion` and schemas `Rate*`. No outbox event, job or change to an existing operation.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-RATE-02-01 | An author records GOLD-1 twice and once for another service, then reads it. | 201 DRAFT versions 1, 2 and 1; the read returns the same zones, brackets and extra steps; five rule rows; one masked audit row with the UUID correlation and no source text; no ETag, `private, no-store`. | unit (stored rows round trip) + integration, HTTP + PostgreSQL |
| AC-RATE-02-02 | A body has an unknown key, a bad zone or vocabulary, non-ascending or empty brackets, an out-of-range or non-integer amount (also as a decimal or exponent literal), a repeated key, blank source, bad dates, or exceeds 32 KiB. | 400 VALIDATION_ERROR naming the contract field (or `body`/the container for unknown or non-contract keys) with the code of the detected error, without echoing values or key names, or 413; nothing written in any shop. | unit table + integration |
| AC-RATE-02-03 | No session; create without the author grant; read without the view grant. | 401 or 403 canonical error with meta.correlation_id and no data; a viewer gets 200. | integration, HTTP |
| AC-RATE-02-04 | Another shop reads or creates on this shop's account; an accountant granted only account B reads account A's version; malformed and `%FF` ids. | The same 404 everywhere, no row written; the account-B version reads 200. | unit (path rewrite) + integration, HTTP + PostgreSQL |
| AC-RATE-02-05 | Two creates race for the same account and service. | Distinct consecutive versions, or 409 CONFLICT (retryable) from the unique index; never a duplicate. | test not applicable: race timing is not deterministic in the HTTP suite; covered by the account row lock, READ COMMITTED (D2) and the unique index in the migration |
| AC-RATE-02-06 | A handler fails with a non-HTTP error, or a stored amount exceeds 2^53−1. | 500 INTERNAL_ERROR with meta.correlation_id and no detail; the oversized amount fails closed non-retryable; a 401 SESSION_INVALID carries `next_action: LOGIN`. | unit |
| AC-RATE-02-07 | B1. A rate author opens `/reconciliation/rates/versions/new`, creates a DRAFT version with zones, ascending brackets and optional extra step, reads back the structured rules, and meets 403 or 401. | D4 strict integer validation rejects decimals/exponents/non-ascending/duplicate zones locally; 201 displays full zone/bracket/extra-step breakdown; 403/401 show safe panels without raw text; 0 axe violations. | unit (`rate-version-author.test.ts`); Playwright + axe (`rate-version-author.interactions.spec.ts`) |

## Task breakdown

- [x] `T01` Record D1–D9, golden examples and the matrix.
- [x] `T02` Write unit rows and observe RED per key behaviour.
- [x] `T03` Implement module, migration and contract; unit rows GREEN.
- [x] `T04` [P] Write the HTTP + PostgreSQL suite (AC-01…04).
- [x] `T05` Run the HTTP + PostgreSQL suite in the isolated gate.
- [x] `T06` Slice B1 UI (`/reconciliation/rates/versions/new`) with strict integer validation, zone/bracket/extra-step authoring and read-back view, unit tests (`rate-version-author.test.ts`), and Playwright + axe (`rate-version-author.interactions.spec.ts`).

## Author checklist

- [ ] Run pnpm ai:check (isolated gate) and paste its summary in the PR.

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-RATE-02 --file docs/product-spec/work-items/FEAT-RATE-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/rate-versions/rate-versions.unit.spec.ts src/rate-versions/rate-versions.supertest.spec.ts
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/rate-versions/rate-versions.service.ts:104` — locked create, version numbering, rules and masked audit.
- `apps/api/src/rate-versions/rate-version-input.ts:118` — strict body validation; `:179` structured contract field path for repeated keys.
- `apps/api/src/rate-versions/rate-version-body-parser.ts:24` — integer-literal check; `:61` repeated-key scan on structured segments.
- `apps/api/src/rate-versions/rate-versions.filter.ts:56` — canonical error envelope.
- `prisma/migrations/20261203121000_feat_rate_02_rate_versions/migration.sql:1` — tables, FKs and CHECK constraints.

## Verify & RED

From `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/rate-versions/rate-versions.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-RATE-02-02 | `rate-versions.unit.spec.ts` body reader test | RED with the integer-token reviver disabled (`15000.0` accepted); RED with the repeated-key check disabled; RED with the duplicate path replaced by `body` (round 1 P1-4); RED with non-contract paths shown (round 2 P1-2); RED with the code chosen by the shown field (round 2 P1-3); RED with the unknown key name echoed. RED with the formatted-string path check (a top-level `"zones[0].zone"` key echoed as that field, round 3 P1-1). GREEN: pass. |
| AC-RATE-02-01 | `rate-versions.unit.spec.ts` absolute-form test; supertest absolute-form request via `node:http` | RED with the create matcher reading the mount-stripped `req.url` instead of `originalUrl` (round 1 P1-3). GREEN: pass. |
| AC-RATE-02-02 | `rate-versions.unit.spec.ts` field table | RED with the ascending-bracket check removed. GREEN: pass. |
| AC-RATE-02-06 | `rate-versions.unit.spec.ts` safe-integer test | RED with the 0..2^53−1 bound removed. GREEN: pass. |
| AC-RATE-02-01…04 | `rate-versions.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule); runs in the isolated gate via `apps/api/test-manifest/720-rate-versions.txt`. |

## Codex review record

| Review round | Commit | Verdict | Findings resolved |
|---|---|---|---|
| 1 | `1583eb6b` | CHANGES_REQUIRED | P1-1 extra-step CHECK accepted a half-NULL step → explicit `IS NOT NULL`. P1-2 create inherited DB isolation → `isolationLevel: 'ReadCommitted'`. P1-3 absolute-form POST lost its body → create matcher uses the routed pathname of `originalUrl`. P1-4 repeated key reported as `body` → field path kept. P1-5 rules readback lacked `merchant_id` → added. |
| 2 | `9ddf39e6` | CHANGES_REQUIRED | P1-1 absolute-form supertest wrapped `server()` in a second server with no handler → the Express instance is the request listener. P1-2 non-contract duplicate key names (`private_note`) were echoed → only published create-body paths are shown, else `body`; the same class fixed for unknown keys, now reported on their container. P1-3 `body` fallback lost `DUPLICATE_KEY` → `bodyRejection` takes the code from the error type. |
| 3 | `a10dde96` | CHANGES_REQUIRED | P1-1 a literal top-level key such as `"zones[0].zone"` repeated in the body was echoed as a nested contract field, because the formatted path string was validated → the duplicate reporter keeps a structured path (object keys vs array indexes) and `contractFieldOf` accepts it only when every segment is in the closed key set at its depth (indexes within list bounds), else `body`. Same class re-checked: every other reported `field` in the module is a fixed contract name (unknown keys are reported on their container). |
| 4 | pending | pending | — |

## PR receipt metrics

- `elapsed READY->merge`: pending
- `repair rounds`: pending
- `gate time`: pending
- `cleanup disposition`: PENDING

## Residual limitations

- Drafts cannot be approved, listed or used yet (A2, FEAT-RATE-03/04/05); owner: next slices; risk LOW because a draft never decides a finding.
- Zones are a closed set and service codes are not checked against the carrier catalog until approval; owner: FEAT-RATE-03.
- The HTTP + PostgreSQL suite and the migration were not executed locally; the isolated gate runs them.

## Form error verification

On `/reconciliation/rates/versions/new`, a draft rejected by the browser checks marks each failing input `aria-invalid="true"` with `aria-describedby` pointing at the `role="alert"` error list, and moves keyboard focus to the first failing input in form order; editing an input clears its mark. A malformed lookup id marks and focuses the lookup field and points it at the error banner. Neither case sends a request. The validator now also returns the ids of the failing inputs; the unit test checks them and a new interactions test asserts mark, focus, clearing and no request. Typecheck, targeted lint, format and unit tests passed locally; Playwright runs in hosted CI.

### Follow-up — Visual alignment of the structured rate author
- Use the shared header, cards, lookup and state components; keep the draft, validation, scope and API contracts unchanged.
- Test Vietnamese read-back and private references, keyboard errors and stacked tariff rows at 390 px.
