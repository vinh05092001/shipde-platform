# FEAT-TRK-01 — Accept carrier status webhooks only when signed, keep them as received and never twice

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-TRK-01` |
| Feature ID | `FEAT-TRK-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 64, S05, Tracking, recipient and exceptions |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). A1 also uses the merged `FEAT-CAR-02` carrier account rows and `CarrierVault`. It does not depend on shipments (`FEAT-SHP-*`) or canonical mapping (`FEAT-TRK-03`). |
| Assigned author | `GEMINI` (Slice A2a); `CLAUDE` (Slice A1) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. The route is public. A forged or replayed delivery could later move a shipment's state or a COD outcome, and a lost or rewritten delivery removes the evidence a claim needs. |
| Allowed paths | `apps/api/src/carrier-webhooks/**`, `apps/api/src/auth/rate-limit.service.ts`, `apps/api/test-manifest/360-carrier-webhooks.txt`, `apps/api/src/carrier-accounts/carrier-vault.ts` (webhook secret derivation), `apps/api/src/body-parsers.ts`, `apps/api/src/app.module.ts`, `apps/api/package.json`, `prisma/schema.prisma`, `prisma/migrations/20261206410000_feat_trk_01_carrier_webhook_events/**`, `prisma/migrations/20261206411000_feat_trk_01_webhook_verification_headers/migration.sql`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and its traceability row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-trk-01-a2a-webhook-limit` |
| Pull Request | Pending. Proposed title `[FEAT-TRK-01] Slice A2a: per-client-IP rate limit for carrier webhooks`. |

## Business outcome

Carrier status updates reach Ship Dễ as webhooks. A delivery is accepted only when it carries a valid signature for that carrier account and was signed recently. It is stored exactly as received, and a redelivery or replay never creates a second record, so later tracking steps can trust the ledger. [Tracking catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [UC-TRK-01](../docs/02-business/USE-CASES.md#uc-trk-01-track-a-shipment)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-TRK-01: signature, dedupe, raw preservation and replay safety. |
| [UC-TRK-01](../docs/02-business/USE-CASES.md#uc-trk-01-track-a-shipment) and [AC-TRK-01](../docs/08-testing/ACCEPTANCE-AND-E2E.md#ac-trk-01) | Ingest, verify and dedupe come first. Raw events are preserved and duplicates do not duplicate a transition. |
| [BR-TRK-01, BR-TRK-02](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md#tracking-and-exceptions) | The raw event ledger is append-only. A duplicate provider event does not create a second domain transition. |
| [Webhook receiver](../docs/05-api-integrations/OMS-BANK-WEBHOOKS.md#webhook-receiver) | Verify the signature before acceptance. Store the raw body hash, headers needed for verification, received time and provider event key. Reject replays outside policy. |
| [Security controls and threats](../docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md#security-controls) | Webhook authenticity and replay controls. Credentials come only from the vault. Forged or replayed webhooks are stopped by signature, timestamp and inbox dedupe. No secret in logs. |
| [Idempotency](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md#idempotency) and [error envelope](../docs/05-api-integrations/INTERNAL-API.md#error-envelope) | The same key with a different request is `IDEMPOTENCY_CONFLICT`. Errors use the canonical envelope with `meta.correlation_id`. |
| [Domain model](../docs/04-data/DOMAIN-MODEL-ERD.md) | Raw event payloads are immutable and stored separately from normalized fields. |

## Preconditions and dependencies

`carrier_accounts` rows exist (FEAT-CAR-02). `CarrierVault` holds the 32-byte `CARRIER_VAULT_KEY`. No source fixes a webhook signature format, a replay window, a size limit or the shape of the inbox record. D1 to D6 below settle them. Each carrier's own callback format is mapped by its adapter slice.

## Decisions and clarification markers

Decided by Claude on 2026-12-02 under the Operator's standing authorization. The Operator may override; a change revises the matrix before the next slice.

1. **D1 — Public route exception.** `POST /api/v1/carrier-webhooks/{account_id}` has no session or RBAC guard because a carrier has neither. The per-account signature is the authentication. The tenant is the account's `merchant_id`, read from the database after verification and never from the request. This is the explicit public-route exception that `apps/api/AGENTS.md` requires.
2. **D2 — Signature.** HMAC-SHA256 over `v1:<timestamp>:<event id or empty>:` followed by the exact body bytes, sent as `X-ShipDe-Webhook-Signature: v1=<64 lowercase hex>`. The event id is signed, so it cannot be changed to slip past dedupe. It may not contain `:`, so the signed prefix splits only one way. The secret is derived per account from the vault key (`CarrierVault.webhookSecret`). It is never stored, returned or logged, so verification needs no database read and a forged request costs no query. The comparison uses `timingSafeEqual` over equal-length buffers after a format check. Rejected alternative: a stored sealed secret per account, which needs an issuing endpoint and a read before verification. Showing the secret to the owner and rotating it (`v2`) is Slice A2.
3. **D3 — Replay window.** `X-ShipDe-Webhook-Timestamp` is Unix seconds, digits only. A delivery signed more than 300 seconds before or after server time is a replay and gets 401. Inside the window, an exact replay hits the dedupe key (D5).
4. **D4 — Raw body reader.** A route-scoped reader in `applyBodyParsers` runs before the global JSON parser. It keeps the wire bytes as a Buffer because the signature covers them. It accepts only `application/json` (optionally `charset=utf-8`), uncompressed, 1 byte to 64 KiB. An oversized body gets 413 `PAYLOAD_TOO_LARGE`. An empty body, another media type or any `Content-Encoding` (even `identity`) gets 400 `VALIDATION_ERROR`. The reader also rejects a malformed percent-encoded account id with that envelope, because Express would otherwise fail decoding it before any filter runs. After verification the body must be valid UTF-8 JSON and an object, or it gets 400. No 415 code exists in the catalogue.
5. **D5 — Dedupe and conflicts.** The key is `event:<X-ShipDe-Webhook-Id>`, or `sha256:<body hash>` when the carrier sends no id. It is unique per account in the database. A delivery whose key exists with the same body hash gets 200 `DUPLICATE` with the stored event id, so the carrier stops retrying. The same event id with different bytes gets 409 `IDEMPOTENCY_CONFLICT` and nothing is stored. A concurrent insert that loses on the unique key re-reads once and answers the same way. If the winner is gone (its account was deleted in between), it inserts once more, then answers 503 `SERVICE_UNAVAILABLE` (retryable). It never answers 409 without a stored event to compare. A database CHECK ties the key to the event id or hash, so it is never free text.
6. **D6 — Errors and closed accounts.** Every authenticity failure gets the same 401 `WEBHOOK_SIGNATURE_INVALID`: missing or malformed headers, a wrong signature, an expired timestamp, an unknown account or a `REVOKED` account. A malformed event id is input, so it gets 400. A catch-all filter passes canonical payloads through, maps other 4xx to `HTTP_ERROR` and everything else to 503 `SERVICE_UNAVAILABLE` (retryable, so the carrier redelivers), and logs only the exception class name. A missing vault key fails closed with 503.
7. **D7 — Test database.** The HTTP + PostgreSQL spec uses the injected `DATABASE_URL`; only when `GITHUB_ACTIONS` is `true` (CI copies `.env.example`, does not export `DATABASE_URL` and starts its own PostgreSQL on localhost:5433) does it fall back to that runner URL. Anywhere else, `CI=1` included, it fails fast with `[FAIL_CLOSED]` when the URL is missing or unparseable, so it never writes fixtures to a developer database.
8. **D8 — Per-client-IP webhook rate limit (Slice A2a, AC-TRK-01-08).** `CarrierWebhooksModule` imports `AuthModule` to reuse the existing atomic `RateLimitService` Redis Lua path (`consumeAttemptKey`, failing closed when Redis is configured and unusable). `CarrierWebhooksController.receive` checks `checkCarrierWebhookLimit(extractClientIp(req))` before signature verification or any database read, preserving `registerWebhookBodyReader` (D4) and all signed/unsigned semantics below quota. Because no normative spec fixes a separate numeric cap for carrier webhooks, Slice A2a follows the existing public tracking convention of **120 requests per 60 seconds** per client IP across all account IDs (`ratelimit:carrier:webhook:ip:<ip>`). Trusted-proxy resolution comes from Express `app.set('trust proxy', config.TRUST_PROXY_HOPS)` via `extractClientIp`; no account IDs or raw request data enter limiter keys or logs. Exceeding the quota (or failing closed on an unusable Redis client) returns HTTP `429` with canonical `RATE_LIMITED`, `retryable: true`, `Retry-After` header, `Cache-Control: private, no-store`, and `meta.correlation_id`.

## Author boundary and scope

In scope for A1 (merged in PR #760): the receiver route, raw reader, signature check, the `carrier_webhook_events` ledger with an append-only trigger, OpenAPI and generated types, and tests for AC-01 to AC-06. In scope for A2a (this branch, base `23b1fa815`): defensive per-client-IP webhook rate limiting (`AC-TRK-01-08`) using `RateLimitService` from `AuthModule` and `extractClientIp`, `Retry-After` propagation in `CarrierWebhooksErrorFilter`, OpenAPI `429` contract regeneration, causal isolated Nest HTTP coverage, and test limiter injection in the native PostgreSQL ingestion spec. Out of scope: showing and rotating the webhook secret (`AC-TRK-01-07`, deferred to Slice A2b), global limiter or gate changes, carrier-specific callback formats (adapter slices), linking an event to a shipment, canonical status mapping and the unknown-status queue (FEAT-TRK-03), timeline and current state (FEAT-TRK-04), polling and backfill (FEAT-TRK-02), and retention purge.

## Business rules and edge cases

- Nothing is read from the database until the signature verifies, and nothing is written until the body is a JSON object.
- The stored bytes are the bytes on the wire, never a re-serialization. `body_sha256` is the SHA-256 of those bytes.
- The ledger cannot be updated. A trigger rejects any `UPDATE`. Deletion remains for tenant removal (cascade) and a later retention purge.
- A signature made for account A and sent to account B's URL fails, so one shop can never receive another shop's payload.
- Account ids are matched case-insensitively and stored lower-case.

## API, event and data impact

`carrier_webhook_events`: `id`, `merchant_id`, `carrier_account_id`, `dedupe_key`, `provider_event_id`, `body_sha256`, `raw_body` (bytea), `signed_at`, `timestamp_text`, `sender_signature` and `received_at`. New deliveries preserve the exact validated timestamp digits and full sender signature alongside the optional signed event ID. The two new columns are nullable for existing rows. Redeliveries retain the first accepted evidence. A composite foreign key `(merchant_id, carrier_account_id)` references `carrier_accounts`, with cascade delete. It has a unique `(carrier_account_id, dedupe_key)` and an index on `(merchant_id, received_at)`. CHECKs cover the hash format, a body of 1 to 65,536 bytes and the key derivation. `BEFORE UPDATE` raises. The response is `{ data: { event_id, status: ACCEPTED|DUPLICATE, received_at }, meta: { correlation_id } }` with 202 or 200. No event is emitted and no worker runs in A1; FEAT-TRK-03 consumes the ledger.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-TRK-01-01 | A1. A carrier posts a JSON delivery signed with the account's webhook secret, with or without an event id. | 202 ACCEPTED with the event id. One row holds the account's merchant, the exact wire bytes, their SHA-256, the event key, the timestamp text including leading zeroes and the full sender signature. Changing or dropping the signed event id breaks the signature. | unit, signature; integration, HTTP + PostgreSQL |
| AC-TRK-01-02 | A1. The same delivery arrives again, twice concurrently, or with the same event id and different bytes. | A redelivery gets 200 DUPLICATE with the stored event id. Concurrent copies give one 202 and one 200 and one row. Other bytes under the same id get 409 IDEMPOTENCY_CONFLICT and nothing is stored. | unit, service; integration, HTTP + PostgreSQL |
| AC-TRK-01-03 | A1. A forged signature, account A's signature on account B's URL, an unknown or revoked account, or malformed signature headers. | 401 WEBHOOK_SIGNATURE_INVALID with `meta.correlation_id`. Nothing is stored for B. A forged delivery makes no database read. | unit, signature and service; integration, HTTP + PostgreSQL |
| AC-TRK-01-04 | A1. A delivery signed more than 300 seconds before or after server time. | 401 WEBHOOK_SIGNATURE_INVALID and no row. Exactly 300 seconds either way still verifies. | unit, signature; integration, HTTP |
| AC-TRK-01-05 | A1. Over-64 KiB body, gzip encoding, non-JSON media type, a signed non-object or invalid UTF-8 body, or an event id with `:`. | 413 PAYLOAD_TOO_LARGE or 400 VALIDATION_ERROR in the canonical envelope with `meta.correlation_id`. Nothing is stored. | unit, service; integration, HTTP + PostgreSQL |
| AC-TRK-01-06 | A1. A stored delivery is updated directly in the database. | The update fails and the stored bytes are unchanged. | integration, PostgreSQL |
| AC-TRK-01-07 | A2b. The shop owner reveals and rotates the webhook secret after step-up. | The new secret verifies, the old one stops after its overlap window, and the secret never appears in audit or logs. | integration, HTTP + PostgreSQL |
| AC-TRK-01-08 | A2a. A sender floods the route with unsigned requests (across one or more account IDs). | Requests beyond 120/60s per client IP (respecting trusted-proxy settings) get 429 `RATE_LIMITED` with `Retry-After` and `meta.correlation_id`, without running signature verification or a database read; another IP remains independent, and limiter keys/logs exclude account IDs and raw request data. | isolated Nest HTTP + Redis Lua/fail-closed unit coverage |

## UI states

None in A1 or A2a. Slice A2b adds the secret reveal and rotate action to the carrier account screen.

## Slice plan and task breakdown

| Slice | Deliverable and evidence |
|---|---|
| A1 — merged (#760) | Receiver, raw reader, signature, ledger, contract and AC-01 to AC-06. About 570 hand-written production lines including OpenAPI and schema. |
| A2a — this branch (`23b1fa815`) | Defensive per-client-IP webhook rate limit (`120/60s`, atomic `RateLimitService` Redis Lua path via `AuthModule`, `extractClientIp`, canonical 429 `RATE_LIMITED` + `Retry-After`, OpenAPI regeneration, isolated Nest HTTP coverage). AC-TRK-01-08 only. |
| A2b — separate slice | Owner reveal and rotate with step-up, and a `v2` key in the signature header. AC-TRK-01-07. |
| Adapter slices | Each carrier's own callback format and signature maps onto the same ledger. |

- [x] T01 — Record D1 to D6 and the matrix (Slice A1).
- [x] T02 — Write the unit and Supertest specs (Slice A1).
- [x] T03 — Implement A1 and run the unit specs, typecheck and lint.
- [x] T04 — Run the Supertest against an isolated database in the controller gate (PR #760).
- [x] T05 — Slice A2a: record D8, add causal RED/GREEN isolated Nest HTTP rate-limit coverage, wire `RateLimitService` via `AuthModule` + `Retry-After` filter + OpenAPI `429` regeneration, and inject test limiter in `carrier-webhooks.supertest.spec.ts`.

## Constitution check

- [x] The tenant comes from the verified account row, never from the request.
- [x] The secret, account IDs and payload bytes stay out of limiter keys, responses, errors and logs.
- [x] The ledger is append-only in the database.
- [x] Isolated Nest HTTP rate-limit coverage GREEN (AC-TRK-01-08); native PostgreSQL ingestion spec requires an injected isolated `DATABASE_URL` in CI.

## WHERE (key files)

- `apps/api/src/auth/rate-limit.service.ts` — `checkCarrierWebhookLimit` (`120/60s`, key `ratelimit:carrier:webhook:ip:<ip>`, atomic Redis Lua `consumeAttemptKey` with fail-closed semantics).
- `apps/api/src/carrier-webhooks/carrier-webhooks.module.ts` — imports `AuthModule` for production `RateLimitService`.
- `apps/api/src/carrier-webhooks/carrier-webhooks.controller.ts` — public route; runs `checkCarrierWebhookLimit(extractClientIp(req))` before raw-body check, signature verification, or DB lookup.
- `apps/api/src/carrier-webhooks/carrier-webhooks-error.filter.ts` — catch-all canonical filter; sets `Retry-After` header and preserves `cooldown_seconds` on `CanonicalApiException`.
- `apps/api/src/carrier-webhooks/carrier-webhooks-limit.supertest.spec.ts` — isolated Nest HTTP coverage for AC-TRK-01-08 (120/60s across account IDs, spy proving zero `ingest` when limited, IP independence, `trust proxy` on/off, atomic Redis Lua key hygiene and fail-closed, signed/unsigned/raw-parser semantics below quota).
- `apps/api/src/carrier-webhooks/carrier-webhooks.supertest.spec.ts` — native PostgreSQL + HTTP ingestion spec with test `RateLimitService` injection.
- `apps/api/src/carrier-webhooks/webhook-signature.ts:54` — header checks, replay window (`:74`) and constant-time compare (`:76`).
- `apps/api/src/carrier-webhooks/carrier-webhooks.service.ts:56` — verify, then account read, dedupe read (`:76`), insert and the single re-read on a unique violation (`:93`), conflict rule (`:102`).
- `apps/api/src/carrier-webhooks/webhook-body-reader.ts:59` — route-scoped raw reader, registered in `apps/api/src/body-parsers.ts`.
- `apps/api/src/carrier-accounts/carrier-vault.ts:30` — per-account secret derivation.
- `prisma/schema.prisma:1114` and `prisma/migrations/20261206410000_feat_trk_01_carrier_webhook_events/migration.sql` — ledger, CHECKs and append-only trigger.
- `docs/product-spec/contracts/openapi.yaml` and `packages/contracts/src/openapi.ts` — path, `429` `RateLimited` response and generated schemas.

## Verify & RED

AC-TRK-01-01 (Slice A1). RED: with the event id left out of the signed content, the signature spec failed (pass 3, fail 1) because a changed event id still verified. GREEN: pass 4, fail 0.

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-webhooks/webhook-signature.unit.spec.ts src/carrier-webhooks/carrier-webhooks.service.unit.spec.ts
```

