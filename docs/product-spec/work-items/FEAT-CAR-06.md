# FEAT-CAR-06 — Know which carrier capabilities each account really has, and on what evidence

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CAR-06` |
| Feature ID | `FEAT-CAR-06` |
| Status | `IN_PROGRESS` |
| Delivery order | 35, S02, EPIC-CAR |
| Dependencies | `TASK-FOUND-04` (MERGED). Consumes the merged FEAT-CAR-01 catalog vocabulary and the FEAT-CAR-02 Slice A1 account model and scope (#709). |
| Assigned author | `CLAUDE` (Plan + Slice A1, Slice A2 and Slice B, 2026-12-02, under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | `MEDIUM` — tenant-owned capability evidence that later gates carrier commands; no credential, payload, money or carrier side effect |
| Allowed paths | Listed under Author boundary. |
| Reviewer | Codex — fresh independent cross-family review of the exact implementation head |
| Branch | `feat/feat-car-06-b` |
| Pull Request | A1 #731 (merged as `db112c73` from `feat/feat-car-06-a1`). A2 #751 (merged as `e5d2fed7` from `feat/feat-car-06-a2`). Slice B not yet opened; proposed title `[FEAT-CAR-06] Slice B: show verified and documented capabilities per carrier account`. |

A1 authored in `.worktrees/car06-a1` on base `7beca86c` (origin/main); A2 in `.worktrees/car06-a2` on base `ab248e6e` (origin/main). Slice B authored in `.worktrees/car06-b` on base `ab248e6e` (origin/main).

## Business outcome

A shop owner or delegated carrier manager can see, for each connected carrier account in its own environment, which capabilities (quote, create, cancel, label, tracking and so on) are supported and how strong the evidence is: public documentation only, or confirmed for this account by a connection test, a real carrier call or a partner confirmation. Downstream features can check the same registry before issuing a command instead of assuming a capability from the carrier name. [Catalog §3 FEAT-CAR-06](../docs/01-product/MASTER-FEATURE-CATALOG.md#3-carrier-accounts-and-configuration) · [SCR-CAR-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-car-01-carrier-accounts)

## Source references

| Authority | Requirement used here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md#3-carrier-accounts-and-configuration) | FEAT-CAR-06: per account and environment, evidence level included. |
| [Baseline, Evidence levels](../docs/00-control/BASELINE-AND-DECISIONS.md#evidence-levels) | VERIFIED_OFFICIAL, VERIFIED_PARTNER, COMMUNITY_INDICATION, UNVERIFIED. |
| [Carrier capability matrix](../docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md) | Per-carrier O/P/U defaults (evidence date 2026-08-24); public documentation proves feasibility, not permission; production needs account verification. |
| [Carrier adapter, Capability result](../docs/05-api-integrations/CARRIER-ADAPTER.md#capability-result) | Support SUPPORTED, UNSUPPORTED, PARTNER_CONFIRMATION_REQUIRED, TEMPORARILY_UNAVAILABLE; environment; evidence level and source reference; last verified at. Capability checks precede commands. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | `CarrierCapability.capability` (SERVICEABILITY/QUOTE/CREATE/...) and `CarrierCapability.evidence_level`. |
| [SCR-CAR-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-car-01-carrier-accounts) | Account list column "Verified capabilities/evidence". |
| [FEAT-CAR-01 BR-CAR-06](FEAT-CAR-01.md) | Catalog carriers and services surface an evidence level. |
| [FEAT-CAR-02 D2](FEAT-CAR-02.md) | Account metadata audience and `accountScope` row filter. |

## Preconditions and dependencies

TASK-FOUND-04 is MERGED. FEAT-CAR-02 Slice A1 (#709) is on main: `carrier_accounts` with environment, `loadGrants` and `accountScope`. FEAT-CAR-03, FEAT-CAR-04 and FEAT-CAR-07 are being authored concurrently; A1 touches none of their files and depends on none of their code. FEAT-CAR-04 D3 records `AUTHENTICATE` and `SHOP_ACCESS` on its own test requests; it can write the same result into this registry through the exported `CapabilityRegistry` once both are merged.

## Ambiguity and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. The sources leave the following open; Claude decided them under the Operator's standing authorization (2026-12-02). The Operator may override; the dependent rows then change before A2.

1. **D1 — Storage: current evidence, one row per key.** Table `carrier_capability_evidence` keyed by (merchant, account, environment, capability) holds support, evidence level, source, source reference and `observed_at`. Rationale: the catalog asks for the capability state per account and environment; a history ledger has no consumer yet and CAR-07 already keeps call outcomes. A composite FK binds the row to an account of the same merchant and cascades with it.
2. **D2 — Vocabulary from the specification, not invented.** Evidence levels are the four baseline levels; support values are the four adapter capability states. A stored source is `CONNECTION_TEST`, `CARRIER_CALL`, `PARTNER_CONFIRMATION` or `OFFICIAL_DOCUMENTATION`; `CATALOG_DEFAULT` is only ever computed. Capability codes are the 17 matrix rows in upper snake case plus the CAR-04 probe codes `AUTHENTICATE` and `SHOP_ACCESS`. Database check constraints enforce the closed lists, the capability codes as an explicit `IN` list that a new code must extend by migration. The dispatch suggested DECLARED/DOCUMENTED/TESTED/OBSERVED; the baseline levels take precedence as the higher authority.
3. **D3 — Catalog defaults from the capability matrix.** O → SUPPORTED at VERIFIED_OFFICIAL; P → PARTNER_CONFIRMATION_REQUIRED at UNVERIFIED; U → UNSUPPORTED at UNVERIFIED. A cell mixing O with a constraint ("O/partial", "O/status constrained") counts as O; a cell naming P anywhere ("P/response-dependent", "O ticket surface; business fit P", "Public web only; partner API P") counts as P, the conservative reading. The probe codes have no matrix row, so they appear only once recorded. Defaults are code constants with the matrix date as `source_ref`, reviewed with the code; the matrix document stays the source.
4. **D4 — Effective capability.** Evidence recorded for the account in the account's current environment replaces the default; evidence for the other environment is ignored, so sandbox evidence never describes a production account. `verified_for_account` is true only for recorded SUPPORTED evidence at VERIFIED_OFFICIAL or VERIFIED_PARTNER whose source was observed on the account (`CONNECTION_TEST`, `CARRIER_CALL` or `PARTNER_CONFIRMATION`). Recorded `OFFICIAL_DOCUMENTATION` evidence and catalog defaults are never verified for an account, because the capability matrix says public documentation proves feasibility, not permission.
5. **D5 — Producer contract.** `CapabilityRegistry.record` validates every field (errors name the field only), requires the account to belong to the merchant and to be in the stated environment, and upserts only when `observed_at` is not older than the stored one, returning `RECORDED` or `STALE`. The account check reads the row `FOR SHARE` in the same transaction as the upsert (its own, or the caller's when passed), so the environment cannot change between check and write. `source_ref` is a plain id or a bare document URL: a value containing `?`, `#` or URL userinfo is rejected, not stripped, because a signed URL carries its credential there and a stripped one might no longer identify the document. Leading or trailing whitespace and control or format characters are rejected, no `@` is accepted anywhere, even percent-encoded (malformed escapes in the original value are rejected; then ASCII `%XX` escapes are decoded while any remain and every stage is checked, so `%40` and `%2540` are refused; a `%` left without two hex digits is a literal percent sign and ends decoding, so `100%25.pdf` is accepted, and `100%2525.pdf` is accepted too because its stages `100%25.pdf` and `100%.pdf` hold no `@` and over-encoding a percent hides no credential) or inside a URL nested in the path, and any value containing `://` must be one whole `scheme://host[/path]` URL with a non-empty host, so a prefix or nested URL cannot hide userinfo and `file://C:/...` is refused. Callers may pass only an interactive transaction client: the type refuses a root client, and a root client forced through at runtime (detected by its `$transaction`) is still wrapped in its own transaction, so the `FOR SHARE` lock always spans the upsert. A1 has no HTTP write and no producer; the write is system-side, so no audit row is written in A1.
6. **D6 — Audience and placement.** Same audience as the CAR-02 list and CAR-07: `iam:connect_observe_token` through `PermissionsGuard`, live grants re-read in one RepeatableRead snapshot, `accountScope` applied before paging; PLATFORM_ADMIN is denied; an empty account scope returns an empty list. A separate `carrier-capabilities` module with route `GET /api/v1/carrier-capabilities`, its own exception filter and contract, so A1 edits no CAR-02/03/04/07 file. Every error carries `meta.correlation_id`; non-HTTP errors become a canonical 500 without their message. Only database connectivity failures (Prisma initialization, engine panic, and P1001/P1002/P1008/P1017/P2024/P2028/P2034) become the retryable 503; a programming error in the read stays 500 INTERNAL_ERROR (AC-05). Exception: errors inside the shared `RbacService.getActorPermissions` (main, `apps/api/src/rbac/rbac.service.ts`) are already mapped there to a retryable 503 before this module sees them; A1 does not change shared RBAC and passes that HttpException through unchanged (see Residual limitations).
7. **D7 — Page bound.** `page` reuses the CAR-02 parser (1 to 100000) and the operation documents that maximum inline, as `listWarehouses` and FEAT-CAR-07 D7 do, instead of the shared unbounded `Page` parameter. Rationale: an unbounded offset is a cost without a use; changing the shared parameter would alter other operations.
8. **D8 — Connection test as producer (A2).** The CAR-04 connection test writes `AUTHENTICATE` and `SHOP_ACCESS` evidence through `CapabilityRegistry.record` in the same transaction that stores the test result, with source `CONNECTION_TEST`, the test request id as `source_ref` and the result's `checked_at` as `observed_at`, so the result and the evidence commit or roll back together and a replayed key writes nothing. A capability the probe exercised is `SUPPORTED` at `VERIFIED_PARTNER` (baseline: confirmed in the carrier's sandbox or account by the shop or Ship Dễ, which is what a live probe on the account is). One it disproved (`CARRIER_AUTH_REQUIRED` disproves both; `CARRIER_SHOP_NOT_GRANTED` disproves `SHOP_ACCESS`) is `UNSUPPORTED` at the same level. One it could not decide (timeout, rate limit, outage, invalid response, a shop list cut at its bound) is `TEMPORARILY_UNAVAILABLE` at `UNVERIFIED`: the latest test replaces the earlier one, so a verification the carrier no longer confirms stops counting (fail closed); the next successful test restores it. Evidence is written only while the account is still in the environment that was probed. Carrier call outcomes (`CARRIER_CALL`) have no producer on main yet, because no carrier command exists; each command feature records them through the same `record` call.
9. **D9 — Capability check for command paths (A2).** `CapabilityRegistry.check(tx, {merchant_id, account_id, capability})` reads the merchant's account and its evidence in the caller's transaction and returns `{allowed: true}` or `{allowed: false, outcome}` with outcome `UNSUPPORTED`, `PARTNER_CONFIRMATION_REQUIRED` or `TEMPORARILY_UNAVAILABLE` (the adapter's normalized outcomes). A recorded or default non-SUPPORTED state is returned as is. SUPPORTED allows a production command only when `verified_for_account` (D4; the matrix says production needs account verification) and a sandbox command only at `VERIFIED_OFFICIAL` or `VERIFIED_PARTNER`; otherwise `PARTNER_CONFIRMATION_REQUIRED`. No default and no evidence (probe codes, an unknown carrier) is `UNSUPPORTED`. The caller authorizes and scopes the account first; a foreign, missing or legacy account throws naming the field only. Each command feature maps a refusal to its own canonical error (`CARRIER_UNSUPPORTED` in ERROR-IDEMPOTENCY-RETRY) before any carrier call; A2 adds no HTTP route, contract or migration.
10. **D10 — Slice B screen (2026-12-02).**
   1. *Placement.* FEAT-CAR-02 Slice B (#729, open) owns `apps/web/src/features/carriers/accounts/**` and the Accounts tab in `apps/web/src/app/settings/carriers/page.tsx`, so B adds its own feature folder `apps/web/src/features/carriers/capabilities/**` and route `/settings/carriers/capabilities` (part of SCR-CAR-01) instead of a column in the accounts list. The Accounts tab can link to the route or embed the exported `CapabilityEvidencePanel` once both are merged; no CAR-02 file changes here.
   2. *Verified versus documented.* "Đã xác minh cho tài khoản" appears only when `verified_for_account` is true. A catalog default or recorded public documentation reads "Chỉ theo tài liệu, chưa xác minh"; any other recorded observation reads "Đã ghi nhận, chưa đủ để xác minh". Support, evidence level and source each have a Vietnamese text label; colour is never the only signal. `source_ref` is shown as plain text, never as a link.
   3. *Closed decoding.* Only an exact 200 whose `meta` echoes the requested page, carries a non-empty `correlation_id` and a page size not smaller than the row count, and whose rows match the closed schema, is data. A row claiming `verified_for_account` without SUPPORTED support, a VERIFIED_OFFICIAL or VERIFIED_PARTNER level and a CONNECTION_TEST, CARRIER_CALL or PARTNER_CONFIRMATION source (the contract rule; this covers catalog defaults and public documentation), recorded evidence without `observed_at`, or an unknown enum value turns the whole answer into the error state, never into partial data. Server messages are never rendered; a correlation ID is shown only when it matches `[A-Za-z0-9._:-]{1,128}`.
   4. *States and recovery.* Loading, empty (link to the Accounts tab), data, forbidden (own state, no retry, stops further requests even when the 403 answers an older request), expired (sign-in link that clears the local session first), 400 (back to the first page), 500 and 503 (nothing changed, correlation ID, retry). The header refresh shows only with data or after a 500/503. Refresh, paging and retry are disabled while a request is pending, and an answer for a superseded request is dropped.
   5. *Paging.* The panel asks for `page_size=50` (the contract default); "Trang sau" is enabled only after a full page, and an empty later page offers the first page.
   6. *Evidence level of AC-08.* The journey runs against stubbed `listCarrierCapabilities` responses over an esbuild bundle of the real panel, as FEAT-ADR-01 B and FEAT-CAR-02 B do; a live-API browser journey is a residual limitation.

## Author boundary

Claude authors A1 because it is a bounded registry and read model on merged code with no carrier side effect; Codex reviews. A1 paths:

- `apps/api/src/carrier-capabilities/**`, one module registration in `apps/api/src/app.module.ts`, test registration in `apps/api/package.json`.
- `prisma/schema.prisma` (new model and one back-relation), `prisma/migrations/20261202170000_feat_car_06_capability_evidence/`.
- `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts` (generated), `packages/contracts/src/index.ts`.
- This Work Item, its register row and the FEAT-CAR-06 row of `docs/product-spec/docs/00-control/TRACEABILITY.md`.

A2 wires the CAR-04 connection test as a producer (D8) and adds the command capability check (D9). A2 paths: `apps/api/src/carrier-capabilities/capability-check.ts`, `capability-registry.ts` (the `check` method), `capability-a2.*.spec.ts`; `apps/api/src/carrier-accounts/connection-evidence.ts`, `connection-test.service.ts` and `carrier-accounts.module.ts` (imports `CarrierCapabilitiesModule`); `apps/api/test-manifest/600-carrier-capability-a2.txt`; this Work Item, its register row and traceability row. Slice B paths (D10.1):

- `apps/web/src/features/carriers/capabilities/**`, `apps/web/src/app/settings/carriers/capabilities/page.tsx`.
- `apps/web/src/tests/carrier-capabilities.test.ts`, `apps/web/e2e/carrier-capabilities.interactions.spec.ts`, their registration in `apps/web/package.json` (unit script) and `apps/web/playwright.interactions.config.ts` (test match only).
- This Work Item, its register row and the FEAT-CAR-06 traceability row.

## Slice sizing rule

A1 is about 420 hand-written production lines in the new module plus migration, schema and wiring; generated contracts and OpenAPI are outside the estimate. Each file stays under 300 lines.

## In scope

A1: capability vocabulary and matrix defaults, the validated tenant- and environment-bound registry write with monotonic `observed_at`, the guarded read of effective capabilities per in-scope account with page and page_size, canonical errors with `meta.correlation_id`, OpenAPI and generated types.

A2: connection test results recorded as AUTHENTICATE and SHOP_ACCESS evidence in the result's transaction, and the capability check helper with its normalized refusal outcomes.

## Out of scope

Calling a carrier or adapter `getCapabilities` (CAR-04 and adapters), wiring CAR-04 or call outcomes as producers (A2), blocking commands on missing capability (A2 helper, enforced by each command feature), per-service capability constraints, operator or shop editing of evidence, evidence history, health (FEAT-CAR-07). Slice B adds no API, contract or migration change and does not edit the CAR-02 Accounts tab.

## Business rules and edge cases

- Tenant and account scope are resolved server-side on every request; an account in another tenant never appears, and evidence cannot be written for another tenant's account (account check plus composite FK).
- An account without recorded evidence shows the catalog defaults with `observed_at` null and `verified_for_account` false; that is truthful "documented, not verified".
- Evidence for another environment is ignored; writing evidence for an environment the account is not in is rejected.
- An older observation never overwrites a newer one; an equal timestamp replaces it (last writer).
- Accounts without an environment (legacy) are excluded, as in the CAR-02 list.
- Validation errors name the field only, never a submitted value. No payload, token or PII is stored or returned.
- Repeated GETs are safe and change nothing.

## Constitution check

- [x] **Tenant scope**: account query and evidence query both filter by session merchant; the write checks merchant, account and environment and the FK binds the row to the owning tenant.
- [x] **RBAC & permissions**: `SessionGuard`, `PermissionsGuard` and live grants; empty scope denies.
- [x] **Audit & sensitive data**: no payload, token or PII; the read is not a sensitive action and A1 has no user-initiated write, so no audit row is written.
- [x] **VND integer arithmetic**: no money.
- [x] **Carrier reconciliation**: no carrier operation is issued.
- [x] **Tests at the lowest useful level**: defaults, merge and validation by unit tests; HTTP + PostgreSQL for scope and write integrity.

## UI states

Slice B on SCR-CAR-01: loading, empty (no accounts), per-capability chip with text label for support and evidence level, "Đã xác minh cho tài khoản" only when `verified_for_account`, catalog defaults labelled as documentation only, forbidden and session-expired guidance, 500/503 retry with correlation ID.

## API, event and data impact

- `GET /api/v1/carrier-capabilities?page&page_size` → `data[]` of `CarrierAccountCapabilities` (account id, carrier, alias, environment, `capabilities[]`), `meta { correlation_id, page, page_size }`. 400 VALIDATION_ERROR, 401, 403, 500, 503. Additive; no existing operation changes.
- New table `carrier_capability_evidence` with unique key `(merchant_id, account_id, environment, capability)` and check constraints. Additive migration.
- `CapabilityRegistry` is exported by `CarrierCapabilitiesModule` for producers.
- No event, outbox message or job in A1.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CAR-06-01 | A1. Owner has a tested sandbox account, an untouched one, a production one and a legacy one | 200 per in-scope account: recorded QUOTE and AUTHENTICATE evidence with source, reference, time and verified flag; 17 catalog defaults elsewhere with null time; legacy excluded; no credential field | integration, HTTP + PostgreSQL |
| AC-CAR-06-02 | A1. Another tenant, a delegate scoped to one account, an empty scope, a role without permission, PLATFORM_ADMIN, an expired session and a bad page size | Foreign rows and evidence never appear; delegate sees only its account; empty scope gets []; 403/403/401/400 canonical errors with matching correlation and no data | integration, HTTP + PostgreSQL |
| AC-CAR-06-03 | A1. Compute effective capabilities from defaults and evidence for several carriers and environments | Matrix mapping per D3; evidence wins only in its own environment; verified only for recorded SUPPORTED at a verified level | unit |
| AC-CAR-06-04 | A1. Record evidence with a bad id, environment, capability, support, level, source, reference or time | Each is rejected naming only the field; no submitted value appears | unit |
| AC-CAR-06-05 | A1. Record for a foreign tenant's account, for the wrong environment, an older observation, and a non-HTTP read failure | Foreign and wrong-environment writes rejected; older observation STALE and row unchanged; 500 INTERNAL_ERROR with correlation and no internal message | integration, HTTP + PostgreSQL |
| AC-CAR-06-06 | A2. A CAR-04 connection test succeeds, then a later one fails | AUTHENTICATE and SHOP_ACCESS evidence follow the latest test result for that account and environment | integration, PostgreSQL |
| AC-CAR-06-07 | A2. A command path checks a capability that is unsupported or unverified in production | The check returns the canonical UNSUPPORTED or PARTNER_CONFIRMATION_REQUIRED outcome before any carrier call | unit + integration |
| AC-CAR-06-08 | B. Owner opens SCR-CAR-01 with documented and verified capabilities | Accessible Vietnamese evidence view from the listCarrierCapabilities API distinguishes documented from verified | e2e, browser over stubbed API transport (D10.6) |
| AC-CAR-06-09 | B. Loading, empty, forbidden, expired and 500/503 states | Each state explicit with recovery and correlation ID | integration, component states |

## Task breakdown

- [x] `T01` [P] Write the A1 unit tests (AC-03, AC-04) and Supertests (AC-01, AC-02, AC-05).
- [x] `T02` Implement migration, vocabulary, registry, service, controller, filter and contract to pass `T01`.
- [x] `T03` A2: failing tests for AC-06–07, then producer wiring and the command capability check.
- [x] `T04` [P] B: failing component and journey tests for AC-08–09.
- [x] `T05` B: capability evidence screen on SCR-CAR-01 (D10.1); run the web verification suite and attach evidence.

## Author checklist

- [ ] Run pnpm ai:check and paste its summary in the PR (controller runs it in the isolated gate).

## Verification commands

```text
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-CAR-06 --file docs/product-spec/work-items/FEAT-CAR-06.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-capabilities/carrier-capabilities.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-capabilities/carrier-capabilities.supertest.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-capabilities/capability-a2.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-capabilities/capability-a2.supertest.spec.ts
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test:specs
pnpm ai:check
git diff --check
```

## WHERE (key files and lines)

- `apps/api/src/carrier-capabilities/capability-catalog.ts:41` — D3 matrix defaults; effective merge (D4) at `:93`.
- `apps/api/src/carrier-capabilities/capability-registry.ts:119` — producer API (D5); validation at `:81` (`safeRef` at `:65`); locked account check and monotonic upsert at `:133`.
- `apps/api/src/carrier-capabilities/carrier-capabilities.service.ts:52` — live grants and CAR-02 account scope; 503 only for connectivity at `:17`.
- `apps/api/src/carrier-capabilities/carrier-capabilities.controller.ts:34` — guarded GET; filter at `carrier-capabilities-exception.filter.ts:16`.
- `prisma/migrations/20261202170000_feat_car_06_capability_evidence/migration.sql` — table, key and checks; model at `prisma/schema.prisma:1446`.
- `docs/product-spec/contracts/openapi.yaml:2381` — listCarrierCapabilities.
- `apps/web/src/features/carriers/capabilities/api.ts` — B closed decoding (`isCapability`, `decodeCapabilities`, D10.3).
- `apps/web/src/features/carriers/capabilities/labels.ts` — B verified versus documented label (`verificationLabel`, D10.2).
- `apps/web/src/features/carriers/capabilities/CapabilityEvidencePanel.tsx` — B states, pending lock, stale drop and forbidden lock (`load`, D10.4).
- `apps/web/src/app/settings/carriers/capabilities/page.tsx` — B route.
- A2: `apps/api/src/carrier-accounts/connection-evidence.ts:30` — D8 result-to-evidence mapping; written in the result transaction at `connection-test.service.ts:253`, after the merchant-scoped account row lock at `:229`.
- A2: `apps/api/src/carrier-capabilities/capability-check.ts:23` — D9 decision; tenant-bound read at `:66`; `CapabilityRegistry.check` at `capability-registry.ts:158`.

## Verify & RED

Unit, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/carrier-capabilities/carrier-capabilities.unit.spec.ts`.

- RED (2026-12-02, merge without the environment filter): pass 1, fail 1. AC-03 `actual 'CARRIER_CALL', expected 'CATALOG_DEFAULT'` for production evidence on a sandbox account.
- RED (validation without the source check): pass 1, fail 1. AC-04 `Missing expected exception`.
- GREEN: pass 2, fail 0.

Slice B, from `apps/web`: `pnpm exec tsx src/tests/carrier-capabilities.test.ts` and `pnpm test:interactions --workers=1`.

- RED (2026-12-02, three mutations together: label verified from SUPPORTED at VERIFIED_OFFICIAL instead of `verified_for_account`; decoder accepting a verified catalog default; "Trang sau" not disabled while pending): unit pass 1, fail 2; interactions 5 passed, 3 failed (documented versus verified, paging lock, malformed success).
- GREEN: unit 3/3; interactions 34 passed (capabilities 8, carrier catalog 17, address 9), 0 failed, 0 skipped.

Supertest: `tsx --tsconfig tsconfig.json --test src/carrier-capabilities/carrier-capabilities.supertest.spec.ts` with an injected `DATABASE_URL`. Not run by the author (no Docker in the writer environment); the controller runs it in the isolated gate. Expected RED on the base: 404 for every GET where 200 is expected, and `CapabilityRegistry` missing for AC-05.

### A2 RED and GREEN

Unit, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/carrier-capabilities/capability-a2.unit.spec.ts`.

- RED (2026-12-02, base `ab248e6e`, tests before code): the file fails to load (`connection-evidence` and `capability-check` missing): pass 0, fail 1.
- Causal RED (production check allowing any SUPPORTED, and `CARRIER_SHOP_NOT_GRANTED` not mapped as a denial): pass 0, fail 2.
- GREEN: pass 2, fail 0; the A1 and CAR-04 unit specs still pass (6 of 6).

Supertest `capability-a2.supertest.spec.ts` with an injected `DATABASE_URL`: written and type-checked, not run by the author (no Docker in the writer environment); the controller runs it in the isolated gate. Expected RED on the base: AC-06 finds no AUTHENTICATE evidence after a test, AC-07 has no `check` method.

## Codex review record

| Review round | Commit | Verdict | Findings resolved |
|---|---|---|---|
| 1 | 4f10dd04 | FAIL | 8: account-observed verification, secret-bearing source_ref, locked environment check, closed capability list, 500 vs 503, 3.1 null types, documented page bound, type-checked ids |
| 2 | 8b065352 | FAIL | 3: whitespace-prefixed and mid-string userinfo in source_ref, root client bypassing the lock transaction, RBAC permission-read errors as 503 (recorded as a pre-existing shared-RBAC limitation) |
| 3 | pending | pending | — |
| A2-1 | faa67b2e | FAIL | 1 (P1): an ACTIVE retest read the environment unlocked, so a concurrent switch made the registry reject evidence and roll back the result (stuck PENDING on replay); the result transaction now locks the merchant-scoped account row `FOR UPDATE` first, as `prepare` does, so the result always commits and evidence is written only for the still-current environment |
| A2-2 | pending | pending | — |

## Slice B review record

| Review round | Commit | Verdict | Findings resolved |
|---|---|---|---|
| 1 (Gemini, cross-family) | 45ef1acb | FAIL | P1: decoder trusted `verified_for_account` on any non-catalog row (documentation, UNSUPPORTED, UNVERIFIED); now the full contract rule (D10.3), two unit inputs added, causal RED shown. P2s also fixed: header refresh hidden for 400/401/403, `aria-busy` during first load, empty `correlation_id` rejected |
| 2 | 9788ce1c | FAIL | P1: header "Làm mới" followed the generic `error` kind, so a malformed 200 (e.g. empty `meta.correlation_id`) and a network failure showed it, wider than D10.4. Failures now carry the HTTP status and the header refresh shows only with data or after a 500/503; the malformed interaction asserts it is hidden (causal RED shown), the 500/503 interaction asserts it is shown |
| 3 | pending | pending | — |

## PR receipt metrics

- `elapsed READY->merge`: pending
- `repair rounds`: pending
- `gate time`: pending
- `cleanup disposition`: PENDING

## Residual limitations

- A2 wires the CAR-04 connection test only; `CARRIER_CALL` evidence waits for the first carrier command feature, which records it through `CapabilityRegistry.record` and calls `check` before its carrier call. Owner: each command feature (quote, create, cancel). Risk: low; without evidence a production command is refused as PARTNER_CONFIRMATION_REQUIRED, which fails closed.
- A transient connection test failure turns AUTHENTICATE and SHOP_ACCESS to TEMPORARILY_UNAVAILABLE until the next successful test (D8). Owner: Operator, if a softer rule is wanted. Risk: low; it only withholds verification.
- Catalog defaults are code constants mirroring the 2026-08-24 matrix; a matrix change needs a code change in the same PR. Owner: whoever updates the matrix.
- The CAR-02 account list does not yet embed or link capabilities: Slice B ships `/settings/carriers/capabilities` and `CapabilityEvidencePanel` (D10.1); the Accounts tab links to it after FEAT-CAR-02 Slice B (#729) merges. Owner: FEAT-CAR-02 B follow-up. Risk: low.
- Slice B is proven against stubbed API responses, not a live-API browser journey (D10.6). Owner: E2E journey suite. Risk: low; the decoder rejects any answer outside the closed contract.
- Supertests were written but not executed by the author; the isolated gate result is pending.
- Pre-existing cross-module limitation: `RbacService.getActorPermissions` on main maps every error while reading the user or custom role, including an unexpected `TypeError`, to a retryable `503 SERVICE_UNAVAILABLE`. The list calls it inside its transaction, so such a programming error answers 503 rather than 500. This module's own mapping is connectivity-only and preserves HttpExceptions as thrown. Owner: RBAC (FEAT-RBAC-01 follow-up) to narrow that catch to connectivity errors for every caller. Risk: low; a client retries a request that fails again, with a correlation ID.

### Capability error response follow-up (2026-12-08)

Unstructured HTTP exceptions return a fixed Vietnamese message and retain their HTTP status and correlation ID. Canonical guard errors continue to pass through. The focused unit test reproduces the previous diagnostic disclosure and checks the safe 4xx and 5xx responses plus a canonical guard error.
