# FEAT-ADR-01 — Normalize Vietnamese administrative addresses to canonical units

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-ADR-01` |
| Feature ID | `FEAT-ADR-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 42, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). A1 uses merged `FEAT-AUTH-06` sessions and `FEAT-RBAC-01` capabilities. `FEAT-ADR-02` (carrier mapping) consumes the canonical codes later. |
| Assigned author | `CLAUDE` |
| Difficulty | `L3` |
| Reuse Decision | IN_REPO — SessionGuard, RbacSeedGuard, RbacService, CanonicalApiException, CorrelationMiddleware and the support filter pattern. No new dependency. |
| Risk | MEDIUM. A wrong match routes and prices a parcel to the wrong place; address text is restricted PII. |
| Allowed paths | `apps/api/src/addresses/**`, `apps/api/src/app.module.ts`, `apps/api/src/main.ts` and `apps/api/src/body-parsers.ts` (D7.2 parser order), `apps/api/package.json`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, `prisma/schema.prisma` and `prisma/migrations/20261202180000_feat_adr_01_reference_versions/**` (A3), this Work Item, its register row and `docs/product-spec/docs/00-control/TRACEABILITY.md`. Slice B (merged #728): `apps/web/src/features/addresses/**`, `apps/web/src/tests/address-normalize.test.tsx`, `apps/web/e2e/address-confirmation.interactions.spec.ts`, `apps/web/playwright.interactions.config.ts` (test match only), `apps/web/package.json` (test script). Slice A2: `apps/api/src/addresses/canonical-address*.ts`, `apps/api/src/orders/**`, `apps/api/src/warehouses/**`, `apps/api/src/onboarding/onboarding.service.ts` and its unit spec (warehouse proxy), `apps/api/test-manifest/1610-canonical-address.txt`, `prisma/schema.prisma` and `prisma/migrations/20261205090000_feat_adr_01_canonical_address_codes/**`. |
| Reviewer | Codex, independent cross-family review of the exact head |
| Branch | `feat/feat-adr-01-a2` |
| Pull Request | A1 merged as #713 from `feat/feat-adr-01-a1`. Slice B merged as #728 from `feat/feat-adr-01-b`. A3 merged as #744 from `feat/feat-adr-01-a3`. A2 pending, proposed title `[FEAT-ADR-01] Slice A2: orders and warehouses save the confirmed canonical address and refuse an unconfirmed ambiguous one`. |

## Business outcome

A shop user entering a recipient or warehouse address gets the official province, district and ward it refers to, whatever the spelling: with or without diacritics, abbreviated ("Tp HCM", "Q.1", "P. Bến Nghé") or padded ("Phường 05"). When the text fits more than one unit, the user must choose; Ship Dễ never guesses. Later quotes, carrier mappings and labels then work from stable canonical codes instead of free text. [Catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md#4-orders-addresses-and-quotes)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-ADR-01: canonical administrative codes with user confirmation. FEAT-ADR-02 owns carrier identifiers. |
| [BR-ADR-01](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | The canonical address must be confirmed when normalization has multiple candidates. |
| [UC-SHIP-01](../docs/02-business/USE-CASES.md) and [E2E flow](../docs/02-business/END-TO-END-PROCESSES.md) | Normalize address → serviceability → quote. |
| [SCR-ORD-02](../docs/03-ux/SCREEN-SPECIFICATIONS.md) | Source order form includes recipient/address normalization. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) and [lifecycle](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md) | `Address.canonical_province/district/ward`, user-confirmed if ambiguous. Recipient address is restricted data. Carrier IDs are adapter mappings. |
| [AI-TOOL-09](../docs/10-ai-collaboration/AI-TOOLCHAIN-DECISIONS.md) and [manifest](../docs/10-ai-collaboration/REPOSITORY-CLI-MANIFEST.md) | Community data (`thanglequoc/vietnamese-provinces-database`) is a versioned input that requires provenance and validation before import. |
| [Test data](../docs/08-testing/TEST-DATA-MOCKS.md) and [risks](../docs/09-delivery/RISKS-OPEN-ISSUES.md) | Exact, ambiguous and unsupported addresses. Wrong mapping is mitigated by versioning and user confirmation. |

## Decisions

Recorded by the author (Claude) on 2026-12-02 under the Operator's standing authorization. The Operator may override; each choice is local to the slices named.

1. **D1 — Hierarchy.** Model three levels with an optional district: a ward's parent is a district or, after the 2025 reorganization that removed districts, the province itself. Rationale: the data dictionary names three levels, carriers still accept districts, and the two-tier dataset then fits without changing the contract. The A1 seed uses three-tier units so district matching is exercised.
2. **D2 — Reference data in A1.** A 17-unit in-code seed (`reference_version` `A1-SEED-1`) covering Hà Nội, Đà Nẵng and Hồ Chí Minh City, with no table or migration. Province codes follow GSO numbering; district and ward codes are seed values replaced by the A3 import. Rationale: A1 persists nothing, so the seed cannot leak into stored data, and a dataset import is a separable, reviewable change.
3. **D3 — Input shape.** Structured `province` (required), `district` and `ward` (optional) text. Single-line address parsing is deferred. Rationale: existing warehouse and order columns are already structured.
4. **D4 — Matching.** Exact equality on folded keys only (diacritics, đ, case, punctuation, whitespace, zero padding, unit prefixes and their abbreviations, compact spelling, aliases such as "HCM", "Sài Gòn"). No fuzzy or edit-distance matching in A1. Rationale: a false positive is worse than an explicit miss for routing; typo tolerance needs ranking and review in its own slice.
5. **D5 — Outcome.** `MATCHED` (one candidate), `AMBIGUOUS` (several, `requires_confirmation: true`, at most 10 in code order) or `NOT_FOUND` with the first `unmatched_level`. A valid request that finds nothing is 200, not 404, because the screen needs the level to fix.
6. **D6 — API and access.** `POST /api/v1/addresses/normalize/preview`, shop session required, capability `order:view_create` (address entry is part of order creation, so no new permission or seed change), platform admins denied. POST keeps address text out of URLs and access logs; responses are `private, no-store`. Errors use the canonical envelope with `meta.correlation_id`. No external service is called.

7. **D7 — Review round 1 (Codex FAIL on #713). DECIDED 2026-12-02 by the controller under the Operator's standing authorization.**
   1. *Explicit unit type.* A type word or abbreviation (Thành phố/TP, Tỉnh, Quận/Q, Huyện/H, Thị xã/TX, Thị trấn/TT, Phường/P, Xã/X) limits matching to units of that official type; an incompatible type is NOT_FOUND at that level. Text without a type may still match several types (AMBIGUOUS). The whole text also stays an untyped reading, so a name that begins like a prefix ("Xa La") still matches.
   2. *Body-parser errors.* A route-scoped JSON reader for the preview, registered before the global parser (`applyBodyParsers`, shared by `main.ts` and the HTTP spec). Malformed or non-JSON bodies give the canonical 400 `VALIDATION_ERROR` (`body`/`INVALID_JSON`), over 16 KiB gives 413; both carry `meta.correlation_id`, `private, no-store` and no submitted text. JSON `null` or a non-object reaches validation and gives `body`/`INVALID_TYPE`. Other routes keep the global parser.
   3. *Folding.* NFKC first (full-width to ASCII); after diacritic folding only punctuation and whitespace are separators, every other character is kept and cannot match ("Đà Nẵng２" is NOT_FOUND).
   4. *Compact names.* Full type words glued to a number ("Quận1", "Phường12") read like "Quận 1".
   5. *Nulls.* A supplied `null` district or ward is a field-level 400 `INVALID_TYPE`; OpenAPI declares both as optional strings, not nullable.
   6. *Unknown fields.* Reported as one `{field: "body", code: "UNKNOWN_FIELD"}` entry, never with a client-supplied name or value.
   7. *OpenAPI.* The operation declares the retryable 503 `SERVICE_UNAVAILABLE` (permission catalog initializing) and 413.

8. **D8 — Slice B address picker. Recorded by the author (Claude) on 2026-12-02 under the Operator's standing authorization.**
   1. *Reusable field, no host edit.* `AddressNormalizeField` (`apps/web/src/features/addresses`) renders a `fieldset`, never a `form`, so SCR-ORD-02 (owned by FEAT-SRC-01 Slice B on its own branch) and the warehouse form can embed it. Enter in a field runs the check. Wiring into those screens belongs to their slices; this slice edits no order or warehouse file.
   2. *Host contract.* `onResolutionChange(resolution, draft)` reports `UNCHECKED`, `NEEDS_CHOICE`, `NOT_FOUND` with the level, or `CONFIRMED` with the candidate and `reference_version`. Only `CONFIRMED` carries codes; a host saves nothing else (prepares A2, AC-09).
   3. *Confirmation.* MATCHED (one candidate) counts as confirmed without a click, because BR-ADR-01 asks for confirmation only when there are several. AMBIGUOUS lists every candidate as an unselected radio; "Xác nhận địa chỉ" without a choice shows an inline alert; "Chọn lại" reopens the list.
   4. *Misses and edits.* NOT_FOUND marks and focuses the unmatched field with a message naming the level. Any edit clears the outcome (back to `UNCHECKED`) and keeps every typed value; a response for older text is discarded by a request sequence, not an abort, so no request is cancelled mid-flight.
   5. *Errors.* Client checks mirror the API (province required, 128 code points). A 400 maps field codes onto the inputs; 401 asks to log in again; 403 is a dedicated forbidden state naming `order:view_create` without retry; other failures show the correlation ID and "Thử lại". Server messages are never shown, and blank optional levels are omitted from the body (the API rejects empty strings).
   6. *Browser evidence.* The existing stubbed interaction harness (esbuild bundle of the real component, `page.route` transport, fail on console/page errors, foreign or failed requests and undeclared HTTP errors) gains `address-confirmation.interactions.spec.ts`; the config test match lists it next to the carrier suite. A live-API journey runs once a host screen embeds the field.

9. **D9 — Slice B review round 1 (Codex FAIL, 4 findings). Recorded by the author (Claude) on 2026-12-02 under the Operator's standing authorization.**
   1. *Ward misses.* A district or ward miss asks the user to correct that level's spelling; it never suggests clearing it "to see choices", because with the ward cleared the API matches only down to the district (AC-03) and lists no wards. A ward stays optional (D3, AC-03), so a district-level MATCHED is still CONFIRMED, but the confirmation says which levels are missing ("chưa có phường/xã") and the host sees `ward: null`. A host that needs a ward checks it before saving (A2).
   2. *Forbidden.* After a 403 the check button is disabled and Enter does nothing, also after edits: the permission belongs to the user, not to the text. The forbidden notice stays until the picker is remounted (for example after the user logs in again).
   3. *Ids.* Element ids come from React `useId`, so two pickers in one form never share ids; `idPrefix` only names test ids.
   4. *Lengths.* The body is trimmed and blank optional levels are omitted; the 128-code-point check runs on that body, so whitespace alone never blocks a check.

10. **D10 — Slice B review round 2 (Codex FAIL, 3 findings). Recorded by the author (Claude) on 2026-12-02 under the Operator's standing authorization.**
    1. *Late 403.* A 403 locks checking even when it answers a request for text that has since changed; it also discards any newer pending preview. Other late outcomes are still discarded (D8.4).
    2. *Pending check.* While a preview is pending, Enter does nothing, like the disabled button, so the unchanged draft is never posted twice.
    3. *Choice instruction.* The candidate list names the picker's own legend ("Chọn đúng địa chỉ kho."), never a fixed recipient wording.

11. **D11 — Slice A3 reference versions. DECIDED 2026-12-02 by the author (Claude) under the Operator's standing authorization.**
    1. *Storage.* Two global (not tenant-owned) tables. `address_reference_versions` holds the provenance: source, dataset version, SHA-256, row counts per level, `imported_at`, `imported_by`, `activated_at` and status `ACTIVE`/`INACTIVE`. `address_reference_units` holds code, level, official type, name, parent code and aliases per version. CHECKs use explicit lists (levels, the nine official types, statuses), codes are 2–5 digits, no empty text, a parent exists in the same version, and a partial unique index allows one `ACTIVE` row. Versions are immutable; only the status changes.
    2. *Input.* A local JSON file `{provinces: [{code, name, full_name}], wards: [{code, name, full_name, province_code}]}` with the dataset's own column names; extra columns are ignored. The official type is `full_name` minus `name` and must be Thành phố or Tỉnh for a province and Phường, Xã, Đặc khu or Thị trấn for a ward. Province codes have 2 digits, ward codes 5, codes are unique across levels and every ward's province is in the same file. Only known columns are validated, so a province row's own `province_code` (often `null`) is ignored. Caps: 32 MiB and 20,000 units; the CLI checks the file size before reading and never reads more than the cap plus one byte.
    3. *Pin.* The operator passes the SHA-256 of the exact file that was reviewed. A different hash is `CHECKSUM_MISMATCH` before parsing, with no fallback to another file or version (AI-TOOL-11). The hash is not hard-coded because no release file was downloaded in this slice; the operator records it here before loading.
    4. *Idempotency.* The SHA-256 is unique. The same file again reports `UNCHANGED` with the existing version and does not change which version is active; a concurrent import of the same file reports the winner.
    5. *Atomicity.* The whole file is validated before any write; the version, its units and the activation are one transaction. Any failure leaves the previous active version in place.
    6. *Activation.* A successful import activates the new version. `activate --label` returns to an earlier version (rollback). Activations serialize on a transaction advisory lock, and the partial index keeps at most one active version.
    7. *Matcher.* The preview reads the active version, cached per immutable version id (one indexed lookup per request), and returns its label (dataset version, `+`, first 12 hex characters of the SHA-256) as `reference_version`. Before any import it uses the A1 seed (`A1-SEED-1`), so fresh environments and the A1 HTTP spec keep working; A2 must refuse to store codes from `A1-SEED-1`. If the reference data cannot be read the preview returns the declared retryable 503 `SERVICE_UNAVAILABLE`. The preview contract is unchanged.
    8. *Aliases.* The seed's informal province spellings (HCM, Sài Gòn, HN and others) carry over to an imported province only when its code and folded name still agree.
    9. *Two tiers.* A release without districts stores none, and a supplied district is `NOT_FOUND` at `DISTRICT` rather than ignored (D4). Hiding the district field for a two-tier version belongs to Slice B.
    10. *Operator step.* Loading the real release is not part of this PR. With `DATABASE_URL` set to the target database, from the repository root: obtain `thanglequoc/vietnamese-provinces-database` `v2.1.0` at a reviewed commit, export its `provinces` and `wards` tables to the JSON layout in D11.2 as `vn-units-v2.1.0.json`, compute `SHA=$(sha256sum vn-units-v2.1.0.json | cut -d' ' -f1)`, record the commit and `SHA` in this Work Item, then run `pnpm --filter @shipde/api run address-reference import --file "$PWD/vn-units-v2.1.0.json" --sha256 "$SHA" --source thanglequoc/vietnamese-provinces-database@v2.1.0 --dataset-version v2.1.0 --importer operator`. It prints one JSON line (`IMPORTED` or `UNCHANGED` with the label) and exits 1 with a reason code on rejection. Rollback: `pnpm --filter @shipde/api run address-reference activate --label LABEL`.
    11. *Unit-type words.* The matcher knows a leading type word for every official type the importer accepts, including `Đặc khu`, so "Đặc khu Côn Đảo" matches like "Côn Đảo".
    12. *Spec isolation.* The PostgreSQL import spec activates versions, so it creates its own schema per run from the A3 migration file and drops it afterwards. It never touches the shared tables: other importers keep their activation and previews never see the fixture. Chosen over restoring the previous version in teardown, which can undo a concurrent activation.

12. **D12 — Slice A2 canonical address on save. DECIDED 2026-12-03 by the author (Claude) under the Operator's standing authorization.**
    1. *Choice on the wire.* `POST /orders` takes `address.canonical` and `POST`/`PATCH /warehouses` take `canonical_address`: a closed object `{reference_version, province_code, district_code?, ward_code?}` (codes 2–5 digits), the candidate the picker reported as `CONFIRMED` (D8.2). Malformed choices are field errors that never echo the value; an unknown key is `UNKNOWN_FIELD`.
    2. *Server decides.* The save matches the typed text again against the active reference version and never trusts client codes. A choice must name that version (else `REFERENCE_CHANGED`, re-check in the picker) and be one of the candidates for the text (else `NOT_A_CANDIDATE`). Without a choice, one candidate is stored, several are refused with 400 `VALIDATION_ERROR` `CONFIRMATION_REQUIRED` (AC-09, BR-ADR-01), and no match stores the text only. Refusing a miss would block every address the 17-unit seed or a partial dataset lacks; codes then stay null and later consumers (FEAT-ADR-02) treat null as "not canonical". Errors are 400, already declared on all three operations, so the picker and SRC-03 validation reuse their field handling.
    3. *Storage.* Orders gain `recipient_address_reference` and `recipient_province/district/ward_code`, warehouses `address_reference` and `province/district/ward_code` (pickup address only; the return address is later work). CHECKs: the reference and the province code are both set or both null, lower levels need them, and codes match `^[0-9]{2,5}$`. The reference is the immutable version label (D11.4), so stored codes keep their meaning after another version is activated and are never rewritten by an activation (AC-10). No foreign key: versions are never deleted, and a key would force a Prisma relation on two hot tables for no runtime check A2 needs.
    4. *Seed and two tiers.* Codes from the in-code seed `A1-SEED-1` are never stored (D11.7); the ambiguity rule still applies. With a release that has no districts (D11.9), the order's required district text is kept but not matched, so province and ward decide.
    5. *Ingestion.* OMS rows (`/orders/ingestions`) have nobody who confirmed a candidate: they store text only, and a row that carries `address.canonical` is rejected on that row. Parsed inputs carry `canonical` only when sent, so request and payload hashes of earlier bodies are unchanged.
    6. *Validation.* `POST /orders/validate` runs the same check after authorization and reports `CONFIRMATION_REQUIRED`, `NOT_A_CANDIDATE` or `REFERENCE_CHANGED` as blocking issues, so a validated order is not refused for its address on create.
    7. *Warehouse updates.* An update matches again only when a choice is sent or the city, district or ward text really changes (trimmed), so saving other fields never asks to confirm again; a change rewrites all four columns, so old codes never outlive their text. Onboarding's warehouse step goes through the same service and its proxy now passes the reference tables.
    8. *Order of checks.* Orders resolve inside the create transaction after permission, scope and origin checks; warehouses after the tenant lookup and scope check. If the reference data cannot be read the save returns the retryable 503 `SERVICE_UNAVAILABLE` (declared on the warehouse operations by this slice).

13. **D13 — Slice A2 review round 1 (Codex FAIL, 3 P1 findings, CHANGES_REQUIRED). Recorded by the author (Claude) on 2026-12-03 under the Operator's standing authorization.**
    1. *Warehouse update race.* `PATCH /warehouses/{id}` resolved the choice against the row read before its write transaction, so a concurrent ward change could leave codes for another address. The update transaction now locks the row (`SELECT … FOR UPDATE`, READ COMMITTED, so the locking read sees the latest committed text), reads its city, district and ward again and resolves the codes from that text inside the same transaction; `address_json` takes the same text. A choice that no longer fits the current text is refused with `NOT_A_CANDIDATE`. Chosen over a conditional update with 409: the client gets the same answer a fresh request would, and no new status is declared. Warehouse create reads the reference before its transaction opens, so it is unaffected.
    2. *One-connection pool.* Order create and validate held their repeatable-read transaction while the reference store queried through the root client; with `connection_limit=1` the lookup waited for the connection its own transaction held. `AddressReferenceStore.active(db)` and `activeReference(store, db)` now take the caller's transaction client and both order paths pass it, so the version and its units are read in the same snapshot. Audit of other callers: the preview endpoint and warehouse create/update (outside a transaction or now on the update transaction) and onboarding (its warehouse service proxies the onboarding transaction's own tables) never query the root client inside an open transaction.
    3. *OMS contract.* `OrderIngestionRowInput.order` now references a new `IngestedOrderInput` schema, the `SourceOrderInput` fields without `address.canonical`; generated contracts regenerated. The row parser checks the raw row before parsing: an `address` that carries the `canonical` key at all, even as `null`, is rejected on that row as `UNKNOWN_FIELD` (D12.5).
14. **D14 — Slice A2 review round 2 (Codex FAIL, 1 P1 finding, CHANGES_REQUIRED). Recorded by the author (Claude) on 2026-12-03 under the Operator's standing authorization.**
    1. *Default-flag deadlock.* The D13.1 row lock made `PATCH /warehouses/{id}` with `is_default: true` lock the target before clearing the old default, while `POST /warehouses/{id}/default` cleared the old default first and then locked the target, so two concurrent requests could wait on each other and PostgreSQL aborted one. Every warehouse write transaction now takes one per-merchant transaction-scoped advisory lock first (`pg_advisory_xact_lock(hashtextextended('warehouse-default:' || merchant, 0))`, `lockMerchantWarehouses` in `warehouse-canonical.ts`), then the target row (`lockPickup`, D13.1 re-read kept), then clears the other defaults, then updates the target. Chosen over locking all merchant rows `ORDER BY id`: a create has no row to lock yet, and one lock key covers create, update, set-default and deactivate the same way. Prisma's default READ COMMITTED gives each statement after the wait a fresh snapshot, so the count, the current default and the pickup text include what the previous holder committed.
    2. *Audit of other write paths.* Create (count, clear old default, insert) and deactivate now take the same merchant lock first; set-default and deactivate also lock the target row and answer the canonical 404 when it disappeared after the pre-check. Onboarding writes warehouses only through `WarehousesService` inside its own transaction, so it inherits the same order after its onboarding-state lock (no direct warehouse path takes that lock, so no cycle). No other module writes `warehouses`.
15. **D15 — Slice A2 review round 3 (Codex FAIL, 1 P1 finding, CHANGES_REQUIRED). Recorded by the author (Claude) on 2026-12-03 under the Operator's standing authorization.**
    1. *Reference read before the lock.* Warehouse create resolved the canonical choice before its transaction took the merchant lock, so a create that resolved against V1, waited behind another warehouse write and resumed after V2 was activated stored the V1 codes instead of answering `REFERENCE_CHANGED` (D12.2). Every path that stores or reports canonical codes now reads the active version on its own transaction after all its other locks: warehouse create (merchant lock), warehouse PATCH (merchant lock, row lock), onboarding (its warehouse service runs on the onboarding transaction after the onboarding-state lock, then the merchant lock), order create and order validate (actor lock and origin checks). `activeReference(store, tx)` and `warehouseCodesOnCreate/OnUpdate` now require the transaction client, so no caller can read the reference outside the write.
    2. *Activation while the write is open.* Reading after the locks still leaves the time between the read and the commit. `activeReference` first takes `SELECT id FROM address_reference_versions WHERE status = 'ACTIVE' FOR SHARE` (`holdActiveReference`). Activation updates that row's status, so it waits until every holding write has committed; a write that starts after an activation sees the new version (READ COMMITTED warehouse paths: the next statement sees what committed during the wait). On the REPEATABLE READ order paths an activation committed after the snapshot makes the locking read fail with 40001; `activeReference` now passes serialization and deadlock errors through instead of turning them into 503, and `inScopeSnapshot` retries on a fresh snapshot, which then answers `REFERENCE_CHANGED`. Chosen over a shared advisory lock on the activation key: under REPEATABLE READ waiting for an advisory lock does not refresh the snapshot, while the row lock both blocks and detects. With no active version (seed) nothing is locked; seed codes are never stored (D11.7), so a concurrent first activation can only leave text-only rows. Activation takes no warehouse or order lock, so no cycle.

## Out of scope

Persisting addresses before Slice A2, warehouse return-address codes, carrier identifiers (FEAT-ADR-02), serviceability, the full dataset, free-text parsing and typo tolerance. Slice B ships the picker but does not wire it into SCR-ORD-02 or the warehouse form (D8.1). Each has a later slice below or another feature.

## Business rules and edge cases

- Never auto-select among several candidates (BR-ADR-01). The same input and dataset give the same candidates in the same order.
- A district from another province, or a ward from another district, does not match; the response names the first unmatched level.
- A name that begins like a prefix ("Xa La") keeps both the prefixed and stripped key, so prefix removal cannot hide a real name.
- Blank, non-string, unknown or over-128-character fields are rejected before matching. The input text is never logged or echoed in errors.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-ADR-01-01 | A1. Names differ only in diacritics, Unicode or full-width form, case, punctuation, whitespace or zero padding, or carry an extra character such as a digit. | Equivalent forms fold to the same key and resolve to the same unit. An extra character is kept, so that text does not match. | unit |
| AC-ADR-01-02 | A1. Units are written with abbreviations ("TP.", "Tp HCM", "TPHCM", "Q.1", "Q1", "P.", "H.", "TT."), glued type words ("Quận1", "Phường02") or aliases. | Each resolves to the same codes as the full official name. A name that starts like a prefix keeps its own reading. | unit |
| AC-ADR-01-03 | A1. A complete input fits exactly one unit chain, or only province or province and district are given. | MATCHED with one candidate carrying official names and codes at the levels given, no confirmation flag, identical on repeat. | unit |
| AC-ADR-01-04 | A1. A ward without a district fits wards in two districts, or a vague input fits more than ten units. | AMBIGUOUS with requires_confirmation true, candidates in code order capped at ten, none selected. | unit |
| AC-ADR-01-05 | A1. The province is unknown, a district or ward belongs to another parent, or an explicit unit type differs from the named unit's type. | NOT_FOUND with no candidates and the first unmatched level. | unit |
| AC-ADR-01-06 | A1. A shop user holding order:view_create posts an abbreviated address and an ambiguous one. | 200 with the expected MATCHED and AMBIGUOUS results, meta.correlation_id equal to the header, private no-store caching and no rows written. | integration, HTTP + PostgreSQL |
| AC-ADR-01-07 | A1. The request has no session, or the user's role lacks order:view_create. | 401 or 403 FORBIDDEN_PERMISSION_REQUIRED in the canonical envelope with meta.correlation_id and no address data. | integration, HTTP + PostgreSQL |
| AC-ADR-01-08 | A1. The body is malformed JSON, not JSON, null or not an object, misses or blanks province, has unknown fields, a null or non-string, or over 128 characters. | 400 VALIDATION_ERROR with field reasons, meta.correlation_id and private no-store caching, never echoing submitted names or values. A corrected request succeeds. | unit + integration, HTTP |
| AC-ADR-01-09 | A2. An order recipient or warehouse address is saved after an AMBIGUOUS preview without a user choice. | The save is refused until one candidate is confirmed. | integration, HTTP + PostgreSQL |
| AC-ADR-01-10 | A2. A confirmed address is saved, then the reference dataset version changes. | Stored canonical codes and their reference version stay as confirmed. Free text is kept alongside. | integration, HTTP + PostgreSQL |
| AC-ADR-01-11 | A3. A dataset release is imported, including one with a malformed row, a duplicate code or a checksum mismatch. | A valid release becomes a new reference version with provenance. An invalid one is rejected whole and the active version is unchanged. | integration, import + PostgreSQL |
| AC-ADR-01-12 | B. A user types an address on the order form and gets several candidates. | The form lists the candidates accessibly, requires a choice and shows the unmatched level for a miss. | e2e, browser (stubbed transport in B; live API once a host screen embeds it) |

## WHERE (key files)

- `apps/api/src/addresses/canonical-address.ts` — choice parsing and the save rule (D12.1, D12.2, D12.4); `apps/api/src/warehouses/warehouse-canonical.ts` — warehouse create and update (D12.7).
- `apps/api/src/orders/orders.create.service.ts` (`insert`) and `orders.validate.service.ts` (`address`) — order save and validation (D12.6, D12.8); `prisma/migrations/20261205090000_feat_adr_01_canonical_address_codes/migration.sql` — columns and CHECKs (D12.3).
- `apps/api/src/addresses/reference-dataset.ts` — pin check, row validation and labels (D11.2, D11.3).
- `apps/api/src/addresses/reference-import.ts` — transactional import and activation (D11.4–D11.6).
- `apps/api/src/addresses/reference-cli.ts` — operator CLI (D11.10); `reference-store.ts` — active version for the preview (D11.7).
- `prisma/migrations/20261202180000_feat_adr_01_reference_versions/migration.sql` — tables, CHECKs and the single-active index (D11.1).

- `apps/api/src/addresses/address-text.ts:30` — folding; `:58` typed and untyped readings (D7.1, D7.4).
- `apps/api/src/addresses/normalize.ts:56` — hierarchical matching, ambiguity and ordering.
- `apps/api/src/addresses/reference-units.ts:32` — A1 seed (D2).
- `apps/api/src/addresses/address-input.ts:18` — body validation.
- `apps/api/src/addresses/address-body-parser.ts:37` — route-scoped JSON reader; `apps/api/src/body-parsers.ts:10` production order (D7.2).
- `apps/api/src/addresses/addresses.controller.ts:39` — route, session and capability check.
- `apps/api/src/addresses/address-exception.filter.ts:11` — canonical envelope with correlation.
- `docs/product-spec/contracts/openapi.yaml:2272` — operation; `:2856` schemas.
- `apps/web/src/features/addresses/AddressNormalizeField.tsx:41` — Slice B field, outcome, request sequence and forbidden lock (D8, D9.2, D9.3).
- `apps/web/src/features/addresses/address-state.ts:36` — trimmed body and its checks (D9.4); `:72` resolution rule (D8.2, D8.3); `AddressCandidateList.tsx:10` choice and confirm.

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — Normalization core and preview API (merged #713) | Pure folding and matching over the seed, one guarded read-only endpoint, OpenAPI and generated types. After review round 1, about 530 hand-written TypeScript lines plus about 90 OpenAPI lines and about 100 generated; every file under 200. AC-01 to AC-08. |
| A2 — Confirmed canonical address on save (this PR) | Canonical code and reference-version columns for order recipient and warehouse pickup addresses; refuse an unconfirmed ambiguous address; order validation reports it. About 420 hand-written production lines plus a 36-line migration and about 60 OpenAPI lines; every new file under 200. AC-09, AC-10. |
| A3 — Reference dataset import (merged #744) | Versioned reference table, provenance-checked import of the pinned two-tier dataset (AI-TOOL-09), matcher reads the active version instead of the seed. About 465 hand-written TypeScript lines plus a 60-line migration and 38 schema lines; every file under 200. AC-11. |
| B — Address picker UI (merged #728) | Reusable picker over the preview with confirmation, miss, error and recovery states; host screens embed it in their own slices (D8). About 520 production lines, every file under 240. AC-12. |
| A4 — Optional | Single-line parsing and ranked typo tolerance, only after A3 data and a product decision. |

- [x] T01 — Record decisions D1–D6 and the slice plan.
- [x] T02 — Write the A1 unit tests and observe RED.
- [x] T03 — Implement A1 and the contract; unit tests GREEN; write the HTTP spec.
- [x] T04 — Cross-family review round 1 (Codex FAIL, 7 findings) addressed under D7.
- [x] T05 — Isolated gate runs the HTTP spec and `pnpm ai:check`; re-review of the exact head (merged as #713).
- [x] TB1 — Slice B: record D8, write the picker, unit and interaction tests; observe RED, then GREEN.
- [x] TB2 — Slice B review round 1 (Codex FAIL, 4 findings) addressed under D9.
- [x] TB3 — Slice B review round 2 (Codex FAIL, 3 findings) addressed under D10.
- [x] TB4 — Slice B: isolated `pnpm ai:check` and cross-family review of the exact head (merged as #728).
- [x] T06 — Record D11 and write the A3 unit and PostgreSQL specs; observe causal RED.
- [x] T07 — Implement the versioned tables, importer, activation, CLI and matcher switch; unit specs GREEN.
- [x] T08 — Isolated gate runs the PostgreSQL import spec and `pnpm ai:check`; cross-family review of the exact head (merged as #744). The operator loads the release (D11.10).
- [x] T09 — Record D12 and write the A2 unit and HTTP specs; observe causal RED.
- [x] T10 — Implement the columns, the save rule for orders and warehouses and the validation issue; unit specs GREEN.
- [x] T11 — A2 review round 1 (Codex FAIL, 3 findings) addressed under D13; causal RED and GREEN below.
- [x] T12 — A2 review round 2 (Codex FAIL, 1 finding) addressed under D14; causal RED and GREEN below.
- [x] T13 — A2 review round 3 (Codex FAIL, 1 finding) addressed under D15; causal RED and GREEN below.
- [ ] T14 — Isolated gate runs the A2 HTTP spec and `pnpm ai:check`; cross-family review round 4 of the exact head (pending).

## Verify & RED

From the repository root: `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/addresses/normalize.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-ADR-01-01–05 | `apps/api/src/addresses/normalize.unit.spec.ts` | RED (2026-12-02, Claude): folding and matching stubbed to identity and NOT_FOUND, 5 failed. GREEN: 6 passed, 0 failed. |
| AC-ADR-01-08 | same file | GREEN, validator is pure. |
| D7.1, D7.3–D7.6 | same file (AC-01, 02, 04, 05, 08) | RED: the reviewer's repros against the previous head — `Thị trấn Củ Chi` MATCHED 783, `Đà Nẵng２` MATCHED 48, `Quận1` NOT_FOUND, `ward: null` accepted, unknown field echoed its name. GREEN: NOT_FOUND:DISTRICT, NOT_FOUND:PROVINCE, MATCHED 760, `ward`/`INVALID_TYPE`, one `body`/`UNKNOWN_FIELD`; 6/6 tests pass. |
| D7.2 | `apps/api/src/addresses/addresses.supertest.spec.ts` (AC-08) | Database-free check with `applyBodyParsers` and the real controller and filter (guards stubbed): malformed JSON, `null`, a JSON string, `ward: null` and an unknown field each gave 400 with `private, no-store` and `meta.correlation_id` equal to the header; a 20 KB body gave 413; another route kept the global parser's default 400. The Supertest asserts the same through the real guards. |
| AC-ADR-01-12 | `apps/web/src/tests/address-normalize.test.tsx`, `apps/web/e2e/address-confirmation.interactions.spec.ts` | RED (2026-12-02, Claude): resolution rule mutated to confirm the first candidate of an AMBIGUOUS result; unit 2 passed 1 failed, interactions 6 passed 1 failed (ambiguous choice). GREEN: unit 3/3; interactions 7 passed, 0 failed, 0 skipped; carrier suite still 17 passed. Review round 1 (D9): RED with the forbidden lock removed, the forbidden test failed (button enabled); RED with ids from `idPrefix`, the two-picker test failed (second label focused the first input). GREEN: unit 3/3; interactions 8 passed, 0 failed, 0 skipped (25 with the carrier suite). Round 2 (D10): RED with the `loading` guard removed (2 requests sent), with the stale check before the 403 branch (no forbidden notice) and with the fixed recipient legend (ambiguous and two-picker tests failed). GREEN: interactions 9 passed, 0 failed, 0 skipped (26 with the carrier suite, `--workers=1`). |
| AC-ADR-01-06–08 | `apps/api/src/addresses/addresses.supertest.spec.ts` | Written, not run locally (needs an injected PostgreSQL). Run by the isolated gate: `tsx --tsconfig tsconfig.json --test src/addresses/addresses.supertest.spec.ts`. |
| AC-ADR-01-09, AC-ADR-01-10 (A2) | `apps/api/src/addresses/canonical-address.unit.spec.ts` | RED (2026-12-03, Claude): with the AMBIGUOUS refusal removed (first candidate stored), seed codes stored and warehouse updates always re-matched, 3 failed and 1 passed (choice parsing). GREEN: 4 passed, 0 failed; the order, validation, ingest, warehouse, onboarding and normalize unit specs still pass. |
| D13.1–D13.3 (A2 round 1) | `apps/api/src/addresses/canonical-address.races.unit.spec.ts` | RED (2026-12-03, Claude) against the round-1 production files: create returned 503 because the reference lookup ran on the root client while the transaction held the one-connection pool stub; a warehouse choice for "An Khánh" was stored although the locked row said "Bến Nghé"; an OMS row with `address.canonical: null` passed; 3 of 3 failed. The contract check (spec type-checked with a temporary tsconfig) failed with the old generated types (`canonical` was a key of the row's address). GREEN: 3 passed, 0 failed; type-check clean; warehouse 34/34, onboarding 20/20, validation 5/5, ingest 4/4 and the A2 unit spec 4/4 still pass. |
| D14.1–D14.2 (A2 round 2) | `apps/api/src/warehouses/warehouse-default-lock.unit.spec.ts`; `canonical-address.supertest.spec.ts` (race case) | RED (2026-12-03, Claude) against the round-2 production files: the query log of PATCH `is_default`, POST `/default`, plain PATCH, deactivate and create had no merchant lock before the row lock or the default clear, 2 of 2 failed. GREEN: both paths log `merchant-lock, row-lock(target), clear-defaults-except(target), update(target)`; the other writes start with the merchant lock; 2 passed, 0 failed; warehouse 34/34, onboarding 20/20, races 3/3 and the A2 unit spec 4/4 still pass. The HTTP race case (six rounds of PATCH `is_default` and POST `/default` in parallel, both 200, exactly one default) is type-checked locally and runs in the isolated gate. |
| D15.1–D15.2 (A2 round 3) | `apps/api/src/addresses/canonical-address.lock-order.unit.spec.ts` | RED (2026-12-03, Claude) against the round-3 production files: the exact repro (V2 activated while a warehouse create waits for the merchant lock, choice names V1) stored the V1 codes; the query logs of warehouse create, PATCH with a choice, onboarding create, order create and order validate had no reference hold after the locks (create and onboarding read the reference before the merchant lock); a 40001 on the hold became 503 instead of a retry; 6 of 6 failed. GREEN: every path logs its locks, then `reference-hold`, then `reference-read` on the transaction client, then the write; activation during any lock wait answers `REFERENCE_CHANGED` with nothing written; the serialization failure retries and then refuses; 6 passed, 0 failed. Races 3/3, default-lock 2/2, A2 unit 4/4, onboarding, warehouse and validation unit specs still pass (74/74 across the seven files). |
| AC-ADR-01-09, AC-ADR-01-10 (A2) | `apps/api/src/addresses/canonical-address.supertest.spec.ts` | Written and type-checked, not run locally (needs an injected PostgreSQL); listed in `apps/api/test-manifest/1610-canonical-address.txt`. Warehouses and orders over HTTP with two fixed reference versions: an ambiguous address is refused (also as a validation issue) and stores nothing, a confirmed one stores its codes, a version change keeps them, a stale or foreign choice is refused, changed warehouse text is matched again, another shop gets 404. |
| AC-ADR-01-11 (A3) | `apps/api/src/addresses/reference-dataset.unit.spec.ts` | RED (2026-12-02, Claude): with the checksum, duplicate-code and unknown-parent checks disabled, the store forced to the seed and the matcher's version argument ignored, 4 failed and 1 passed (CLI arguments). GREEN: 5 passed, 0 failed; the A1 unit spec still passes 6/6. |
| AC-ADR-01-11 (A3) | `apps/api/src/addresses/reference-import.integration.spec.ts` | Written, not run locally (needs an injected PostgreSQL): provenance row and counts, a single active version, same-file `UNCHANGED`, rejected duplicate, malformed and checksum files, an injected failure after provinces were written rolled back, a newer version supersedes and `activate` rolls back. Run by the isolated gate. |

## Verification

```sh
python docs/product-spec/scripts/validate_docs.py
BASE_SHA=$(git merge-base HEAD origin/main) pnpm test:specs
pnpm format:check
pnpm lint
pnpm typecheck
pnpm contract:generate
pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/addresses/normalize.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/addresses/addresses.supertest.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/addresses/reference-dataset.unit.spec.ts src/addresses/reference-import.integration.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/addresses/canonical-address.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/addresses/canonical-address.races.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/warehouses/warehouse-default-lock.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test --test-concurrency=1 src/addresses/canonical-address.supertest.spec.ts
pnpm ai:check
pnpm lint:style-money
pnpm --filter @shipde/web exec tsx src/tests/address-normalize.test.tsx
pnpm --filter @shipde/web test:interactions
git diff --check origin/main...HEAD
```

## Residual limitations

The A1 seed covers 17 units in three cities and its district and ward codes are not authoritative; nothing stores them. Exact matching misses typos by design (D4). The Slice B picker is proven against a stubbed transport and is not yet embedded in a screen, so no live-API browser journey exists until SCR-ORD-02 or the warehouse form adopts it. The factory verify catalog still names only the carrier interaction suite. A3: the PostgreSQL import spec has not run locally; the real `v2.1.0` release has not been loaded or hashed (operator step D11.10), so production still answers from the A1 seed until then; the JSON layout follows the dataset's table columns and a different export layout needs a converter; a two-tier version reports any supplied district as `NOT_FOUND` (D11.9). A2: the HTTP spec has not run locally; while only the seed is active no codes are stored (D12.4); OMS-ingested orders and warehouse return addresses carry no codes (D12.5, D12.3); the picker is not yet embedded in the order or warehouse screens, so a browser cannot send a choice until those slices wire it.