Verification-header repair from `7f27e312d86ebe0adee104074f1d2c0f4d7020ca`. The operator approved the single forward migration listed in Allowed paths. The original ledger migration retained its SHA-256 of `68be46d7f1207dd00c4bcdc286f1157ba1dcae9b06911dff207f0f94e522c29f`.

RED: the signature unit regression expected the signed text `001790000000` and received `undefined`. GREEN: the command below passed all 9 tests against isolated PostgreSQL 16 with an injected `DATABASE_URL`. The HTTP test checked the padded timestamp, sender signature, receipt fields and first-delivery evidence after redelivery. A synthetic row inserted before the forward migration retained all original values and had NULL in both new columns afterward.

```sh
cd apps/api
bun test ./src/carrier-webhooks/webhook-signature.unit.spec.ts ./src/carrier-webhooks/carrier-webhooks.service.unit.spec.ts ./src/carrier-webhooks/carrier-webhooks.supertest.spec.ts --timeout 60000
```

AC-TRK-01-08 (Slice A2a, base `23b1fa815`). RED: running `bun test ./src/carrier-webhooks/carrier-webhooks-limit.supertest.spec.ts` before production edits failed all 3 tests (`0 pass, 3 fail`): request #121 from the same IP across account IDs returned `401 WEBHOOK_SIGNATURE_INVALID` instead of `429` (`trust proxy = 1` and `trust proxy = 0`), and the fake Redis `eval` hook recorded `0` calls instead of `1`. GREEN: after adding `RateLimitService.checkCarrierWebhookLimit`, importing `AuthModule` in `CarrierWebhooksModule`, enforcing the limiter in `CarrierWebhooksController.receive`, and forwarding `Retry-After` in `CarrierWebhooksErrorFilter`, all 12 tests across `webhook-signature.unit.spec.ts`, `carrier-webhooks.service.unit.spec.ts`, and `carrier-webhooks-limit.supertest.spec.ts` passed (`12 pass, 0 fail`).

