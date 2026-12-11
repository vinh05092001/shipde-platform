# FEAT-ADR-02 — Translate canonical administrative codes to each carrier's identifiers, versioned

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-ADR-02` |
| Feature ID | `FEAT-ADR-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 43, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). A1 uses merged `FEAT-AUTH-06` sessions, `FEAT-RBAC-01` capabilities and the `FEAT-CAR-01` carrier codes. It consumes the canonical codes defined by `FEAT-ADR-01` (PR #713) by format only and imports none of its code. |
| Assigned author | `MIMI` (Slice B UI, 2026-12-06; Slices A1–A3 by `CLAUDE`) |
| Difficulty | `L3` |
| Reuse Decision | IN_REPO — SessionGuard, RbacSeedGuard, PermissionsGuard, CanonicalApiException, CorrelationMiddleware, the `CarrierCodeEnum` and the module filter pattern. No new dependency. |
| Risk | MEDIUM. A wrong or guessed carrier identifier routes and prices a parcel to the wrong place. |
| Allowed paths | `apps/api/src/carrier-address-mapping/**`, `apps/api/test-manifest/670-carrier-address-mapping-import.txt` (Slice A2), Slice A3: `apps/api/src/quotes/{live-quotes.service,quote-fanout,quote-address,carrier-quote-client,quotes.module}.ts`, `apps/api/src/quotes/{live-quotes,quote-comparison,routing-decision}.supertest.spec.ts` (reader stub only), `apps/api/src/quotes/{quotes,quote-comparison,quote-address}.unit.spec.ts`, `apps/api/src/shipment-create/{shipment-create.service,shipment-create-account,shipment-create-address,carrier-create-gateway,shipment-create.module}.ts`, `apps/api/src/shipment-create/shipment-create-fixture.test.ts`, `apps/api/src/shipment-create/*address*.spec.ts`, `apps/api/src/shipment-create/shipment-create.unit.spec.ts`, `apps/api/test-manifest/1720-carrier-address-gate.txt`, `apps/api/src/app.module.ts`, `apps/api/package.json`, `prisma/schema.prisma`, `prisma/migrations/20261202150000_feat_adr_02_carrier_address_mappings/**`, `apps/web/src/features/carrier-address-mappings/**`, `apps/web/src/app/settings/address-mappings/page.tsx`, `apps/web/src/tests/carrier-address-mappings.test.ts`, `apps/web/e2e/carrier-address-mappings.interactions.spec.ts`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and `docs/product-spec/docs/00-control/TRACEABILITY.md`. Event-audit slice (2026-12-09): `apps/web/e2e/cod-ledger-harness.ts`. |
| Reviewer | Codex, independent cross-family review of the exact head |
| Branch | `feat/feat-adr-02-b-address-mappings-ui` |
| Pull Request | A1 #741, A2 #757, A3 merged. Slice B pending (`[FEAT-ADR-02] Slice B: carrier address mapping resolver UI (/settings/address-mappings)`). |

## Business outcome

When Ship Dễ quotes or books a parcel, each carrier needs the destination in its own identifiers (for GHN, a province ID, district ID and ward code). The shop has confirmed a canonical province, district and ward once; Ship Dễ translates those codes to the carrier's identifiers from a versioned, sourced mapping. When a code has no mapping for that carrier, Ship Dễ says so and never sends a guessed identifier. A mapping change does not alter how an earlier date resolves. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md#4-orders-addresses-and-quotes)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-ADR-02: canonical-to-carrier identifiers, versioned. FEAT-ADR-01 owns the canonical codes. |
| [Domain model](../docs/04-data/DOMAIN-MODEL-ERD.md) | `Address` and `CarrierAddressMapping` are separate entities. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | `Address.canonical_province/district/ward`, user-confirmed if ambiguous (BR-ADR-01). |
| [GHN](../docs/05-api-integrations/GHN.md) | Province/district/ward master data is a GHN API surface. GHN IDs are used only inside adapter mappings; the domain keeps the canonical address. Provider behavior is pinned at implementation time. |
| [Carrier adapter](../docs/05-api-integrations/CARRIER-ADAPTER.md) | Adapters translate canonical data to provider requests. |
| [Risks](../docs/09-delivery/RISKS-OPEN-ISSUES.md) | Wrong address mapping causes a wrong route or price; mitigated by versioned mapping and user confirmation. |
| FEAT-ADR-01 design (PR #713, `work-items/FEAT-ADR-01.md` on `feat/feat-adr-01-a1`) | Canonical codes are GSO digit strings; a ward's parent may be the province after the 2025 reorganization (its D1). |

## Decisions

Recorded by the author (Claude) on 2026-12-02 (D8 and the D3–D7 refinements after the first and second cross-family reviews) under the Operator's standing authorization. The Operator may override; each choice is local to the slices named.

1. **D1 — No production mapping data in A1.** The specification provides no carrier identifier dataset; GHN.md names the GHN master-data API as the source and requires pinning provider behavior at implementation time. A1 ships the versioned store and the resolution read; tests use clearly synthetic identifiers. Until A2 imports a verified snapshot, every resolution returns `NOT_MAPPED`/`NO_EFFECTIVE_VERSION`. Rationale: identifiers typed from memory would be exactly the guess this feature exists to prevent.
2. **D2 — Platform reference data, no tenant column.** Carrier administrative identifiers are carrier-wide, not per shop or per carrier account, so the tables carry no `merchant_id` and every shop reads the same rows. The route still requires a shop session and a capability. The cross-tenant check therefore asserts that two shops get identical results containing no shop data, instead of a denied read.
3. **D3 — Model.** `carrier_address_mapping_versions` holds one row per carrier version: label, effective range `[effective_from, effective_to)`, `source` and `evidence_ref` (provenance such as a snapshot checksum). `carrier_address_mappings` holds `(version, level, canonical_code) → carrier_identifier`, unique per version, level and code. Levels are mapped independently, a ward without a district is allowed (two-tier units), and parent consistency is owned by the FEAT-ADR-01 confirmed address. Identifiers are opaque strings up to 64 characters because carriers use both numeric IDs and string codes; a CHECK rejects an identifier made only of the code points JavaScript `trim()` removes (listed explicitly, so the result does not depend on the database locale), and the resolution also treats a blank one as unmapped, so `MAPPED` always carries something to send.
4. **D4 — Effective version.** For a carrier and instant `at`, the version with the latest `effective_from ≤ at` whose `effective_to` is null or after `at`. `(carrier_code, effective_from)` is unique, so the choice is deterministic; a CHECK keeps `effective_to > effective_from`. Range boundaries are stored at whole milliseconds (a CHECK rejects finer values; A2 writes them from JavaScript `Date`, which has no finer precision), so the millisecond ISO `effective_from`/`effective_to` in the response are the stored values. Another CHECK keeps boundaries finite and within UTC years 0000–9999 (PostgreSQL 1 BC–9999 AD): `infinity` or a 5-digit year would be selected by a lookup and then fail to decode in Prisma, a 500 instead of a result. This is simpler than serializing the database text value, and every writer already has millisecond precision. Overlap is not blocked in the database (that needs the `btree_gist` extension); the A2 import rejects an overlapping version. Versions are append-only: no update or delete API exists.
5. **D5 — API input.** `GET /api/v1/carrier-address-mappings/resolve` with `carrier_code` (canonical code only; legacy aliases are rejected so a consumer cannot depend on them), `province_code`, optional `district_code` and `ward_code` (1–10 digits, leading zeros kept) and optional `at` (RFC 3339 with seconds and a zone, matching the contract's `date-time` and pattern; default: now). Impossible calendar values (2026-02-30, 24:00) fail a round-trip check (built with `setUTCFullYear`, so years 0000–0099 stay literal) and are `INVALID_FORMAT` instead of rolling over to another day. An offset that moves the UTC instant outside years 0000–9999 (`9999-12-31T23:30:00-01:00`) is also `INVALID_FORMAT`: the database cannot take it. `at` is limited to millisecond precision: a JavaScript `Date` would silently truncate microseconds, so a finer instant could be compared as a different one at a boundary; rejecting it is simpler and more explicit than comparing at microsecond precision in raw SQL. Codes are not personal data, so a query string is acceptable. Unknown parameters give one `query`/`UNKNOWN_FIELD`, repeated ones `INVALID_TYPE`; values and names are never echoed.
6. **D6 — Result and access.** 200 with `MAPPED` only when every supplied level has an identifier in the effective version; otherwise `NOT_MAPPED` with `reason` `NO_EFFECTIVE_VERSION` or `CODE_NOT_MAPPED` and the first `unmapped_level`. A missing level is never filled from a parent, another level, another version or another carrier. Per-level identifiers are returned with null for gaps so the gap is visible; callers must not send a carrier request on `NOT_MAPPED`. Guards: RbacSeedGuard, SessionGuard and PermissionsGuard with `order:view_create` (same capability as the FEAT-ADR-01 preview; resolution serves order creation and quotes). A session without a shop is 403. The guard's result is re-checked inside the read: one RepeatableRead transaction re-reads the session, user, role and permissions against the session's shop with ordinary reads and then reads the mapping, so a user moved to another shop between the guard and the read cannot use that shop's role. This read-only GET takes no row locks: `lockAndAuthorizeActor`'s FOR UPDATE locks would deadlock with role deletion and serialize every shop on the shared system role rows. A session that expired (absolute lifetime or inactivity limit, decided by `SessionService`'s exported `isSessionExpired`) or was revoked after the guard gives 401 `SESSION_INVALID` with `next_action: LOGIN`, as the operation's response declares. Responses are `private, no-store`; the body is written without Express `send()`, so no ETag is generated and the route never answers 304 (as FEAT-CAR-08 D8).
7. **D7 — Module boundary.** Own folder `apps/api/src/carrier-address-mapping/` with its own catch-all filter (canonical envelope with `meta.correlation_id`; only an error object with string `code`, string `message` and boolean `retryable` passes through, other HTTP errors are mapped by status; a non-HTTP failure is 500 `INTERNAL_ERROR` without detail and is logged by class name only). One additive import in `app.module.ts`. Nothing in `apps/api/src/addresses/` is imported or changed.
8. **D8 — HTTP test database and fixtures.** The HTTP + PostgreSQL spec uses the injected `DATABASE_URL`; only when `GITHUB_ACTIONS` is `true` (CI copies `.env.example`, does not export `DATABASE_URL` and starts its own PostgreSQL on localhost:5433) does it fall back to that runner URL. Anywhere else, `CI=1` included, it fails fast with `[FAIL_CLOSED]` when the URL is missing or unparseable (as FEAT-CLP-01 D11). Its synthetic JT versions live in one of 5000 disjoint 64-day slots between the years 1001 and 1900; the `(carrier_code, effective_from)` unique key makes a concurrent run that picked the same slot fail and retry elsewhere, so two runs never see each other's versions.

9. **D9 — Snapshot import (Slice A2).** Recorded by Claude on 2026-12-02 under the Operator's standing authorization.
   - **Input.** An operator runs `pnpm --filter @shipde/api exec tsx src/carrier-address-mapping/mapping-import-cli.ts import --file PATH --sha256 HEX --source SRC` on a local file; nothing is downloaded. The file is a prepared crosswalk in format `shipde.carrier-address-mapping.v1`: `carrier_code`, `version` (1–40 of `A-Z a-z 0-9 . _ -`), `effective_from`, `effective_to` (or null) and `entries` of `{level, canonical_code, carrier_identifier}`. A raw GHN master-data export has no canonical codes, so converting it is the operator's reviewed step before the import; no identifier is derived here.
   - **Provenance.** The SHA-256 of the reviewed file (hex, either case, so PowerShell `Get-FileHash` output works) is checked before parsing (`CHECKSUM_MISMATCH`); the version stores `source` and `evidence_ref = sha256:<hex>`. Files are capped at 16 MiB (checked before reading) and 20,000 entries.
   - **Validation, all or nothing.** A key repeated in one object (compared after unescaping) is `DUPLICATE_KEY`, because `JSON.parse` would keep only the last value and the first would never be validated. Exact keys at both levels; the carrier through the shared alias table (`CARRIER_BOUNDARY_ALIASES`, own keys only) and then membership in `CarrierCode`; instants by the D5 rules; `effective_to > effective_from`; codes 1–10 digits; identifiers non-blank strings of at most 64 code points without control characters or lone surrogates. JSON numbers are rejected as identifiers, so nothing is rounded. A duplicate `(level, code)` is `DUPLICATE_CODE`. Errors name a code and a position (`entries[12]`), never content.
   - **Writes.** One transaction at READ COMMITTED (set explicitly, whatever the database default) under a per-carrier advisory lock, so every statement after the lock sees an import committed while this one waited; under REPEATABLE READ the lock statement itself would fix an older snapshot. The same carrier, label and checksum again is `UNCHANGED`, whatever `--source` is given; the stored source stays as first imported. The label with other content is `VERSION_EXISTS`. `effective_from` must be at least 10 minutes after the database clock read after the lock (`NOT_FUTURE`). The margin is longer than the transaction can live (10 s wait + 120 s timeout), so a version always commits before its start and no instant that could already have been resolved changes its answer; it also absorbs clock skew between the database and API hosts. The CLI prints only the outcome code, the new version id, the entry count and whether a version was superseded; no label or other file content. Each run prints exactly one JSON record, after the client disconnects: a failed disconnect adds `disconnect: "FAILED"` and `disconnectError` (the class name only) to the import record (`IMPORTED`, `UNCHANGED` or `REJECTED`) and exits 1. Overlap with an existing range is `OVERLAPPING_RANGE`, with one exception: when the only overlap is the carrier's open-ended version that started earlier, the import ends it at the new `effective_from`. This is the only change to an existing row; D4's append-only rule otherwise holds. No HTTP route or audit row is added: the import is an operator step with database access, as FEAT-ADR-01 A3.

10. **D10 — Carrier calls resolve the address first (Slice A3).** Recorded by Claude on 2026-12-04 under the Operator's standing authorization.
   - **Shared gate.** `carrier-address-gate.ts` turns canonical codes into the carrier's identifiers through `readResolution` on the transaction the caller already holds (D4 and D6 rules unchanged: exact level and code of the one effective version, never borrowed). The answer is `MAPPED` with the identifiers and mapping version, or a refusal: `NOT_CONFIRMED` (no confirmed province code), `NO_EFFECTIVE_VERSION`, or `CODE_NOT_MAPPED` with the first unmapped level. The gate checks no permission of its own: the action's capability already gates it (`shipment:quote_carrier`, `shipment:create_update`). The reader is injected (`CARRIER_ADDRESS_READER`, default `readResolution`) so HTTP specs of other features can stub it.
   - **Quotes.** `POST /shipping-options/live-quotes` and the comparison and routing routes that share its service resolve origin and destination once per carrier code, in the eligibility snapshot, at the request's receipt instant. An account whose carrier is refused is never asked: `CODE_NOT_MAPPED` is `UNSUPPORTED` with `reason_code` `ORIGIN_<LEVEL>_NOT_MAPPED` or `DESTINATION_<LEVEL>_NOT_MAPPED` (a definite answer for that address and mapping version); `NO_EFFECTIVE_VERSION` is `UNKNOWN_ERROR` `ADDRESS_MAPPING_UNAVAILABLE`, a deployment gap like `ADAPTER_UNAVAILABLE`, not a carrier answer (BR-AVL-02). Its `latency_ms` is 0 and the account keeps its place in the result order. Other accounts are asked as before and the adapter receives the resolved identifiers as a fourth argument. Quote codes are request input, so `NOT_CONFIRMED` cannot arise there; a code that is not a digit string is `CODE_NOT_MAPPED`.
   - **Create.** `POST /shipment-drafts/{id}/create` (and bulk create, which runs it per draft) resolves the order's confirmed recipient codes (FEAT-ADR-01 A2) for the account's carrier at the claim instant, in the claim snapshot after the account and capability checks and before the draft moves. A refusal is 422 `CARRIER_ADDRESS_NOT_MAPPED`, not retryable, with one field: `recipient_address` `NOT_CONFIRMED` (next action `CONFIRM_ADDRESS`) or `NO_EFFECTIVE_VERSION`, or `recipient_address.province|district|ward` `NOT_MAPPED` (next action `CHOOSE_ANOTHER_ACCOUNT`). Nothing is written and no carrier call is sent. The frozen create request carries `recipient_address` with the identifiers. A retry claim resolves again at its own instant; a refusal there stops the lineage for a person (`MANUAL`), as a lost account grant does (FEAT-SHP-02 D4, D5).
   - **Pickup.** The create request carries no pickup address today (the carrier account's registered shop is the sender), so the warehouse pickup codes are not resolved in A3; that waits for the slice that sends a pickup address.

## Out of scope

Fetching or converting raw carrier master data, real carrier adapters, resolving the warehouse pickup address on create (D10), reverse mapping from carrier identifiers to canonical codes, admin editing and UI. Each is a later slice below or another feature.

## Business rules and edge cases

- Never guess: a code absent from the effective version is `NOT_MAPPED`, even if an older version or another level has it.
- The instant `effective_to` is reached belongs to the next version (`[from, to)`); before the first version or after a closed last version there is no effective version.
- One carrier's mapping is never used for another carrier.
- The same input and data give the same result.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-ADR-02-01 | A1. The query misses carrier or province, uses a legacy alias, a non-digit code, a zone-less instant, a repeated or an unknown parameter. | Field reasons REQUIRED, INVALID_FORMAT, INVALID_TYPE or one query UNKNOWN_FIELD; no submitted value or parameter name is echoed. | unit |
| AC-ADR-02-02 | A1. Every supplied level has an entry in the effective version, with or without a district. | MAPPED with each identifier, the version, range and source; identical on repeat. | unit |
| AC-ADR-02-03 | A1. A supplied code has no entry at its level in the effective version. | NOT_MAPPED, CODE_NOT_MAPPED, the first unmapped level and a null identifier; nothing is borrowed from another level. | unit |
| AC-ADR-02-04 | A1. No version of the carrier is effective at the instant. | NOT_MAPPED, NO_EFFECTIVE_VERSION, no version metadata and no identifiers. | unit |
| AC-ADR-02-05 | A1. A carrier has two consecutive versions and a shop user resolves instants inside each, at the boundary, before and after them, and for another carrier. | Each instant uses its own version, the boundary uses the later one, a code dropped later is NOT_MAPPED, and the rest give NO_EFFECTIVE_VERSION. | integration, HTTP + PostgreSQL |
| AC-ADR-02-06 | A1. Two shops resolve the same codes; a request has no session or a role without order:view_create. | Both shops get identical data with no shop data; 401 and 403 use the canonical envelope with meta.correlation_id. | integration, HTTP + PostgreSQL |
| AC-ADR-02-07 | A1. The query is invalid, or an unexpected failure occurs. | 400 VALIDATION_ERROR with field reasons and a corrected request succeeds; an unexpected failure is 500 INTERNAL_ERROR with no detail. Both are private no-store with meta.correlation_id. | unit + integration, HTTP |
| AC-ADR-02-08 | A2. A pinned carrier master-data snapshot is imported, including one with a malformed row, a duplicate code, an overlapping range or a checksum mismatch. | A valid snapshot becomes a new version with source and evidence; an invalid one is rejected whole and resolution is unchanged. | integration, import + PostgreSQL |
| AC-ADR-02-09 | A3. A quote or shipment for a carrier resolves the confirmed address and gets NOT_MAPPED. | The carrier option is unavailable with the unmapped level as reason and no carrier request is sent. | integration, adapter + PostgreSQL |
| AC-ADR-02-10 | B. A shop operator checks canonical GSO codes (including two-tier province+ward without district) on `/settings/address-mappings`; forbidden and unauthenticated calls are handled safely. | Renders `MAPPED` per-level carrier identifiers with version provenance, `NOT_MAPPED` with exact `reason` and `unmapped_level` without guessing, passes AxeBuilder; 403/401 never echo raw server text. | unit + Chromium interaction + AxeBuilder |

## WHERE (key files)

- `apps/api/src/carrier-address-mapping/resolve-query.ts:54` — query validation (D5).
- `apps/api/src/carrier-address-mapping/resolution.ts:22` — result, NOT_MAPPED rules (D6).
- `apps/api/src/carrier-address-mapping/carrier-address-mapping.service.ts:26` — effective version selection (D4); `read-actor.ts` — non-locking in-snapshot authorization (D6).
- `apps/api/src/carrier-address-mapping/carrier-address-mapping.controller.ts:22` — route, guards, no-ETag response.
- `apps/api/src/carrier-address-mapping/carrier-address-mapping.filter.ts:26` — canonical envelope (D7).
- `apps/api/src/carrier-address-mapping/mapping-snapshot.ts` — snapshot validation and provenance (D9); `mapping-import.ts` — locked, all-or-nothing write and overlap rule; `mapping-import-cli.ts` — operator CLI.
- `apps/api/src/carrier-address-mapping/carrier-address-gate.ts` — shared gate (D10); `apps/api/src/quotes/live-quotes.service.ts` and `quote-fanout.ts` — quotes skip refused accounts; `apps/api/src/shipment-create/shipment-create-address.ts` — create claim refusal and request identifiers.
- `prisma/migrations/20261202150000_feat_adr_02_carrier_address_mappings/migration.sql` — tables, keys, range, millisecond-precision and non-blank identifier CHECKs (D3, D4).

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — Versioned store and resolution read (this PR) | Two additive tables, one guarded read-only endpoint, OpenAPI and generated types. About 280 hand-written TypeScript lines, 85 schema and SQL lines and 80 OpenAPI lines. AC-01 to AC-07. |
| A2 — Carrier snapshot import (this branch) | Provenance-checked, all-or-nothing import of a pinned snapshot as a new version, rejecting overlaps (D9). Operator CLI, no route. About 425 hand-written production lines. AC-08. |
| A3 — Adapter consumption (merged) | Quote and create paths resolve the confirmed address before any carrier call and stop on NOT_MAPPED with the level as reason (D10). About 250 hand-written production lines. AC-09. |
| B — Carrier address mapping resolver UI (this branch) | `/settings/address-mappings` point-in-time GSO-to-carrier identifier lookup, strict closed-schema decoder, unit + Chromium/AxeBuilder specs (AC-ADR-02-10). |

- [x] T01 — Record decisions D1–D8 and the slice plan.
- [x] T02 — Write the A1 unit tests and observe RED.
- [x] T03 — Implement A1, migration and contract; unit tests GREEN; write the HTTP spec.
- [ ] T04 — Isolated gate runs the HTTP spec and `pnpm ai:check`; cross-family review of the exact head.
- [x] T05 — A2: record D9, write the snapshot unit spec (RED observed) and the PostgreSQL import spec, implement the parser, import and CLI.
- [ ] T06 — A2: run the import spec against PostgreSQL in CI; cross-family review of the exact head.
- [ ] T07 — A3: record D10, write the gate, quote and create unit specs and the create HTTP + PostgreSQL spec, implement the gate and wire quotes and create; independent review of the exact head.

## Verify & RED

From the repository root: `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-address-mapping/carrier-address-mapping.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-ADR-02-01–04, 07 | `apps/api/src/carrier-address-mapping/carrier-address-mapping.unit.spec.ts` | RED (2026-12-02, Claude): with the entry lookup loosened to "same code or same level" (a guessing lookup), AC-ADR-02-03 failed, 4 passed 1 failed. GREEN: 5 passed, 0 failed. |
| AC-ADR-02-08 | `apps/api/src/carrier-address-mapping/mapping-snapshot.unit.spec.ts` | RED (2026-12-02, Claude): with the alias lookup unguarded (no own-key check, no membership check), the duplicate check and the control-character check removed, the rows test failed (`__proto__` accepted as a carrier): 3 passed, 1 failed. GREEN: 4 passed, 0 failed. Review round 1 (2026-12-02, Claude): two tests added and run against head `eefa7f93` first, RED 4 passed, 2 failed (a repeated `carrier_identifier` with a numeric first value accepted; an uppercase checksum `INVALID_PROVENANCE`). GREEN: 6 passed, 0 failed. |
| AC-ADR-02-08 | `apps/api/src/carrier-address-mapping/mapping-import.unit.spec.ts` (in-memory transaction client, no database) | Review round 1 (2026-12-02, Claude): RED against head `eefa7f93` (CLI only refactored into `runCli`), 0 passed, 4 failed: the same file with another `--source` was `VERSION_EXISTS`; a start 1 ms ahead was `IMPORTED`; no isolation level was set; the CLI printed the label `OPERATOR-PRIVATE-42`. GREEN: 4 passed, 0 failed. Review round 2 (2026-12-03, Claude): the CLI printed a second `DISCONNECT_FAILED` line after the import record. The test was changed first (committed import and rejected import, each with a rejecting `$disconnect`, must print exactly one line without the driver message) and run against head `3327bb69`: RED 3 passed, 1 failed (2 lines, expected 1). GREEN: 4 passed, 0 failed. |
| AC-ADR-02-08 | `apps/api/src/carrier-address-mapping/mapping-import.integration.spec.ts` (own schema per run, built from the A1 migration) | Written and type-checked, not run locally (needs an injected PostgreSQL). Covers import with provenance, `UNCHANGED` (also with another source), `VERSION_EXISTS`, checksum, malformed row, duplicate, `NOT_FUTURE` (past, and inside the lead time on the injected instant and on the database clock), overlaps, rollback after an injected write failure, ending the open version and the boundary. Run by CI from `apps/api/test-manifest/670-carrier-address-mapping-import.txt`. |
| AC-ADR-02-09 | `apps/api/src/carrier-address-mapping/carrier-address-gate.unit.spec.ts`, `apps/api/src/quotes/quote-address.unit.spec.ts`, `apps/api/src/shipment-create/shipment-create-address.unit.spec.ts`, `apps/api/src/shipment-create/shipment-create-address.supertest.spec.ts` | RED (2026-12-04, Claude): the first gate run reported `NO_EFFECTIVE_VERSION` with level `PROVINCE` (A1's resolution names the province when nothing is effective), 0 passed 1 failed, fixed so only `CODE_NOT_MAPPED` names a level; with the fan-out asking refused accounts anyway the quote spec failed 0/1; with the create refusal naming `recipient_address` instead of the level the create spec failed 0/1. GREEN: 3 passed, 0 failed; the existing quote, routing, comparison, create, bulk-create and A1 unit specs still pass (45/45 across 10 files). The HTTP + PostgreSQL create spec (unmapped ward, unconfirmed order, identifiers sent once mapped) is written, not run locally, and runs in CI from `apps/api/test-manifest/1720-carrier-address-gate.txt`. |
| AC-ADR-02-05–07 | `apps/api/src/carrier-address-mapping/carrier-address-mapping.supertest.spec.ts` (AC-07 includes an unexpected failure through the controller) | Written, not run locally (needs an injected PostgreSQL). Run by the isolated gate. |

## Verification

```sh
python docs/product-spec/scripts/validate_docs.py
BASE_SHA=$(git merge-base HEAD origin/main) pnpm test:specs
pnpm format:check
pnpm lint
pnpm typecheck
pnpm contract:generate
pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-address-mapping/carrier-address-mapping.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-address-mapping/mapping-snapshot.unit.spec.ts src/carrier-address-mapping/mapping-import.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-address-mapping/carrier-address-mapping.supertest.spec.ts
pnpm ai:check
git diff --check origin/main...HEAD
```

## Residual limitations

No carrier data ships in A1 (D1) or A2, so the endpoint answers NO_EFFECTIVE_VERSION until an operator imports a reviewed snapshot with the D9 CLI. From A3 that also means every live quote account is `UNKNOWN_ERROR` `ADDRESS_MAPPING_UNAVAILABLE` and every create is refused with `CARRIER_ADDRESS_NOT_MAPPED` until a snapshot is imported (today no adapter is wired either, so no working path is lost). The warehouse pickup address is not resolved (D10). Converting a GHN master-data export was not built in A1–A3; see the offline crosswalk note below. The import writes no audit row; the version's `source` and checksum are its provenance. Version overlap is prevented by the A2 import, not by a database constraint (D4). The migration and HTTP spec have not run outside the isolated gate.

## Address mapping links by role (2026-12-09)

Event-audit slice line, allowed path: `apps/web/e2e/cod-ledger-harness.ts` (one optional `permissions` list for the stubbed role, default unchanged).

The address mappings screen linked every role to carrier accounts, carrier capabilities and order creation, so a role without access landed on a forbidden screen. Each link now shows only when the session holds the permission its target needs (`iam:connect_observe_token` for the two carrier screens, `order:view_create` for order creation); without a shell permission list all links stay. `apps/web/e2e/carrier-address-mappings.interactions.spec.ts` checks that a role with only `order:view_create` sees the order link and neither carrier link, and that a role with carrier access sees both carrier links. The lookup itself is unchanged.

## GHN offline crosswalk preparation (2026-12-11)

For the D11 two-tier reference, use GHN v3 province/ward IDs. A legacy `WardCode` read
under a district is not a v3 ward ID, even if both are digit strings. The legacy dump is
review evidence only. No new DISTRICT mapping or compound identifier is emitted.
The existing import, resolution and carrier execution paths are unchanged.

From the repository root after building workspace dependencies, set `GHN_TOKEN` and
`GHN_SHOP_ID` in the environment; set `GHN_API_BASE_URL` to the matching official gateway
origin (defaults to staging). Use a new directory for each run.

```sh
bun apps/api/src/carrier-address-mapping/ghn-master-data-dump.ts ghn-dump
bun apps/api/src/carrier-address-mapping/ghn-mapping-build.ts ghn-dump vn-units-v2.1.0.json "$REFERENCE_SHA256" ghn-review "$VERSION" "$EFFECTIVE_FROM"
```

The dump script reads only master data. The offline builder checks the pinned reference
checksum, emits only unique active v3 matches within the matched province, and writes
`report.json` plus a candidate `snapshot.json` if at least one ward matched. Exit 2 means
the report has gaps or there is no usable snapshot. A dump made with `--legacy-only` is
report-only. Review names, ambiguous or unmatched units, and environment provenance
before scheduling an import. This is not a replacement for a legacy crosswalk: the
importer activates one GHN version at a time, and older saved three-tier addresses
may stop resolving after a cutover. The create adapter still passes recipient
ward/province text; verify names and shop eligibility in staging before import.
The snapshot checksum in the report is for the exact
generated bytes; a later manual edit needs a new checksum. Run the focused
`ghn-mapping-build.unit.spec.ts` with Bun; no database or carrier credentials are needed.

Run 2026-12-11 against the GHN staging gateway (shop 246285) and the reference export `vn-units-v5.2.0.json` (SHA-256 `457600513a5201c595043cfad16f8e4bdbd6f4824b7ba7153c38a4d2b2b5f7c8`): the dumper must read `data: null` as an empty list (GHN answers that for a test province with no districts), and a folded-name tie in v3 is broken by exact diacritics only (21 wards such as `Văn Lang`/`Văn Lăng` were otherwise ambiguous). Result: 3,350 entries matched, 5 wards unmatched because GHN v3 has no ward of that name (`Sáng Nhè`, `Tà Xi Láng`, `Kỳ Lừa`, `Ia Dreh`, `Lục Sĩ Thành`). The builder still exits 2 on any unresolved unit; the operator imports only after those five are resolved with GHN or accepted as unsupported destinations.
