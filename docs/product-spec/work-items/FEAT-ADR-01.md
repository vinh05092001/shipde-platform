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
| Allowed paths | `apps/api/src/addresses/**`, `apps/api/src/app.module.ts`, `apps/api/package.json`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and `docs/product-spec/docs/00-control/TRACEABILITY.md`. |
| Reviewer | Codex, independent cross-family review of the exact head |
| Branch | `feat/feat-adr-01-a1` |
| Pull Request | Pending. Proposed title `[FEAT-ADR-01] Slice A1: deterministic address normalization preview`. |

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

## Out of scope

Persisting addresses, carrier identifiers (FEAT-ADR-02), serviceability, the full dataset, free-text parsing, typo tolerance and UI. Each has a later slice below or another feature.

## Business rules and edge cases

- Never auto-select among several candidates (BR-ADR-01). The same input and dataset give the same candidates in the same order.
- A district from another province, or a ward from another district, does not match; the response names the first unmatched level.
- A name that begins like a prefix ("Xa La") keeps both the prefixed and stripped key, so prefix removal cannot hide a real name.
- Blank, non-string, unknown or over-128-character fields are rejected before matching. The input text is never logged or echoed in errors.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-ADR-01-01 | A1. Names differ only in diacritics, Unicode form, case, punctuation, whitespace or zero padding. | They fold to the same key and resolve to the same canonical unit. | unit |
| AC-ADR-01-02 | A1. Units are written with abbreviations ("TP.", "Tp HCM", "TPHCM", "Q.1", "Q1", "P.", "H.", "TT.") or aliases. | Each resolves to the same codes as the full official name. A name that starts like a prefix keeps its own key. | unit |
| AC-ADR-01-03 | A1. A complete input fits exactly one unit chain, or only province or province and district are given. | MATCHED with one candidate carrying official names and codes at the levels given, no confirmation flag, identical on repeat. | unit |
| AC-ADR-01-04 | A1. A ward without a district fits wards in two districts, or a vague input fits more than ten units. | AMBIGUOUS with requires_confirmation true, candidates in code order capped at ten, none selected. | unit |
| AC-ADR-01-05 | A1. The province is unknown, or a district or ward belongs to another parent. | NOT_FOUND with no candidates and the first unmatched level. | unit |
| AC-ADR-01-06 | A1. A shop user holding order:view_create posts an abbreviated address and an ambiguous one. | 200 with the expected MATCHED and AMBIGUOUS results, meta.correlation_id equal to the header, private no-store caching and no rows written. | integration, HTTP + PostgreSQL |
| AC-ADR-01-07 | A1. The request has no session, or the user's role lacks order:view_create. | 401 or 403 FORBIDDEN_PERMISSION_REQUIRED in the canonical envelope with meta.correlation_id and no address data. | integration, HTTP + PostgreSQL |
| AC-ADR-01-08 | A1. The body is not an object, misses or blanks province, has an unknown field, a non-string or over 128 characters. | 400 VALIDATION_ERROR listing each field and reason with meta.correlation_id. A corrected request succeeds. | unit + integration, HTTP |
| AC-ADR-01-09 | A2. An order recipient or warehouse address is saved after an AMBIGUOUS preview without a user choice. | The save is refused until one candidate is confirmed. | integration, HTTP + PostgreSQL |
| AC-ADR-01-10 | A2. A confirmed address is saved, then the reference dataset version changes. | Stored canonical codes and their reference version stay as confirmed. Free text is kept alongside. | integration, HTTP + PostgreSQL |
| AC-ADR-01-11 | A3. A dataset release is imported, including one with a malformed row, a duplicate code or a checksum mismatch. | A valid release becomes a new reference version with provenance. An invalid one is rejected whole and the active version is unchanged. | integration, import + PostgreSQL |
| AC-ADR-01-12 | B. A user types an address on the order form and gets several candidates. | The form lists the candidates accessibly, requires a choice and shows the unmatched level for a miss. | e2e, browser + live API |

## WHERE (key files)

- `apps/api/src/addresses/address-text.ts:29` — folding; `:43` prefix and abbreviation stripping.
- `apps/api/src/addresses/normalize.ts:56` — hierarchical matching, ambiguity and ordering.
- `apps/api/src/addresses/reference-units.ts:32` — A1 seed (D2).
- `apps/api/src/addresses/address-input.ts:17` — body validation.
- `apps/api/src/addresses/addresses.controller.ts:39` — route, session and capability check.
- `apps/api/src/addresses/address-exception.filter.ts:11` — canonical envelope with correlation.
- `docs/product-spec/contracts/openapi.yaml:2164` — operation; `:2724` schemas.

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — Normalization core and preview API (this PR) | Pure folding and matching over the seed, one guarded read-only endpoint, OpenAPI and generated types. About 430 hand-written TypeScript lines plus 72 OpenAPI lines and 99 generated, every file under 130. AC-01 to AC-08. |
| A2 — Confirmed canonical address on save | Canonical code and reference-version columns for order recipient and warehouse addresses; refuse an unconfirmed ambiguous address. AC-09, AC-10. |
| A3 — Reference dataset import | Versioned reference table, provenance-checked import of the pinned two-tier dataset (AI-TOOL-09), matcher reads the active version instead of the seed. AC-11. |
| B — Address picker UI | SCR-ORD-02 and warehouse form consume the preview with confirmation and recovery. AC-12. |
| A4 — Optional | Single-line parsing and ranked typo tolerance, only after A3 data and a product decision. |

- [x] T01 — Record decisions D1–D6 and the slice plan.
- [x] T02 — Write the A1 unit tests and observe RED.
- [x] T03 — Implement A1 and the contract; unit tests GREEN; write the HTTP spec.
- [ ] T04 — Isolated gate runs the HTTP spec and `pnpm ai:check`; cross-family review.

## Verify & RED

From the repository root: `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/addresses/normalize.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-ADR-01-01–05 | `apps/api/src/addresses/normalize.unit.spec.ts` | RED (2026-12-02, Claude): folding and matching stubbed to identity and NOT_FOUND, 5 failed. GREEN: 6 passed, 0 failed. |
| AC-ADR-01-08 | same file | GREEN, validator is pure. |
| AC-ADR-01-06–08 | `apps/api/src/addresses/addresses.supertest.spec.ts` | Written, not run locally (needs an injected PostgreSQL). Run by the isolated gate: `tsx --tsconfig tsconfig.json --test src/addresses/addresses.supertest.spec.ts`. |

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
pnpm ai:check
git diff --check origin/main...HEAD
```

## Residual limitations

The A1 seed covers 17 units in three cities and its district and ward codes are not authoritative; nothing stores them. Exact matching misses typos by design (D4). The HTTP spec has not run outside the isolated gate.