```sh
cd apps/api
bun test ./src/carrier-webhooks/webhook-signature.unit.spec.ts ./src/carrier-webhooks/carrier-webhooks.service.unit.spec.ts ./src/carrier-webhooks/carrier-webhooks-limit.supertest.spec.ts
```

## Verification commands

```sh
node tools/ai-brain/validate-work-item.js --wi FEAT-TRK-01 --file docs/product-spec/work-items/FEAT-TRK-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
bun run contract:check
bun run format:check
bun run lint
bun run typecheck
cd apps/api && bun test ./src/carrier-webhooks/webhook-signature.unit.spec.ts ./src/carrier-webhooks/carrier-webhooks.service.unit.spec.ts ./src/carrier-webhooks/carrier-webhooks-limit.supertest.spec.ts
cd apps/api && bun test ./src/recipient/recipient-limit.unit.spec.ts
cd apps/api && bun test ./src/carrier-webhooks/carrier-webhooks.supertest.spec.ts
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach isolated PostgreSQL Supertest results (`carrier-webhooks.supertest.spec.ts`) from CI / isolated PG gate and the `pnpm ai:check` summary.
- [ ] Codex records an exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds and cleanup in the PR receipt.

## Residual limitations

No carrier can use the route until Slice A2b (`AC-TRK-01-07`) shows the owner the secret and supports rotation, so there is no live carrier traffic yet. The signature format is Ship Dễ's own; GHN, GHTK, J&T and Viettel Post callbacks need adapter slices to verify their formats. Events are not yet linked to shipments or mapped to canonical status. Deleting an account or shop cascades to its ledger rows, and the retention policy for raw payloads is not set yet. Native PostgreSQL execution of `carrier-webhooks.supertest.spec.ts` requires an injected isolated `DATABASE_URL` (CI / isolated PG gate, D7).
