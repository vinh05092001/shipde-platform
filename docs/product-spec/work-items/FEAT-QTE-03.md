# FEAT-QTE-03 — The price a shop chose is kept as untouchable evidence

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-QTE-03` |
| Feature ID | `FEAT-QTE-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 48, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Builds on the merged FEAT-QTE-02 normalizer (`apps/api/src/quote-normalization`, #777). Slice A1 merged as #825. Slice A2 builds on the merged FEAT-QTE-01 live-quote input and account scope (#754). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03; Slice A2, 2026-12-04); `MIMI` (Slice B, 2026-12-06; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A snapshot that can be edited, that stores a carrier credential, or that belongs to another shop's order would make price disputes and carrier reconciliation untrustworthy. |
| Allowed paths | Slice B: `apps/web/src/features/quote-snapshots/**`, `apps/web/src/app/shipping-options/quote-snapshots/[id]/**`, `apps/web/src/tests/quote-snapshots.test.ts`, `apps/web/e2e/quote-snapshots.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1/A2: `apps/api/src/quote-snapshots/**`, `prisma/schema.prisma`, `prisma/migrations/20261203150000_feat_qte_03_quote_snapshots/**`, `apps/api/test-manifest/705-quote-snapshot.txt`, `apps/api/test-manifest/706-quote-selection.txt`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`. |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-qte-03-b-quote-snapshot-ui` |
| Implementation checkout | Slice B: `.worktrees/20261206-mimi-delivery` from `origin/main` at `06e16fc9a`. A2: `.worktrees/qte03a2`. |
| Pull Request | A1 #825 (merged), A2 merged. Slice B pending, proposed title `[FEAT-QTE-03] Slice B: immutable quote snapshot evidence UI (/shipping-options/quote-snapshots/[id])`. |

## Business outcome

When an operator chooses a carrier price for an order, Ship Dễ keeps exactly what was asked of the carrier, exactly what the carrier answered, the normalized price the operator saw, and who chose it when. Nobody can edit it afterwards, so a later fee dispute, a carrier statement check (FEAT-REC) or a support case can always show the original price and prove it was not changed. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-SHIP-01](../docs/02-business/USE-CASES.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-QTE-03 "Immutable chosen request/response and evidence metadata". |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-QTE-01 the raw response remains immutable; BR-QTE-03 an expired selected quote must be refreshed before create. |
| [Acceptance](../docs/08-testing/ACCEPTANCE-AND-E2E.md) | AC-QTE-01 (catalog level): raw snapshots remain traceable. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | `CarrierQuote.raw_response_ref` "Immutable evidence"; `components_json`, `total_fee_vnd` integer, `expires_at`; `Shipment.selected_quote_id`. |
| [State machines](../docs/02-business/STATE-MACHINES.md) | Quote: AVAILABLE → EXPIRED. |
| FEAT-QTE-02 Work Item | D2 adapter option shape, D4–D7 normalization and expiry, `quoteState`. |
| FEAT-IMP-01 migration | Immutability trigger with an approved purge flag (pattern reused). |

## Preconditions and dependencies

The normalizer (QTE-02 A1) is merged. No carrier adapter is deployed and the live-quote route is in the open FEAT-QTE-01 PR, so nothing in production produces a chosen quote yet. This slice depends on nothing unmerged.

## Decisions and clarification markers

No `[NEEDS CLARIFICATION]` marker remains. The author recorded these decisions on 2026-12-03 under the Operator's standing authorization; each may be overridden in review.

1. **D1 — A1 is the snapshot store, without a route.** A route that snapshots a price sent by the client would let a client invent evidence. A1 ships a Nest service (`QuoteSnapshotsService.record` / `find`), the table and its trigger. The selection step (A2, after QTE-01) calls `record` with the option its own fan-out received, after its own session, permission and order-scope checks.
2. **D2 — Input.** `merchant_id`, `actor_user_id`, `order_id`, `carrier_account_id` (UUIDs), a `capture_key` (1–128 printable ASCII), an optional server `correlation_id`, the carrier `exchange` `{ request_body, response_body, adapter_version, received_at_ms }` (closed keys) and the chosen adapter `option` in the QTE-02 D2 shape.
3. **D3 — The normalized view is recomputed, never accepted.** The service runs `normalizeCarrierQuote(option, received_at_ms)` and stores that result, its total, catalog revision, expiry and expiry source. A malformed option is `INVALID_RESPONSE` on `option.<field>`. The carrier code comes from the shop's own account row, not from the caller.
4. **D4 — Exact bodies.** Request and response bodies are stored as the exact text the adapter observed, never reformatted, each with a lower-case SHA-256 of its UTF-8 bytes. Each must be a JSON object or array, 2–65 536 UTF-8 bytes, at most 32 levels deep, without NUL or unpaired surrogates (PostgreSQL text would reject them). Receipt time is an integer epoch from 2000 on and not after the capture clock.
5. **D5 — No credentials in evidence.** A body with a credential-like key (password, secret, token, api key, authorization, credential, signature, private key, cookie, session; compared without case or separators) or a `Bearer`/`Basic` value is refused as `EVIDENCE_REJECTED` on the field. Adapters redact before handing over. No refusal echoes a value.
6. **D6 — Immutable in the database.** A trigger rejects every UPDATE, and any DELETE unless the transaction set `shipde.quote_snapshot_purge = 'on'` (approved retention or tenant purge; the API never sets it). Order and carrier account foreign keys are composite with `merchant_id` and `NO ACTION`, so a snapshot can never point at another shop's row and its order or account cannot disappear under it. CHECKs: digests are 64 lower-case hex, bodies 2–65 536 bytes, no empty codes, total 0..MAX_SAFE_INTEGER, `expiry_source IN ('PROVIDER','PLATFORM_POLICY')`, `expires_at > received_at`, `normalized` is a JSON object.
7. **D7 — Evidence metadata.** Each row keeps `adapter_version`, `received_at`, `captured_by`, `captured_at` and `correlation_id`. The correlation id is kept only when it is a UUID; anything else is stored as null (it may hold a phone number).
8. **D8 — Integrity on read.** `find` and every `record` answer re-hash both stored bodies and report `integrity: VERIFIED` or `MISMATCH`. A stored total outside 0..MAX_SAFE_INTEGER throws (fail closed, a non-retryable 500 at the A2 route).
9. **D9 — One snapshot per capture key; expiry after replay.** `(merchant_id, capture_key)` is unique. The same key with the same content (SHA-256 of canonical JSON of order, account, both digests, adapter version and normalized view) replays the stored snapshot, even after the price expired; other content gives `CAPTURE_KEY_CONFLICT`. Without a held row, an expired quote is `QUOTE_EXPIRED` (BR-QTE-03). A concurrent insert that loses on the unique key (P2002) answers from the winner; a foreign or missing order (P2003) is `NOT_FOUND` on `order_id`, a carrier account outside the shop is `NOT_FOUND` on `carrier_account_id`. Plain inserts run at READ COMMITTED; correctness rests on the unique key and the foreign keys, not on isolation.

### Slice A2 decisions (2026-12-04)

10. **D10 — Selection route.** `POST /api/v1/orders/{id}/quote-snapshots` (operation `captureQuoteSnapshot`). The `Idempotency-Key` header (1–128 printable ASCII) is the capture key. The body is the FEAT-QTE-01 live-quote body without `service_codes` and `account_ids`, plus `carrier_account_id` and `service_code`; the route part is validated by the merged `liveQuoteInput`, so field errors match live quotes. The server asks the carrier itself for that one account and service; no price, fee, body or expiry is taken from the client. 201 for a new snapshot, 200 for a replay.
11. **D11 — Permission and scope.** Selecting needs `shipment:quote_carrier` and `order:view_create` (RBAC matrix "Quote/select carrier": Owner, Ops manager and Order operator act; CS and Finance only view, and the Accountant role holds the quote permission with `order:view` only, so it is refused). Both are re-checked inside one repeatable-read authorization snapshot with the order scope: the order must be inside the actor's branch and warehouse grants (tenant-wide search widens reads only, never this write; the system Owner is unscoped) and the account must be an ACTIVE connected account of the shop inside the actor's carrier-account scope (the QTE-01 rule). A foreign, missing or out-of-scope order is 404 `RESOURCE_NOT_FOUND` on `id`; such an account is 404 on `carrier_account_id`. Neither asks the carrier.
12. **D12 — Capture seam.** `QUOTE_CAPTURE_CLIENT.capture(account, request, service_code, signal)` returns the exact exchange and the QTE-02 D2 option for that one service. The production binding has no adapter (CAR-04) and answers 503 `CARRIER_UNAVAILABLE` (retryable), as does a throw or the 6 s per-account ceiling of QTE-01. `UNSUPPORTED` or `ACCOUNT_ACTION_REQUIRED` is 422 `QUOTE_UNAVAILABLE` naming `service_code` or `carrier_account_id`. An option for another service, or an exchange or option the A1 checks refuse (including a credential in a body), is 502 `CARRIER_RESPONSE_INVALID`, not retryable, naming the field path only.
13. **D13 — Idempotency.** Before the carrier is asked, a stored snapshot under the key replays (200) when its order, account and service equal the request, and is 409 `IDEMPOTENCY_CONFLICT` otherwise. The same check runs when `record` reports `CAPTURE_KEY_CONFLICT`, so two concurrent identical requests both answer the one row. An expired price is 409 `QUOTE_EXPIRED` (retryable: nothing was stored, so the same key asks again).
14. **D14 — Snapshot read.** `GET /api/v1/quote-snapshots/{id}` (operation `getQuoteSnapshot`) needs `order:view`, and the snapshot's order must be inside the reader's read scope (tenant-wide search counts, as for order reads). A foreign, missing, malformed or out-of-scope id is the same 404. Every read re-hashes both bodies (D8).
15. **D15 — Bodies need `pii:unmask`.** A carrier request carries the recipient's address and phone. Without `pii:unmask` the answer gives `request.body` and `response.body` as null; digests, the normalized view, metadata and integrity are always shown.
16. **D16 — Audit.** The immutable snapshot row is the audit record of the choice (`captured_by`, `captured_at`, `correlation_id`); no second audit row is written.
17. **D17 — Transport.** A route-scoped reader in `body-parsers.ts` answers a malformed, non-JSON, duplicate-key, compressed or over-8-KiB selection body with the canonical 400/413 envelope, and replaces an undecodable `{id}` on either route with a fixed unknown value so the request reaches the guards (401/403 first) and then the 404.

## Author boundary and scope

In scope: the table, migration and trigger, the evidence checks, the snapshot builder, the service, unit tests, a PostgreSQL spec and the test manifest entry.

A2 in scope: the selection and read routes, their guards and scope, the capture seam with its unconfigured binding, the route-scoped reader, OpenAPI and contracts, unit and HTTP tests and test manifest 706.

Out of scope (both slices): `Shipment.selected_quote_id` wiring (SHP-01 later-quote), real adapter mapping and redaction (CAR-04), recommendation and routing decision (SEL), retention/purge job, any UI (Slice B).

## Business rules and edge cases

- BR-QTE-01: bodies and the normalized view are written once and the database refuses any change.
- BR-QTE-03: an expired chosen quote is refused unless the same capture already succeeded.
- Credential keys, Bearer values, scalars, non-JSON, oversize, NUL, lone surrogates, 33-level nesting and 100 000 brackets are refused without echoing content.
- Another shop's order or carrier account is refused at the service and by composite foreign keys.

## API, event and data impact

A1: no route, contract, event or job. New table `quote_snapshots` (migration `20261203150000_feat_qte_03_quote_snapshots`), Prisma model `QuoteSnapshot` with back-relations on Merchant, Order and CarrierAccount. Exports `QuoteSnapshotsModule`, `QuoteSnapshotsService`, `buildQuoteSnapshot`, `toSnapshotView` and the evidence helpers.

A2: `POST /api/v1/orders/{id}/quote-snapshots` and `GET /api/v1/quote-snapshots/{id}` with schemas `QuoteSnapshotCaptureRequest`, `QuoteSnapshot` and `QuoteSnapshotEnvelope`. No migration, event or job. `QuoteSnapshotsModule` joins `AppModule` and binds `QUOTE_CAPTURE_CLIENT` to the unconfigured client.

## WHERE (key files)

- `prisma/migrations/20261203150000_feat_qte_03_quote_snapshots/migration.sql:68` — table, keys, CHECKs, trigger (D6).
- `apps/api/src/quote-snapshots/quote-evidence.ts` — body checks, credential scan, digests (D4, D5).
- `apps/api/src/quote-snapshots/quote-snapshot.ts:98` — input checks and normalized recompute (D2, D3, D7).
- `apps/api/src/quote-snapshots/quote-snapshots.service.ts:118` — record, replay, expiry, find, integrity (D8, D9).
- `apps/api/src/quote-snapshots/quote-selection-input.ts` — selection body and capture key (D10).
- `apps/api/src/quote-snapshots/quote-selection-access.ts` — permissions, order write scope, account scope, read scope (D11, D14).
- `apps/api/src/quote-snapshots/quote-selection.service.ts` — carrier capture under the ceiling, outcome mapping, replay, PII view (D12, D13, D15).
- `apps/api/src/quote-snapshots/quote-capture-client.ts` — capture seam and unconfigured binding (D12).
- `apps/api/src/quote-snapshots/quote-selection-http.ts` — route-scoped reader and id rewrite (D17).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-QTE-03-01 | A1. A chosen GHN option with five fee lines and its exchange. | Exact bodies with SHA-256, normalized view recomputed in catalog order, frozen; the same content in another fee order hashes equal; a non-UUID correlation id is dropped. | unit |
| AC-QTE-03-02 | A1. Bodies with a token, api_key, Bearer value, non-JSON, scalar, oversize, lone surrogate, NUL, 33 levels, 100 000 brackets. | EVIDENCE_REJECTED naming the field, no value echoed; 32 levels accepted. | unit |
| AC-QTE-03-03 | A1. Malformed order id, capture key, future or fractional receipt, unknown exchange key, empty adapter version, wrong total. | INVALID_INPUT or INVALID_RESPONSE naming the field only. | unit |
| AC-QTE-03-04 | A1. Record, replay after expiry, same key with other content, expired new capture, foreign order, missing account, lost insert race. | One row; replay; CAPTURE_KEY_CONFLICT; QUOTE_EXPIRED; NOT_FOUND on the field; race answers from the winner. | unit |
| AC-QTE-03-05 | A1. A stored body altered; a stored total of 2^53. | MISMATCH; read throws. | unit |
| AC-QTE-03-06 | A1. PostgreSQL: update a body, update the total, delete without the flag; read from another shop or with `%FF`. | All refused as immutable and the row unchanged; another shop and a malformed id read null. | supertest (DB) |
| AC-QTE-03-07 | A1. PostgreSQL: another shop's order, another shop's account, two concurrent captures with one key. | NOT_FOUND without a row; one row, both answers name it. | supertest (DB) |
| AC-QTE-03-08 | A2. Selection body with an unknown key, `service_codes`, a bad account id, a bad service code, a bad parcel field; a missing or overlong Idempotency-Key. | 400 VALIDATION_ERROR naming the field only; no carrier call. | unit |
| AC-QTE-03-09 | A2. A valid selection; the same key again; the same key for another service; a record race reported as CAPTURE_KEY_CONFLICT. | 201 with the recorded snapshot, the carrier asked once for that one account and service; 200 replay without asking; 409 IDEMPOTENCY_CONFLICT; 200 from the winner. | unit |
| AC-QTE-03-10 | A2. Unconfigured client, a throw, a hang past the ceiling, UNSUPPORTED, ACCOUNT_ACTION_REQUIRED, an option for another service, a Bearer value in the response body, an expired option. | 503 CARRIER_UNAVAILABLE ×3; 422 QUOTE_UNAVAILABLE; 422; 502 CARRIER_RESPONSE_INVALID; 502 on `exchange.response_body`; 409 QUOTE_EXPIRED. Nothing recorded except where stated. | unit |
| AC-QTE-03-11 | A2. Selection by a role without `order:view_create`; by an operator whose grants exclude the order's warehouse; tenant-wide search only; Owner on an order with no branch or warehouse. | 403; 404 without a carrier call; 404; allowed. | unit |
| AC-QTE-03-12 | A2. Snapshot read with and without `pii:unmask`; MISMATCH integrity is reported. | Bodies shown only with `pii:unmask`; digests and integrity always. | unit |
| AC-QTE-03-13 | A2. PostgreSQL over HTTP: no session; malformed JSON; `%FF` ids; a selection by an operator then the read; another shop's order; another shop's snapshot. | 401; 400; 404; 201 then 200 with VERIFIED; 404 without a row; 404. | supertest (DB) |
| AC-QTE-03-14 | B. Operator opens `/shipping-options/quote-snapshots/[id]` on VERIFIED masked snapshot, MISMATCH snapshot, and 401 session end. | Renders integer VND total, SHA-256 request/response digests, `pii:unmask` masking notice when bodies are null, prominent MISMATCH integrity alert, AxeBuilder 0 violations, and clean 401 session end without raw server text. | `apps/web/src/tests/quote-snapshots.test.ts` + `apps/web/e2e/quote-snapshots.interactions.spec.ts` |

## UI states

Slice B adds `/shipping-options/quote-snapshots/[id]` inside `SessionScreen` covering loading, VERIFIED integrity banner, MISMATCH alert banner, PII-masked vs unmasked request/response exchange display with SHA-256 digests, normalized quote breakdown, forbidden (`403`), not-found/error (`404`/`503`), and signed-out (`401`) recovery states.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Snapshot store (merged #825) | Table, trigger, evidence checks, service, AC-01…07. |
| A2 — Choose a live quote (merged) | Selection route under session, permission, order and account scope asks the carrier and calls `record`; snapshot read endpoint; OpenAPI and HTTP tests; AC-08…13 (D10–D17). |
| B — Evidence view (this branch) | Immutable chosen-quote evidence viewer at `/shipping-options/quote-snapshots/[id]`; AC-QTE-03-14. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests.
- [x] T03 — Implement migration, module and service; reach GREEN; check causal RED by mutation.
- [x] T04 — Record D10–D17 and the A2 matrix.
- [x] T05 — Implement the A2 routes and tests; reach GREEN; check causal RED by mutation.

## Constitution check

- [x] Tenant scope: every read and insert is bound to `merchant_id`; composite foreign keys reject another shop's order or account.
- [x] RBAC: no route in A1; A2 applies SessionGuard, PermissionsGuard and order scope before calling the service.
- [x] No credential or client text: credential-like keys refused; correlation id kept only as a UUID; failures carry a field path only.
- [x] Integer VND only; BigInt read back inside the safe range or fail closed.
- [x] RED observed before GREEN (mutations below).

## Verify & RED

From `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/quote-snapshots/quote-snapshot.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-QTE-03-02 | `apps/api/src/quote-snapshots/quote-snapshot.unit.spec.ts` | RED by mutation: with the credential-key check removed, `{"Token":...}` was accepted. GREEN restored. |
| AC-QTE-03-04 | same file | RED by mutation: with the expiry check disabled, an expired new capture was stored. GREEN restored. |
| AC-QTE-03-05 | same file | RED by mutation: with integrity always VERIFIED, an altered body read as VERIFIED. GREEN restored. |
| AC-QTE-03-01…05 | same file | GREEN: 6 of 6 pass. |
| AC-QTE-03-06…07 | `apps/api/src/quote-snapshots/quote-snapshots.supertest.spec.ts` | Written and type-checked; runs in CI against PostgreSQL. |
| AC-QTE-03-11, 12 | `apps/api/src/quote-snapshots/quote-selection-access.unit.spec.ts` | RED by mutation: with the permission check disabled, the Accountant selected and a reader without `order:view` read (2 of 2 fail). GREEN restored. |
| AC-QTE-03-09 | `apps/api/src/quote-snapshots/quote-selection.unit.spec.ts` | RED by mutation: with a mismatched held snapshot treated as absent, the same key for another service asked the carrier again (1 fail). GREEN restored. |
| AC-QTE-03-08…12 | `quote-selection.unit.spec.ts`, `quote-selection-access.unit.spec.ts` | GREEN: 6 of 6 pass (`bun test`). |
| AC-QTE-03-13 | `apps/api/src/quote-snapshots/quote-selections.supertest.spec.ts` | Written and type-checked; runs in CI against PostgreSQL (manifest 706). |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-QTE-03 --file docs/product-spec/work-items/FEAT-QTE-03.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm format:check
pnpm --filter @shipde/api lint
pnpm --filter @shipde/api typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/quote-snapshots/quote-snapshot.unit.spec.ts
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach the AC-to-test mapping and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

A2 wires the selection route, but the capture seam has no real adapter until CAR-04, so in production every selection answers 503 CARRIER_UNAVAILABLE and nothing is recorded. The selection's route and parcel come from the body (an order stores address names, not administrative codes); the carrier prices that route, and the snapshot keeps the exact request sent, so a mismatch with the order's address is visible in evidence but not refused. The service trusts the adapter to derive the option from the response body it hands over; it cannot check that link for an opaque provider format. Credential detection is by key name and Bearer/Basic values; a secret under an innocent key name is not detected, so adapter redaction (CAR-04) remains required. No purge job exists yet; deleting a shop with snapshots needs the purge flag.

## Quote snapshot visual follow-up (2026-12-10)
- Present the immutable quote with the console header, localized integrity pill, summary tiles and separate evidence sections.
- Keep both digests visible; put available raw bodies, normalized evidence and internal references behind disclosures without changing the API or privacy gating.
- Preserve session and retry behavior; cover verified and mismatched evidence, masked bodies and disclosure in the existing interaction spec.

## Task D — carry the comparison choice into create (2026-12-11)

Operator-assigned checkout `.worktrees/1211-qtemap-d`, branch `feat/1211-qtemap-d`, base `b3fd125114f8979e735eb02c97d1513dcb9c4743`. Local scope covers the draft page and create form, shipment create gateway, GHN client and gateway, focused tests and manifest, and this Work Item.

| Acceptance case | Evidence at this checkout |
|---|---|
| Open a draft with the selected account, service and handoff. Restrict the account to eligible ACTION accounts. Block booking when the chosen price cannot be verified. | Web unit `shipment-comparison-choice.test.ts` and Chromium `shipment-create.interactions.spec.ts`. Before the change the account remained empty. |
| GHN offers two service IDs of the same type. Book the chosen ID, or stop before create if the ID is unavailable. | `ghn-selected-service.unit.spec.ts`. Before the change the adapter booked ID 22 when the request selected 23, and booked 22 when the requested ID was unavailable. Existing account-only create is covered by `ghn-client.unit.spec.ts`. |
| Confirm a fresh price for the draft's order and exact service, acknowledge a change and book against the immutable snapshot. | `ghn-capture.unit.spec.ts`, `quote-selections.supertest.spec.ts`, `shipment-comparison-choice.test.ts`, `quote-snapshots.test.ts` and `shipment-create.interactions.spec.ts`. |

### D2 continuation (2026-12-12)

The operator assigned local implementation on `feat/1211-qtemap-d` at `62571f543` (base `f1d321cf961d8ef55a664ad8c4146ec17e2d6b75`). Scope includes the existing GHN transport, quote selection and snapshot store, draft and shipment creation, comparison handoff, Prisma migration, OpenAPI and generated contracts, focused tests and this Work Item.

- GHN capture uses the bound client, vault, capability gates and origin restrictions. The immutable row keeps the exact fee exchange and any successful leadtime exchange with separate receipt times. GHTK, Viettel Post and J&T expose parsed quote results and return `CAPTURE_NOT_IMPLEMENTED` in the live capture binding. Missing live configuration uses the unavailable fallback.
- The draft form of the existing selection endpoint derives route and parcel from the order and current draft version. Booking checks the merchant, order, account, draft inputs and expiry in the claim transaction. The command retains the snapshot ID for reconciliation and service selection. Existing route-based selection and account-only booking remain supported.
- The comparison price stays in the browser tab with its account, service, session and receipt time. “Dùng giá mới” acknowledges a changed price. If that tab evidence is missing, a timestamped comparison link also requires acknowledgment of the fresh price. Neither API request contains a price.
- Evidence uses fixture carrier exchanges, PostgreSQL migrations and HTTP requests, and mocked Chromium interactions. No production carrier credential or booking was used.

Verification on the delivery checkout:

- `bunx tsgo --noEmit -p apps/api`, `bunx tsgo --noEmit -p apps/web`, API `bun run typecheck:spec` and both apps' `bun run lint` passed.
- Focused Bun suites passed with 69 API unit tests, six PostgreSQL supertests and 18 web unit tests. The two comparison/create Playwright interaction specs passed all 19 scenarios, including keyboard acceptance and axe checks at 390 and 1440 px.
- `bun run db:generate`, `bun run db:migrate` on a fresh local PostgreSQL 16 database, Prisma validation, contract generation and `bun run contract:check` passed. The secret scan found zero issues.
- The full `format:check` stops at the generated `packages/contracts/src/openapi.ts` size limit. A separate check of the remaining formatter-supported changes passed. The D2 diff exceeds the approximate 400-line target across capture, booking, both UI entry points and their tests.

### Post-merge review fixes

After #1619, draft confirmation stores the typed pickup from the resolved GHN route with the immutable fee exchange. For a districtless warehouse, the fee address and stored pickup use the same active reference release, even if the warehouse is pinned to an earlier release. GHN checks availability for the captured pickup and sends that pickup on create. An older confirmation missing this evidence requires a fresh quote. A route the adapter cannot reproduce is refused before dispatch. [GHN create fields](https://developer.ghn.vn/en/docs/order/create)

First and reclaimed attempts check expiry before route refusal, before sending preflight requests and immediately before sending create. Reconciliation looks up the prior attempt first. A found booking is recorded even after quote expiry. Unknown and within-window not-found outcomes keep the order held. Once lookup confirms absence beyond the reconciliation window, expiry records `CREATE_FAILED / QUOTE_EXPIRED` and releases the order for a new draft and confirmation.

This release requires a coordinated cutover because the draft hash and stored pickup evidence change together. Pause quote confirmation and shipment booking, drain and stop every old API instance before migrating, and reopen both routes once the new instances are ready. Release gate: this applies only once an older API build is serving traffic. ShipDe has no production fleet before go-live, so the first deploy needs no cutover. For any later multi-instance deploy, the operator must confirm that both POST routes are paused and that no old API process remains before migrating. Historical quote snapshots remain immutable and receive no backfill. Production deploy notes: `infra/prod/README.md`, section "Coordinated cutover for quote confirmation and booking".

## GHTK capture

As with GHN, a confirmation the server completes remains valid if the browser disconnects. GHTK fee evidence keeps the original response text after validation for duplicate keys, credential echoes and fractional VND literals. The duplicate-key regression verifies that the selection stores no snapshot. The precision regression verifies that the stored text preserves `9007199254740993`. Fee refusals, including HTTP 401 and 403, suppress decoded and escaped credential echoes in both canonical error messages and field messages.

GHTK booking uses the snapshot service to send `order.transport` as `road` or `fly`. Standard leaves `transport` unset on both requests so GHTK uses its default. Booking refuses an unrecognized snapshot service before dispatch and rechecks expiry immediately before sending create. [GHTK fee fields](https://api.ghtk.vn/en/docs/submit-order/calculate-shipping-fee/) · [GHTK create fields](https://api.ghtk.vn/en/docs/submit-order/submit-order-express/)

- `bun x --no-install tsgo --noEmit -p apps/api` and the API's `bun run lint` and `bun run typecheck:spec` passed.
- From `apps/api`, `bun test --timeout 30000 src/quote-snapshots src/ghtk src/quotes` passed 114 tests in 25 files using local PostgreSQL 16.9.
- `git diff --check` passed. `git diff HEAD^ | gitleaks stdin --redact --no-banner` found zero leaks.

The operator resolved the price-drift finding on `feat/1212-fx-ghtk-capture` at `48deae3f0`. The comparison API issues no quote option ID, so the draft sends the `total_fee_vnd` shown to the shop with the selected account and service. After validating a fresh GHN or GHTK quote, the server requires an exact integer VND match before writing the snapshot. Any difference returns `409 QUOTE_CHANGED` with the carrier's total, fee lines, source and receipt time. The shop can choose again or confirm the new total. Confirmation uses a fresh capture key and checks a new carrier response, so another change requires another confirmation. Replaying a stored key requires the same confirmed total. If the draft cannot recover the displayed carrier price from its tab, the shop returns to comparison and chooses again.

### Round 2 verification against `eb4994345`

- Before the fixes, the GHTK HTTP refusal tests detected encoded echoes on 200, 401 and 403. The Road and Fly booking tests detected the missing create transport. The precision assertion found `9007199254740992` in stored evidence.
- `bun run db:generate` and `bun run db:migrate` succeeded on a fresh local PostgreSQL 16 database. From `apps/api`, `bun test --timeout 30000 src/quote-snapshots src/shipment-create src/ghtk src/ghn src/quotes` passed 212 tests in 44 files. Booking tests use real API and database paths with stubbed carriers.
- `bun run contract:check` passed. The web `bun run test` passed all 270 test files. `bun run test:interactions shipment-create.interactions.spec.ts --workers=1` passed all 11 tests, including price reconfirmation after `QUOTE_CHANGED`.
