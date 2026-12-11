# FEAT-TRK-01 — Accept carrier status webhooks only when signed, keep them as received and never twice

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-TRK-01` |
| Feature ID | `FEAT-TRK-01` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 64, S05, Tracking, recipient and exceptions |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). A1 also uses the merged `FEAT-CAR-02` carrier account rows and `CarrierVault`. It does not depend on shipments (`FEAT-SHP-*`) or canonical mapping (`FEAT-TRK-03`). |
| Assigned author | Codex (Slice C, operator-assigned local implementation); Codex (Slice B handover from AGY02); `GEMINI` (Slices A2a, A2b API); `CLAUDE` (Slice A1) |
| Difficulty | `L4` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. The route is public. A forged or replayed delivery could later move a shipment's state or a COD outcome, and a lost or rewritten delivery removes the evidence a claim needs. |
| Allowed paths | Slice C scope is listed below. Slice B: `apps/web/src/app/settings/carriers/page.tsx`, `apps/web/src/features/carriers/accounts/CarrierAccountsPanel.tsx`, `apps/web/src/features/carriers/webhook-secret/**`, `apps/web/src/tests/carrier-webhook-secret.test.ts`, `apps/web/e2e/carrier-webhook-secret.interactions.spec.ts`, this Work Item and its trace/register rows. Prior slices: `apps/api/src/carrier-webhooks/**`, `apps/api/src/auth/rate-limit.service.ts`, `apps/api/test-manifest/360-carrier-webhooks.txt`, `apps/api/src/carrier-accounts/carrier-vault.ts` (webhook secret derivation), `apps/api/src/carrier-accounts/carrier-vault.unit.spec.ts`, `apps/api/src/body-parsers.ts`, `apps/api/src/app.module.ts`, `apps/api/package.json`, `prisma/schema.prisma`, `prisma/migrations/20261206410000_feat_trk_01_carrier_webhook_events/**`, `prisma/migrations/20261206411000_feat_trk_01_webhook_verification_headers/migration.sql`, `prisma/migrations/20261207005000_feat_trk_01_webhook_secret_rotation/migration.sql`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and its traceability row. |
| Reviewer | Independent high-tier cross-family reviewer of the exact Slice C head |
| Branch | `fix/feat-trk-01-webhook-processor-0912` |
| Pull Request | Slice B owner UI [#1184](https://github.com/vinh05092001/shipde-platform/pull/1184) merged at `0dd6f26cbca1274445c083d463445d86dafe90d0`. Slice A2b API #1160 merged at `e0f78d68024393c7e7deeb210787b243b79ec2cf`. |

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
9. **D9 — Versioned vault-derived webhook secrets without plaintext storage (Slice A2b, AC-TRK-01-07).** `CarrierVault.webhookSecret(accountId, version = 1)` derives 32-byte keys deterministically via `HMAC-SHA256(CARRIER_VAULT_KEY, ['webhook', accountId.toLowerCase(), 'v<version>'])`. Default `version = 1` preserves A1/A2a verification byte-for-byte. Plaintext or encrypted webhook secret material is never stored in PostgreSQL; only metadata (`webhook_secret_version` default `1`, `webhook_secret_previous_version`, `webhook_secret_previous_expires_at`, `webhook_secret_rotated_at`) is persisted on `carrier_accounts`, guarded by DB CHECK constraints. Inbound `X-ShipDe-Webhook-Signature` accepts `v<positive int>=<64 lowercase hex>` covering `v<version>:<timestamp>:<event id or empty>:<raw body>`. Cryptographic verification still runs BEFORE any DB lookup, so forged deliveries (including forged `v2`) cost zero queries. After verification and JSON-object validation, `CarrierWebhooksService` checks the account row: the current version is accepted, and the single immediate previous version is accepted only while server time `nowMs < webhook_secret_previous_expires_at` (so backdating `X-ShipDe-Webhook-Timestamp` cannot extend an expired key). `carrier_webhook_events.sender_signature` is widened additively from `VARCHAR(67)` to `VARCHAR(76)` to support multi-digit versions (`v10=`+).
10. **D10 — Merchant-scoped owner reveal and atomic idempotent rotation with bounded overlap (Slice A2b, AC-TRK-01-07).** `POST /api/v1/carrier-accounts/{id}/webhook-secret/reveal` and `POST /api/v1/carrier-accounts/{id}/webhook-secret/rotate` enforce `RbacSeedGuard`, `SessionGuard`, `PermissionsGuard(iam:connect_observe_token)`, plus live in-transaction `lockAndAuthorizeActor`, `assertLiveSession` (including inactivity), built-in shop `OWNER` check (`role === 'OWNER' && !customRoleId`), and `isMfaAssuranceFresh`. Cross-merchant and unknown IDs audit `carrier.webhook_secret.*.denied` in the caller's tenant without foreign account IDs and return `404 CARRIER_ACCOUNT_NOT_FOUND`. `REVOKED` and `DRAFT` accounts return `409 CARRIER_ACCOUNT_STATE_CONFLICT`. `rotate` requires `Idempotency-Key` (16–128 printable ASCII) and accepts optional `overlap_seconds` (`0` to `86400`, default `3600`; `0` sets `previous_version = null` for immediate cutoff). Under `FOR UPDATE` on `carrier_accounts`, rotation atomically updates version/overlap metadata, writes a metadata-only receipt in `carrier_webhook_secret_rotations` (`UNIQUE(merchant_id, key_hash)`), and writes a redacted `audit_logs` row using non-sensitive key names (`version`, `previous_version`, `previous_expires_at`, `overlap_seconds`). Retrying the same `Idempotency-Key` + request replays the committed metadata without advancing version or extending `previous_expires_at`; a different body or account returns `409 IDEMPOTENCY_CONFLICT`; replaying a key superseded by a newer rotation returns `409 CARRIER_ACCOUNT_STATE_CONFLICT` so retired secrets are never re-exposed. Both routes respond with `Cache-Control: private, no-store`, `Pragma: no-cache`, and no `ETag`; no secret material ever enters logs, errors, audit rows, or list/read models (`GET /api/v1/carrier-accounts`).
11. **D11 — Route-scoped secret command body parser (Slice A2b).** `registerWebhookSecretBodyParser` runs before the global JSON parser: rewrites undecodable `:id` to `invalid` so auth guards still execute first, rejects bodies over 4 KiB immediately with canonical `413 PAYLOAD_TOO_LARGE` (`Cache-Control: private, no-store`), and records encoding/media-type/JSON/unexpected-body errors for the service to answer `400 VALIDATION_ERROR` only after live owner and fresh-MFA checks.

## Author boundary and scope

In scope for A1 (merged in PR #760): the receiver route, raw reader, signature check, the `carrier_webhook_events` ledger with an append-only trigger, OpenAPI and generated types, and tests for AC-01 to AC-06. In scope for A2a (`387126446`): defensive per-client-IP webhook rate limiting (`AC-TRK-01-08`) using `RateLimitService` from `AuthModule` and `extractClientIp`, `Retry-After` propagation in `CarrierWebhooksErrorFilter`, OpenAPI `429` contract regeneration, causal isolated Nest HTTP coverage, and test limiter injection in the native PostgreSQL ingestion spec. In scope for A2b API (this branch, stacked on `387126446`): `AC-TRK-01-07` API only — versioned `CarrierVault.webhookSecret`, versioned signature & bounded overlap verification in `CarrierWebhooksService`, additive Prisma migration (`carrier_accounts` metadata + `carrier_webhook_secret_rotations` receipts + `sender_signature` widening), merchant-scoped owner reveal/rotate endpoints with fresh MFA, `Cache-Control: private, no-store`, audit/log/read-model redaction, OpenAPI regeneration, and causal unit + isolated Nest HTTP + PG integration coverage. Out of scope: web Slice B UI (deferred to a later writer), global limiter or gate changes, carrier-specific callback formats (adapter slices), linking an event to a shipment, canonical status mapping and the unknown-status queue (FEAT-TRK-03), timeline and current state (FEAT-TRK-04), polling and backfill (FEAT-TRK-02), and retention purge.

## Business rules and edge cases

- Nothing is read from the database until the signature verifies, and nothing is written until the body is a JSON object.
- The stored bytes are the bytes on the wire, never a re-serialization. `body_sha256` is the SHA-256 of those bytes.
- The ledger cannot be updated. A trigger rejects any `UPDATE`. Deletion remains for tenant removal (cascade) and a later retention purge.
- A signature made for account A and sent to account B's URL fails, so one shop can never receive another shop's payload.
- Account ids are matched case-insensitively and stored lower-case.

## API, event and data impact

`carrier_webhook_events`: `id`, `merchant_id`, `carrier_account_id`, `dedupe_key`, `provider_event_id`, `body_sha256`, `raw_body` (bytea), `signed_at`, `timestamp_text`, `sender_signature` (`VARCHAR(76)` after Slice A2b) and `received_at`. New deliveries preserve the exact validated timestamp digits and full sender signature alongside the optional signed event ID. The two new columns are nullable for existing rows. Redeliveries retain the first accepted evidence. A composite foreign key `(merchant_id, carrier_account_id)` references `carrier_accounts`, with cascade delete. It has a unique `(carrier_account_id, dedupe_key)` and an index on `(merchant_id, received_at)`. CHECKs cover the hash format, a body of 1 to 65,536 bytes and the key derivation. `BEFORE UPDATE` raises. The response is `{ data: { event_id, status: ACCEPTED|DUPLICATE, received_at }, meta: { correlation_id } }` with 202 or 200.

Slice A2b adds metadata-only webhook secret columns to `carrier_accounts` (`webhook_secret_version` default `1`, `webhook_secret_previous_version`, `webhook_secret_previous_expires_at`, `webhook_secret_rotated_at`) with CHECK invariants, plus `carrier_webhook_secret_rotations` (`id`, `merchant_id`, `carrier_account_id`, `key_hash`, `fingerprint`, `version`, `previous_version`, `previous_expires_at`, `rotated_at`; `UNIQUE(merchant_id, key_hash)`, composite FK cascade to `carrier_accounts`, and CHECK invariants). No secret bytes are stored. Two new owner-only routes (`POST /api/v1/carrier-accounts/{id}/webhook-secret/reveal` and `POST /api/v1/carrier-accounts/{id}/webhook-secret/rotate`) return `CarrierWebhookSecretResponse` with `Cache-Control: private, no-store` and no ETag. No event is emitted and no worker runs; FEAT-TRK-03 consumes the ledger.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-TRK-01-01 | A1. A carrier posts a JSON delivery signed with the account's webhook secret, with or without an event id. | 202 ACCEPTED with the event id. One row holds the account's merchant, the exact wire bytes, their SHA-256, the event key, the timestamp text including leading zeroes and the full sender signature. Changing or dropping the signed event id breaks the signature. | unit, signature; integration, HTTP + PostgreSQL |
| AC-TRK-01-02 | A1. The same delivery arrives again, twice concurrently, or with the same event id and different bytes. | A redelivery gets 200 DUPLICATE with the stored event id. Concurrent copies give one 202 and one 200 and one row. Other bytes under the same id get 409 IDEMPOTENCY_CONFLICT and nothing is stored. | unit, service; integration, HTTP + PostgreSQL |
| AC-TRK-01-03 | A1. A forged signature, account A's signature on account B's URL, an unknown or revoked account, or malformed signature headers. | 401 WEBHOOK_SIGNATURE_INVALID with `meta.correlation_id`. Nothing is stored for B. A forged delivery makes no database read. | unit, signature and service; integration, HTTP + PostgreSQL |
| AC-TRK-01-04 | A1. A delivery signed more than 300 seconds before or after server time. | 401 WEBHOOK_SIGNATURE_INVALID and no row. Exactly 300 seconds either way still verifies. | unit, signature; integration, HTTP |
| AC-TRK-01-05 | A1. Over-64 KiB body, gzip encoding, non-JSON media type, a signed non-object or invalid UTF-8 body, or an event id with `:`. | 413 PAYLOAD_TOO_LARGE or 400 VALIDATION_ERROR in the canonical envelope with `meta.correlation_id`. Nothing is stored. | unit, service; integration, HTTP + PostgreSQL |
| AC-TRK-01-06 | A1. A stored delivery is updated directly in the database. | The update fails and the stored bytes are unchanged. | integration, PostgreSQL |
| AC-TRK-01-07 | The shop owner reveals and rotates the webhook secret after step-up from carrier settings. | Non-owners and missing/stale MFA get 403 at both operations; cross-merchant access gets 404 without leaking foreign IDs; reveal/rotate return `Cache-Control: private, no-store`; new `v2` verifies, previous `v1` verifies only during bounded overlap and is denied after expiry; concurrent/retried rotations preserve original expiry; no secret appears in audit, logs, errors, DB or list/read models. | A2b API #1160 has vault, signature, service and isolated Nest HTTP tests. The isolated PostgreSQL receipt is outstanding. [Slice B owner UI evidence](#slice-b-owner-ui-ac-trk-01-07) from #1184 covers reveal and confirmed rotation with web unit tests and synthetic browser responses. |
| AC-TRK-01-08 | A2a. A sender floods the route with unsigned requests (across one or more account IDs). | Requests beyond 120/60s per client IP (respecting trusted-proxy settings) get 429 `RATE_LIMITED` with `Retry-After` and `meta.correlation_id`, without running signature verification or a database read; another IP remains independent, and limiter keys/logs exclude account IDs and raw request data. | isolated Nest HTTP + Redis Lua/fail-closed unit coverage |

## UI states

None in A1, A2a or A2b API. Web Slice B adds the secret reveal and rotate controls to the carrier account screen.

### Slice B design plan

1. Manage the selected carrier account from its row in SCR-CAR-01 as the live built-in shop owner.
2. Keep the account visible in one responsive dialog with a separate rotation confirmation.
3. Reuse the carrier dialog focus trap, theme tokens, status surfaces and monospace version labels.
4. Cover owner loading/denial, masked entry, explicit reveal, bounded overlap, masked success, uncertain retry and fresh-MFA sign-in.
5. Name the Vietnamese controls for reveal, hide, copy, clear, rotate, retry and close.

## Slice plan and task breakdown

| Slice | Deliverable and evidence |
|---|---|
| A1 — merged (#760) | Receiver, raw reader, signature, ledger, contract and AC-01 to AC-06. About 570 hand-written production lines including OpenAPI and schema. |
| A2a — stacked base (`387126446`) | Defensive per-client-IP webhook rate limit (`120/60s`, atomic `RateLimitService` Redis Lua path via `AuthModule`, `extractClientIp`, canonical 429 `RATE_LIMITED` + `Retry-After`, OpenAPI regeneration, isolated Nest HTTP coverage). AC-TRK-01-08 only. |
| A2b API — merged (#1160) | Merchant-scoped owner reveal/rotate with fresh MFA, versioned vault derivation (`v1`/`v2`+), explicit bounded overlap metadata + atomic idempotent receipts, audit/log/read-model redaction, OpenAPI regeneration, and causal tests. AC-TRK-01-07 API only. |
| Slice B — merged (#1184) | Carrier account UI controls for webhook secret reveal and rotation. |
| Adapter slices | Each carrier's own callback format and signature maps onto the same ledger. |

- [x] T01 — Record D1 to D6 and the matrix (Slice A1).
- [x] T02 — Write the unit and Supertest specs (Slice A1).
- [x] T03 — Implement A1 and run the unit specs, typecheck and lint.
- [x] T04 — Run the Supertest against an isolated database in the controller gate (PR #760).
- [x] T05 — Slice A2a: record D8, add causal RED/GREEN isolated Nest HTTP rate-limit coverage, wire `RateLimitService` via `AuthModule` + `Retry-After` filter + OpenAPI `429` regeneration, and inject test limiter in `carrier-webhooks.supertest.spec.ts`.
- [x] T06 — Slice A2b API: record D9–D11, add causal RED/GREEN unit and isolated Nest HTTP tests, add metadata-only Prisma migration, implement versioned vault/signature/overlap verification and merchant-scoped owner reveal/rotate with fresh MFA and atomic idempotent receipts, regenerate OpenAPI contracts, and add PG AC-TRK-01-07 subtest.

- [x] T07 — Slice B (AC-TRK-01-07). Bind reveal and confirmed rotation to the active session, shop and account. Keep secrets in dialog memory and retry an uncertain command only with its original input and key.

## Constitution check

- [x] The tenant comes from the verified account row (webhooks) and live session `merchantId` (reveal/rotate), never from the request.
- [x] The secret, account IDs and payload bytes stay out of limiter keys, DB tables, audit logs, list/read models, errors and logs.
- [x] The ledger is append-only in the database.
- [x] Unit and isolated Nest HTTP coverage GREEN for AC-TRK-01-07 and AC-TRK-01-08; native PostgreSQL execution of `carrier-webhooks.supertest.spec.ts` requires an injected isolated `DATABASE_URL` in CI.

## WHERE (key files)

- `apps/api/src/carrier-accounts/carrier-vault.ts:35` — versioned per-account webhook secret derivation (`webhookSecret(accountId, version = 1)`), never stored or logged.
- `apps/api/src/carrier-webhooks/webhook-signature.ts:62` — versioned signature format (`v<n>=<64 hex>`), replay window and constant-time compare.
- `apps/api/src/carrier-webhooks/carrier-webhooks.service.ts:51` — `isKeyVersionAccepted` bounded overlap check, verify before DB read, dedupe insert and conflict rule.
- `apps/api/src/carrier-webhooks/carrier-webhook-secret.controller.ts:36` — merchant-scoped owner `POST /api/v1/carrier-accounts/:id/webhook-secret/{reveal,rotate}` with `RbacSeedGuard`, `SessionGuard`, `PermissionsGuard`, `CarrierAccountsExceptionFilter`, and `Cache-Control: private, no-store` (no ETag).
- `apps/api/src/carrier-webhooks/carrier-webhook-secret.service.ts:81` — live owner + fresh MFA enforcement, `FOR SHARE`/`FOR UPDATE` locking, bounded overlap (`0..86400s`), atomic idempotency receipts and redacted audit rows.
- `apps/api/src/carrier-webhooks/webhook-secret-body-parser.ts` & `webhook-secret-input.ts` — route-scoped 4 KiB body parser, undecodable `:id` rewrite, and strict input validation.
- `apps/api/src/auth/rate-limit.service.ts` — `checkCarrierWebhookLimit` (`120/60s`, key `ratelimit:carrier:webhook:ip:<ip>`, atomic Redis Lua `consumeAttemptKey` with fail-closed semantics).
- `apps/api/src/carrier-webhooks/carrier-webhooks.module.ts` — imports `AuthModule`, `PrismaModule`, `RbacModule`, `SessionModule` and wires both webhook ingestion and webhook secret controllers/services.
- `apps/api/src/carrier-webhooks/carrier-webhooks.controller.ts` & `carrier-webhooks-error.filter.ts` — public webhook receiver, per-IP rate limit before verify/DB, canonical error envelope and `Retry-After`.
- `apps/api/src/carrier-webhooks/webhook-body-reader.ts` & `apps/api/src/body-parsers.ts` — route-scoped raw reader and webhook secret body parser registration.
- `apps/api/src/carrier-webhooks/carrier-webhook-secret.supertest.spec.ts` — isolated Nest HTTP coverage for AC-TRK-01-07 (step-up refusal, cross-merchant denial, reveal/rotate overlap and expiry, concurrency/idempotency, atomic rollback, audit/log/list redaction, body parser hardening).
- `apps/api/src/carrier-webhooks/carrier-webhooks-limit.supertest.spec.ts` — isolated Nest HTTP coverage for AC-TRK-01-08.
- `apps/api/src/carrier-webhooks/carrier-webhooks.supertest.spec.ts` — native PostgreSQL + HTTP ingestion & AC-TRK-01-07 integration spec.
- `prisma/schema.prisma` & `prisma/migrations/20261207005000_feat_trk_01_webhook_secret_rotation/migration.sql` — metadata-only columns/CHECKs on `carrier_accounts`, `carrier_webhook_secret_rotations` receipts, and `sender_signature` widening (`VARCHAR(76)`).
- `docs/product-spec/contracts/openapi.yaml` and `packages/contracts/src/openapi.ts` — versioned webhook signature header, `revealCarrierWebhookSecret`, `rotateCarrierWebhookSecret`, and generated schemas.

### Carrier settings dialog follow-up

The production Next.js route at `/settings/carriers` passed 2/2 Chromium cases at 1440x900 and 390x844. Ten masked screenshots cover the opening dialog, immediate cutoff, confirmation, masked success and MFA recovery. Local UI audit passed with zero violations, and all nine focused Chromium interaction cases passed, including Axe. The preview uses a matching loopback URL for `NEXT_PUBLIC_API_URL` at build time and `TRK01_PREVIEW_ORIGIN` at test time. Set `TRK01_SHOTS` to a dedicated output directory and run the carrier webhook-secret Playwright spec with `--grep 'production masked states' --workers=1`. Only synthetic fixtures are used in the local proofs.

## Verify & RED

### Slice B owner UI, AC-TRK-01-07

The handover preserved all ten web files from AGY02's draft at `1414a42b91bdf89406b3f521adb510be15412616`. The local delivery uses main at `874f2a9a00894b32343f46e1915c8e7330da8c6f`, including the merged A2b API. Only the web consumer and its delivery records changed.

Before repair, the client accepted a missing active shop, an account without shop scope and a two-hour receipt for a confirmed one-hour overlap. The focused regressions now reject all three. The existing sign-in page handles fresh-MFA escalation.

Closing the dialog, changing scope or reloading drops the response and any revealed signing secret. Before sending a rotation, the browser saves its account ID, overlap, idempotency key and client-generated lookup ID in same-tab session storage. A one-way fingerprint binds the request to the active bearer and shop. Recovery requires an explicit retry for that account with the original command and the API's fresh-MFA check. A sign-out or new session ends this recovery path. If the browser cannot safely save the command, the rotation stays unsent.

| Check | Evidence |
|---|---|
| Web unit | From `apps/web`, `bun test ./src/tests/carrier-webhook-secret.test.ts` passed 9 tests covering live owner scope, eligibility, strict receipts, overlap and command transport. |
| UI audit | `bun C:/ShipDeWorker/npm/ui-audit.mjs .` passed with zero style guard violations. |
| Serial Chromium | `playwright test -c playwright.interactions.config.ts carrier-webhook-secret.interactions.spec.ts --workers=1` passed 7 tests. Coverage includes explicit reveal/copy/clear, keyboard focus, axe, masking, immutable replay, session replacement, 403/MFA, 404 and 409. |
| Contract and build | `bun run contract:check` found zero drift across 285 endpoints. The production Next build and TypeScript check passed. |
| Production screenshots | Two Chromium runs against local `next start` passed at 1440×900 and 390×844. Both reached the existing login MFA challenge after denial. All eight PNGs in `shipde-ops/shots/20261206-trk01b-handoff/` show the DEMO account in masked, confirm, masked success or MFA states. The confirmation button fits fully at both widths. |
| Browser evidence boundary | Both command endpoints were intercepted with synthetic responses in Chromium. API authorization, persistence and audit evidence belongs to A2b. |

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

AC-TRK-01-07 (Slice A2b API, stacked on `387126446`). RED: before production edits, running `bun test ./src/carrier-accounts/carrier-vault.unit.spec.ts ./src/carrier-webhooks/webhook-signature.unit.spec.ts ./src/carrier-webhooks/carrier-webhooks.service.unit.spec.ts ./src/carrier-webhooks/carrier-webhook-secret.supertest.spec.ts` failed all 4 new AC-TRK-01-07 tests (`9 pass, 4 fail`): `CarrierVault.webhookSecret` lacked version/UUID-case support, `verifyDelivery` and `CarrierWebhooksService` rejected `v2=` with `401 WEBHOOK_SIGNATURE_INVALID`, and `POST /api/v1/carrier-accounts/:id/webhook-secret/reveal` returned `404` instead of `403` on missing MFA. GREEN: after adding the additive Prisma migration, versioned `CarrierVault.webhookSecret`, versioned signature/overlap verification, route-scoped body parser, and `CarrierWebhookSecretController`/`CarrierWebhookSecretService`, all 17 tests across all 5 unit and isolated Nest HTTP files passed (`17 pass, 0 fail`).

```sh
cd apps/api
bun test ./src/carrier-accounts/carrier-vault.unit.spec.ts ./src/carrier-webhooks/webhook-signature.unit.spec.ts ./src/carrier-webhooks/carrier-webhooks.service.unit.spec.ts ./src/carrier-webhooks/carrier-webhooks-limit.supertest.spec.ts ./src/carrier-webhooks/carrier-webhook-secret.supertest.spec.ts
```

## Verification commands

```sh
node tools/ai-brain/validate-work-item.js --wi FEAT-TRK-01 --file docs/product-spec/work-items/FEAT-TRK-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
bun run db:generate
bun run contract:check
bun run format:check
bun run lint
bun run typecheck
bun run security:secrets
node scripts/ai/check-no-hardcode.mjs
cd apps/api && bun test ./src/carrier-accounts/carrier-vault.unit.spec.ts ./src/carrier-webhooks/webhook-signature.unit.spec.ts ./src/carrier-webhooks/carrier-webhooks.service.unit.spec.ts ./src/carrier-webhooks/carrier-webhooks-limit.supertest.spec.ts ./src/carrier-webhooks/carrier-webhook-secret.supertest.spec.ts
cd apps/api && bun test ./src/carrier-webhooks/carrier-webhooks.supertest.spec.ts
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach isolated PostgreSQL Supertest results (`carrier-webhooks.supertest.spec.ts`) from CI / isolated PG gate and the `pnpm ai:check` summary.
- [ ] Independent cross-family reviewer records an exact-head verdict.
- [ ] Record READY-to-merge time, repair rounds and cleanup in the PR receipt.

## Slice B residual limitations at handoff

Slice B uses the merged A2b endpoints. Browser acceptance uses synthetic API responses. The signature format is Ship Dễ's own; GHN, GHTK, J&T and Viettel Post callbacks need adapter slices to verify their formats. Events are not yet linked to shipments or mapped to canonical status. Deleting an account or shop cascades to its ledger and rotation receipt rows, and the retention policy for raw payloads is not set yet. Native PostgreSQL execution of `carrier-webhooks.supertest.spec.ts` (including the new AC-TRK-01-07 PG subtest and forward migration check) requires an injected isolated `DATABASE_URL` in CI / isolated PG gate (D7).

## Slice C — Process stored carrier deliveries

The 09/12 architecture review found that accepted deliveries stopped at the inbox. This slice connects signed receipts to UC-TRK-01 and BR-TRK-01/02 using FEAT-TRK-03 mapping versions and the FEAT-TRK-02 scan writer. The operator authorized local implementation on merged checkout `39bf9466f`, based on main `0c9bf4501`.

**Allowed paths** include `apps/api/src/carrier-webhooks/**`, `apps/api/src/tracking-poll/{apply-scans,tracking-poller}.ts`, `apps/api/src/app.module.ts`, `apps/api/test-manifest/360-carrier-webhooks.txt`, `prisma/schema.prisma`, `prisma/migrations/20261209500000_feat_trk_01_webhook_processing/migration.sql`, `packages/config/src/index.ts`, `.env.example`, `infra/prod/README.md`, this Work Item and its register, catalog and traceability rows. The WIP edit to `apps/api/src/auth/rate-limit.service.ts` is restored to main.

### Decisions

12. **D12 — Claim and retry.** Old and new receipts default to PENDING. Each API replica ticks every two seconds, claims one due receipt at a time with `FOR UPDATE SKIP LOCKED` and stops admitting work after 100 receipts or five seconds. A 60-second lease recovers abandoned work. A token check under row lock fences both success and failure writes. Transient database failures and missing waybills retry from 30 seconds with exponential backoff capped at one hour. The eighth failed attempt is terminal. Only fixed reason codes reach the receipt.
13. **D13 — Carrier input and ownership.** Use the account and merchant on the verified receipt. Match the waybill under both IDs and the carrier code. GHN uses `OrderCode/Status/Time`. GHTK uses `label_id/status_id/action_time`, with explicit offsets or Vietnam local time for unzoned SQL-format timestamps. These are fixture-tested adapters behind the existing signed JSON route. J&T and Viettel Post produce `NO_PAYLOAD_ADAPTER`. A missing mapping produces the poller's unmapped-queue entry and a terminal UNMAPPED receipt. Malformed input ends with INVALID_PAYLOAD.
14. **D14 — Apply and order.** Both channels use the mapping version at occurrence time, the same unique shipment/scan key and the same unmapped queue. Under a shipment lock the webhook projects the latest event by occurrence, receipt and ID, even if polling already stored the scan. Status changes bump the shipment version and record the first delivery timestamp. The receipt outcome and event writes commit together. The poller retains FEAT-TRK-02 scheduling and ledger-only writes.
15. **D15 — Expire original bytes.** The worker nulls terminal receipt bodies in batches of up to 100 after `CARRIER_WEBHOOK_RETENTION_DAYS` (1–3650, default 30) from completion. Signed receipt metadata, the hash and unique key remain immutable, so a later replay still returns its original receipt or a hash conflict. Per-account rate budgeting is deferred to a separate change. #1400 owns rate-limit changes.

### Acceptance criteria

| ID | Scenario | Observable outcome | Evidence |
|---|---|---|---|
| AC-TRK-01-09 | Two workers encounter a locked receipt and concurrent deliveries | The other due receipt proceeds, the released receipt is applied once and duplicate scans retain one event. | PostgreSQL HTTP processor spec |
| AC-TRK-01-10 | Poll first, then deliver a duplicate scan, a newer status and an older callback | Both channels use the same mapping and scan identity. The recorded shipment reflects the latest occurrence and only real changes increase its version. | Parser/mapping unit and PostgreSQL HTTP processor specs |
| AC-TRK-01-11 | Unsupported carrier, invalid body, unknown status, foreign waybill or interrupted write | The worker records a code, rolls back partial event writes and retries eligible failures with capped attempts. | Policy unit and PostgreSQL HTTP processor specs |
| AC-TRK-01-12 | A completed receipt exceeds configured retention | The worker clears its bytes, keeps recent bodies and still distinguishes a replay from conflicting bytes. | PostgreSQL HTTP processor spec |

### Verification

The initial parser regression run against the WIP produced two failures and one pass. The WIP rejected a GHTK local timestamp and accepted a numeric GHN status. The corrected readers pass both cases. The acceptance commands are in `apps/api/test-manifest/360-carrier-webhooks.txt` and the polling regressions in `apps/api/test-manifest/740-tracking-poll.txt`.

| Local check | Result |
|---|---|
| `bunx prisma generate` and `bunx prisma migrate deploy` against an isolated PostgreSQL 16 instance | Passed. A separate application of the forward migration to a populated legacy inbox preserved the body and made the receipt immediately due with zero attempts. |
| `bun test ./src/carrier-webhooks/webhook-processing.unit.spec.ts` and `webhook-processing.supertest.spec.ts` from `apps/api` | 4 unit tests and 1 signed HTTP/PostgreSQL test passed. The database test also forces a status write to fail after event insertion and verifies rollback, retry, and one committed event. |
| Existing webhook and tracking-poll suites | 17 vault/receiver/secret tests, 1 PostgreSQL ingestion suite, all 32 polling unit tests and 6 PostgreSQL polling tests passed. Carrier calls used fixtures. |
| Both API `tsgo --noEmit` projects, API `oxlint`, `bun scripts/verify-formatting.ts`, `python docs/product-spec/scripts/validate_docs.py` and strict Work Item validation | Passed. |
| `git diff --check` and `bun scripts/verify-secrets.ts` | Passed. The native scanner reported zero findings. |

### D16 (2026-12-11) — Native GHN status callback

The generic endpoint still requires the per-delivery Ship Dễ HMAC. GHN's [Order Status Callback](https://developer.ghn.vn/en/docs/webhook/callback-order-status) supports configurable custom headers but documents no native request signing. Register `POST /api/v1/carrier-webhooks/ghn/{account_id}` as a narrowly scoped public-route exception, only over TLS. In GHN's Order configuration select `create` and `switch_status` and configure `Authorization: Bearer v<key_version>.<lowercase hex>`. The Owner can use the existing fresh-MFA reveal/rotation flow; locally derive the header's hex from HMAC-SHA256 with the **decoded 32-byte revealed signing key** and the exact UTF-8 message `shipde:ghn:native-status-callback:v1`. Do not paste the revealed signing key into GHN, put credentials in URLs, or enable credential/header capture at the edge. Treat the derived value as a password. GHN caches configuration for about 15 minutes, so plan rotation with the existing bounded overlap and verify after propagation. Use separate test and live accounts.

The receiver checks the bearer in constant time before reading tenant data, then verifies current/overlap version, active GHN account and matching numeric `ShopID`. It reuses the 64 KiB reader, per-IP rate limit, original-byte inbox, retention and shipment-scoped processing. It stores neither the bearer nor a claimed provider signature; signature fields (including signing time) are null. A namespaced identity hashes GHN OrderCode, Type and Time; unchanged retries get the same receipt, different bytes for the same identity retain D5's conflict. The provider bearer establishes possession, not per-body cryptographic provenance; never accept it on the generic signed endpoint. No application IP allowlist is assumed because the vendor does not publish one in the callback contract; use confirmed ranges at the trusted ingress only if GHN supplies them.

Rollout: confirm the custom header arrives through the actual GHN staging portal and ingress without credential capture, then verify acceptance, redelivery, key overlap and shipment projection with a synthetic shipment before making a production readiness claim. The existing GHN poller is unchanged. It can backfill mapped timeline scans when the proper detail endpoint, active account, vault credentials and TRACKING_POLL evidence are present; it does not substitute for the webhook's shipment state projection.

### D17 (2026-12-11) — Guided GHN setup after fresh MFA

In SCR-CAR-01, an explicit successful fresh-MFA reveal on a GHN account unlocks a callback setup card; rotation alone does not. Use the configured public HTTPS API base. Derive the GHN-only bearer in Web Crypto from the revealed hex key, keep it in dialog memory, and keep the URL and bearer out of the rendered values until the owner opens technical details and chooses to show them. Copy is explicit; the clipboard is managed by the owner, not cleared by the dialog. Closing, clearing the reveal, changing scope, or starting rotation drops the card. There is no additional request, persistence or logging. Verify provider setup and ingress separately before enabling live callbacks.

### Native GHTK callback (2026-12-11)

Register `POST /api/v1/carrier-webhooks/ghtk/{account_id}?hash=v<key_version>.<hex>` over HTTPS for an ACTIVE GHTK account. Derive the lowercase hex using HMAC-SHA256 from the decoded 32-byte key revealed through the existing owner/fresh-MFA flow, with UTF-8 message `shipde:ghtk:native-status-callback:v1`. Never give the carrier the general signing key. Take the established current/previous-key overlap into account during registration/rotation.

The [carrier contract](https://api.ghtk.vn/docs/submit-order/webhook/) supplies no per-request signature. The bearer query prevents uncredentialed intake but does not bind body integrity. Both UTF-8 wire forms are stored unchanged, without capturing the query or inventing signature metadata. The inbox identity is the waybill, status and scan instant; exact retries and newly accepted scans receive 200. Other bytes for the same identity retain the D5 409 rule.

**Production enablement gate:** before registering any real callback URL, use a disposable credential to verify that CDN, WAF, ingress (including default Nginx access/error logging), traces and reporting do not retain the query. Disable/redact query capture at every hop, including failed requests, or use a separately configured scrubbed ingress. The application removes the query from the request after extraction; it cannot remove upstream copies. Never copy the registered URL into tickets, screenshots, or logs. No production configuration is enabled by this change.
