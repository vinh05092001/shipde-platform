# FEAT-QTE-03 — The price a shop chose is kept as untouchable evidence

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-QTE-03` |
| Feature ID | `FEAT-QTE-03` |
| Status | `IN_PROGRESS` |
| Delivery order | 48, S03, Orders, addresses and quotes |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Builds on the merged FEAT-QTE-02 normalizer (`apps/api/src/quote-normalization`, #777). Does not use the unmerged FEAT-QTE-01 live-quote branch (PR #754); see D1. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A snapshot that can be edited, that stores a carrier credential, or that belongs to another shop's order would make price disputes and carrier reconciliation untrustworthy. |
| Allowed paths | `apps/api/src/quote-snapshots/**`, `prisma/schema.prisma`, `prisma/migrations/20261203150000_feat_qte_03_quote_snapshots/**`, `apps/api/test-manifest/705-quote-snapshot.txt`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-qte-03-a1-r2` |
| Implementation checkout | `.worktrees/qte03` from main `539302b1`. |
| Pull Request | Pending. Proposed title `[FEAT-QTE-03] Slice A1: keep the chosen quote as an immutable snapshot with its exact carrier exchange and evidence`. |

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

## Author boundary and scope

In scope: the table, migration and trigger, the evidence checks, the snapshot builder, the service, unit tests, a PostgreSQL spec and the test manifest entry.

Out of scope: the selection route, RBAC and branch/warehouse scope (A2 with QTE-01 and SEL), OpenAPI, `Shipment.selected_quote_id` wiring (SHP), adapter redaction itself (CAR-04), retention/purge job, any UI.

## Business rules and edge cases

- BR-QTE-01: bodies and the normalized view are written once and the database refuses any change.
- BR-QTE-03: an expired chosen quote is refused unless the same capture already succeeded.
- Credential keys, Bearer values, scalars, non-JSON, oversize, NUL, lone surrogates, 33-level nesting and 100 000 brackets are refused without echoing content.
- Another shop's order or carrier account is refused at the service and by composite foreign keys.

## API, event and data impact

No route, contract, event or job. New table `quote_snapshots` (migration `20261203150000_feat_qte_03_quote_snapshots`), Prisma model `QuoteSnapshot` with back-relations on Merchant, Order and CarrierAccount. Exports `QuoteSnapshotsModule`, `QuoteSnapshotsService`, `buildQuoteSnapshot`, `toSnapshotView` and the evidence helpers.

## WHERE (key files)

- `prisma/migrations/20261203150000_feat_qte_03_quote_snapshots/migration.sql:68` — table, keys, CHECKs, trigger (D6).
- `apps/api/src/quote-snapshots/quote-evidence.ts` — body checks, credential scan, digests (D4, D5).
- `apps/api/src/quote-snapshots/quote-snapshot.ts:98` — input checks and normalized recompute (D2, D3, D7).
- `apps/api/src/quote-snapshots/quote-snapshots.service.ts:118` — record, replay, expiry, find, integrity (D8, D9).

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

## UI states

No UI in A1. The shipment and dispute screens show the snapshot later.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Snapshot store (this branch) | Table, trigger, evidence checks, service, AC-01…07. About 580 production lines including the migration and schema. |
| A2 — Choose a live quote | After QTE-01 merges: selection route under session, permission and order scope calls `record`; OpenAPI and HTTP tests; snapshot read endpoint. |
| B — Evidence view | Show the chosen price, its exchange digests and integrity on the shipment screen. |

- [x] T01 — Record D1–D9 and the A1 matrix.
- [x] T02 — Write the A1 tests.
- [x] T03 — Implement migration, module and service; reach GREEN; check causal RED by mutation.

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

Nothing records a snapshot in production until A2 wires the selection step after FEAT-QTE-01 merges. The service trusts the adapter to derive the option from the response body it hands over; it cannot check that link for an opaque provider format. Credential detection is by key name and Bearer/Basic values; a secret under an innocent key name is not detected, so adapter redaction (CAR-04) remains required. No purge job exists yet; deleting a shop with snapshots needs the purge flag.
