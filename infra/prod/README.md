# Portable Edge Routing and Verification Harness

This directory defines the portable Caddy v2.11.9 edge routing policy (`infra/prod/Caddyfile`) and its synthetic loopback verification harness (`infra/prod/verify-edge.mjs`) for `GOAL-PRODUCTION-READINESS-1`.

For an operator-approved public host binding, follow the [Phase 4 TLS and CDN runbook](phase-4-tls-cdn.md).

> **Verification scope boundary:** Running the native Caddy v2.11.9 loopback fixture on Windows proves host/path routing, static vs. private cache policy, upstream isolation, spoofed proxy-header stripping (`Forwarded`, `CF-Connecting-IP`), the single `X-Real-IP` / `X-Forwarded-For` overwrite, and `/health/ready` failover/recovery against synthetic HTTP responders only. It does **not** prove OCI container images, container startup, dependency-backed readiness, TLS termination, CDN behavior, or production traffic.

## Prepaid plan renewal

Set `BILLING_BANK_BIN`, `BILLING_BANK_ACCOUNT_NO` and `BILLING_BANK_ACCOUNT_NAME` to the platform receiving account on every API instance. Set `SEPAY_WEBHOOK_API_KEY` through the secret store. Configure SePay for inbound transfers to that account, the `SD` payment prefix and `Authorization: Apikey …` at `POST /api/v1/webhooks/sepay`. Set `BILLING_GRACE_DAYS` to the agreed number of days (default 7). `BILLING_SETTLEMENT_GRACE_MINUTES` (default 30) is how long after a transfer deadline the page keeps checking for a delayed bank notification before it offers a new request (FEAT-BIL-03 D13). Expiry marks the subscription only. Before accepting payments, replace the sample offers and have accounting approve effective-dated VAT treatments. Create a new price version when changing an offer.

Renewal stays closed in production until the operator opens it (FEAT-BIL-03 D10). `BILLING_RENEWAL_ENABLED` defaults to `false` when `NODE_ENV=production`; while it is off the plan list and payment-intent endpoints answer `409 RENEWAL_NOT_ACTIVE`, the billing page shows that renewal is not open yet with no QR, and SePay receipts are still stored as unmatched for platform reconciliation. Set `BILLING_RENEWAL_ENABLED=true` only after the sample plans and prices have been replaced with approved offers and the accountant has approved their VAT treatment. Any value other than `true`, `false` or empty fails configuration validation.

Payment deadlines are judged on SePay's `transactionDate`, read as Vietnam local time (UTC+7). A transfer made before the deadline is paid even when SePay delivers or retries the webhook later. A missing or invalid `transactionDate`, or one more than 10 minutes ahead of the server clock, falls back to the receive time and is flagged `transaction_date_fallback` on the receipt; keep the API host clock synchronised (NTP).

## Listener contract and verification

Use native Caddy v2.11.9 verified against the publisher SHA256 checksum ([Caddy v2.11.9 release](https://github.com/caddyserver/caddy/releases/tag/v2.11.9)). The current listener binds HTTP on `127.0.0.1` with `admin off` by default, `auto_https off`, and `persist_config off`. The slot rollout opts into a filesystem-restricted admin socket.

Run from the repository root:

```sh
bun infra/prod/verify-edge.mjs --contract-only
bun infra/prod/verify-edge.mjs
```

- `--contract-only` validates CRLF-safe source anchors across `apps/web`, `apps/api`, and `infra/prod/Caddyfile` without starting Caddy.
- The full command requires native Caddy v2.11.9 on `PATH`. It runs `caddy validate`, starts disposable synthetic loopback upstreams and a synthetic `<STATIC_ROOT>/next-static` fixture, verifies every routing/cache/header/readiness invariant, and tears down all child processes and temporary files on exit.

| Host and request                                                                                     | Destination                                                                                 | Cache policy                                                                                             |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Web `GET` or `HEAD` at `/_next/static/*`                                                             | Exported release assets under `<STATIC_ROOT>/next-static`                                   | `200`, `206`, `304` use `public, max-age=31536000, immutable`. Misses (`404`) and errors use `no-store`. |
| Web `/api/admin/shops`                                                                               | Next bridge (`apps/web/src/app/api/admin/shops/route.ts`), then private Nest `/admin/shops` | `no-store`                                                                                               |
| Web pages (including recipient and invite pages) and other Web routes                                | Next (`WEB_UPSTREAM`)                                                                       | `no-store`                                                                                               |
| API `/api/v1/*` and `/auth/*`                                                                        | Nest API (`API_UPSTREAM`)                                                                   | `no-store`                                                                                               |
| Unassigned hosts, other Web `/api/*` paths, direct `/health*` and unversioned `/admin/*` on API host | Edge `404`                                                                                  | `no-store`                                                                                               |

### Header and readiness invariants

- The edge preserves the matched request's method, query string, body, `Host`, `Origin`, `Authorization`, and `Cookie`.
- `(private_proxy)` strips client-supplied `Forwarded` and `CF-Connecting-IP`, overwrites `X-Real-IP` and `X-Forwarded-For` with the single resolved `{client_ip}` (from `CF-Connecting-IP` only when the peer is in `EDGE_TRUSTED_PROXIES`, otherwise the socket peer), forces `Cache-Control: no-store`, and strips `CDN-Cache-Control`, `Cloudflare-CDN-Cache-Control`, and `Surrogate-Control`. Caddy reconstructs `X-Forwarded-Host` and `X-Forwarded-Proto` from the direct peer connection.
- Set `TRUST_PROXY_HOPS=1` for API traffic arriving through this single directly connected edge. On the private admin bridge hop, Next calls the private Nest upstream directly. Revisit `TRUST_PROXY_HOPS` whenever an ingress or CDN adds another hop. Client IP for rate limits and audit does not use `TRUST_PROXY_HOPS`: Nest reads `X-Real-IP` only from peers in `TRUSTED_PROXY_CIDRS` (see [phase-4-tls-cdn.md](phase-4-tls-cdn.md#client-ip-binding-p0-1)).
- Caddy actively probes `API_UPSTREAM` at `/health/ready` every `2s` (`1s` timeout, expecting `200`). When the probe fails, API traffic receives `503` with `Cache-Control: no-store` without forwarding to API, even while `/health/live` stays `200`. A passing `/health/ready` probe restores the active state. Passive detection temporarily excludes an upstream after a transport failure (one failure in five seconds); normal API response statuses do not affect it. The slot rollout below verifies the candidate before Caddy can send it release traffic.

## API rollout with a readiness gate

This opt-in workflow assumes Linux/systemd, Bash, curl, jq, flock and native Caddy. Use ports 3001 and 3002 for the API slots and distinct private metrics ports. Before adoption, migrate the legacy single-unit setup in a maintenance window; the rollout refuses to run unless the selected slot is already healthy.

1. Install `hardening/systemd/shipde-api-slot@.service` and its `shipde-api-slot@.service.d/10-sandbox.conf` under `/etc/systemd/system/`. For each port create a root-owned `/etc/shipde/api-slots/<port>.env` with its own `METRICS_PORT`, plus a root-owned release symlink `/opt/shipde/api-slots/<port>`. Each link targets an immutable release; never repoint the live link. Run `systemctl daemon-reload`. Arrange for the selected API slot to start on boot: enable both validated slot instances, or manage the selected unit's boot policy as part of host provisioning. After a reboot, confirm the live selector and stop the non-selected slot before repointing it.
2. Seed the root-owned, Caddy-readable `/etc/shipde/caddy-api-target.caddy` with exactly one line, `to 127.0.0.1:3001` (or the currently healthy slot). Set `EDGE_API_TARGET=/etc/shipde/caddy-api-target.caddy` and `EDGE_ADMIN=unix//run/caddy/shipde-admin.sock` in Caddy's service environment, along with its established routing variables. Create the socket directory for the Caddy service account with no untrusted user access. Do not expose the admin endpoint over TCP. Restart Caddy once during adoption and verify the old backend before using the script. With neither setting, the original `API_UPSTREAM` and admin-off defaults still work.
3. Complete approved migration and recovery-point checks first. Stage the new build into the inactive slot without starting it. In a privileged shell with the **same non-secret Caddy routing environment** as the service, run `bash infra/prod/deploy-api.sh 3002` (or `3001` for the other direction). Do not source API secret files into that shell. The script locks rollout, validates the candidate Caddy configuration, starts the candidate, requires three consecutive HTTP 200 `/health/ready` responses plus an unauthenticated HTTP 200 `/health/live`, atomically replaces the selector, reloads Caddy, and checks an API response through the edge. Checks use loopback, with a bounded retry budget and no redirect following. The public edge still does not expose health endpoints.
4. On failure before cutover the old selector is unchanged; after cutover the script restores it and reloads Caddy before stopping the candidate. If it cannot confirm rollback, it reports failure and leaves both slots running. On success retain the old slot until long-lived requests have drained and the rollback observation window is over. Reverify the selector before manually stopping or repointing a slot. Schema and other services are not rolled back.
5. Offline checks: `bash infra/prod/test-deploy-api.sh` uses a fake localhost HTTP server and no Caddy or systemd. `bash infra/prod/deploy-api.sh --check-only http://127.0.0.1:PORT` exercises probes without touching deployment state. The real Caddy reload and systemd startup remain staging checks.

## Prebuild list and search indexes on large PostgreSQL tables

Before deploying `20261209910000_feat_com_12_query_indexes`, connect to the application database as the table owner with the application's schema search path. Install the PostgreSQL contrib package for the server version if `pg_trgm` is unavailable. In a psql session with autocommit enabled, run each statement separately so writes can continue during index builds.

```sql
\set ON_ERROR_STOP on
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX CONCURRENTLY IF NOT EXISTS shipments_merchant_id_created_at_id_idx
    ON shipments (merchant_id, created_at DESC, id DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS shipments_order_id_idx ON shipments (order_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS orders_merchant_id_recipient_phone_idx
    ON orders (merchant_id, recipient_phone);
CREATE INDEX CONCURRENTLY IF NOT EXISTS orders_search_trgm_idx
    ON orders USING gin (recipient_name gin_trgm_ops, order_code gin_trgm_ops, recipient_phone gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS shipments_search_trgm_idx
    ON shipments USING gin (tracking_code gin_trgm_ops, order_code gin_trgm_ops);
```

Check all five rows before running `prisma migrate deploy`. Each definition must match the table, method, column order, sort directions and operator classes above. Both flags must be true. PostgreSQL's `IF NOT EXISTS` checks only the name. If a build was interrupted and left an invalid index, verify its identity, drop that index with `DROP INDEX CONCURRENTLY` in autocommit mode, rerun its build and check again. Resolve any definition mismatch before deploy. The migration then skips all five completed builds.

```sql
SELECT c.relname, i.indisvalid, i.indisready, pg_get_indexdef(c.oid)
FROM pg_index AS i JOIN pg_class AS c ON c.oid = i.indexrelid
WHERE c.relnamespace = current_schema()::regnamespace
  AND c.relname IN ('shipments_merchant_id_created_at_id_idx', 'shipments_order_id_idx',
                    'orders_merchant_id_recipient_phone_idx', 'orders_search_trgm_idx',
                    'shipments_search_trgm_idx')
ORDER BY c.relname;
```

## Private API metrics

Set `METRICS_PORT` to a free port distinct from `PORT` to enable Prometheus scraping. Leaving it blank disables the listener in every environment. Scrape from the API network namespace over loopback, for example:

```sh
curl --fail "http://127.0.0.1:${METRICS_PORT}/metrics"
```

HTTP series use method, route template and status class. A premature disconnect counts as 499. Queue depth, outbox status and oldest due poll age are database-wide snapshots. The webhook backlog counts inbound carrier deliveries still awaiting a response on this replica. Collector failures omit the affected samples and increment `shipde_metrics_collector_errors_total`. The current Prisma generator has no pool metrics enabled.

## Environment and secret contract (name-only)

Do not commit secret values or live credentials into this directory or into environment templates. Inject all secrets at runtime from the operator secret store.

### Edge listener variables (`infra/prod/Caddyfile`)

- `EDGE_PORT`: Loopback HTTP listen port.
- `WEB_HOST`, `API_HOST`: Distinct bare hostnames for Web and API traffic.
- `WEB_UPSTREAM`, `API_UPSTREAM`: Private `host:port` upstream addresses.
- `STATIC_ROOT`: Absolute release directory containing `next-static` (fails closed if unset).
- `EDGE_TRUSTED_PROXIES`: Space-separated CIDRs of the authenticated ingress allowed to supply `CF-Connecting-IP`. Default `127.0.0.1/32 ::1/128` (ingress on the same host).

### Web service variables (`apps/web`)

- `NEXT_PUBLIC_API_URL`: Build-time public API HTTPS origin embedded into the browser bundle.
- `API_BASE_URL`: Runtime private Nest API origin used server-side by `/api/admin/shops`.
- Name-only secret: `AUTH_TOKEN_SECRET` (HMAC signing key verified by `apps/web/src/app/api/admin/shops/route.ts`).

### API and Worker runtime variables (`packages/config/src/index.ts`)

- Non-secret runtime settings: `NODE_ENV=production`, `PORT`, `WORKER_HEALTH_PORT`, `FRONTEND_URL` (exact Web origin for CORS), `TRUST_PROXY_HOPS=1`, `TRUSTED_PROXY_CIDRS` (comma-separated CIDRs of the Caddy edge as seen by Nest; default `127.0.0.1/32,::1/128`), `CARRIER_MODE` (`disabled` or `live`; `mock` is rejected in production), `REDIS_HOST`, `REDIS_PORT`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_FORCE_PATH_STYLE`.

- API and worker read production settings from the service environment. An absent or blank `NODE_ENV` uses production checks and skips local `.env` files. Unknown modes fail validation. Only exact `development` and `test` enable local file loading.
- Generate the release Prisma client from a clean checkout without root or schema `.env` files. Prisma 6 records dotenv paths it finds during generation and can read those paths on import.
- Leave `ALLOW_DEV_DEFAULTS` unset in production. Only explicit development with `ALLOW_DEV_DEFAULTS=1`, or test mode, permits fallback signing, audit and MFA keys.
- Non-secret runtime settings: `NODE_ENV=production`, `PORT`, `WORKER_HEALTH_PORT`, `LISTEN_HOST` (API and worker bind address; blank is `127.0.0.1` in production, wildcards are refused), `FRONTEND_URL` (exact Web origin for CORS), `TRUST_PROXY_HOPS=1`, `CARRIER_MODE` (`disabled` or `live`; `mock` is rejected in production), `REDIS_HOST`, `REDIS_PORT`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_FORCE_PATH_STYLE`.
- `VTP_API_BASE_URL` defaults to `https://partnerdev.viettelpost.vn`. Set `https://partner.viettelpost.vn` for production after partner approval. In live mode, connect the shop token and numeric inventory ID. Confirm the inventory list, service and command permissions in the matching environment. Register `/api/v1/carrier-webhooks/viettel-post/{account_id}?key_version={version}` with the corresponding account webhook secret in the VTP console and complete its go-live checklist. The report hosts receive only a short-lived printing code.
- `GHN_API_BASE_URL` selects the GHN environment when `CARRIER_MODE=live`. The default `https://dev-online-gateway.ghn.vn` serves sandbox accounts. Set `https://online-gateway.ghn.vn` for production accounts. Supply the origin only. The connector appends the API prefix and reads each shop's Token from the carrier credential vault (`CARRIER_VAULT_KEY`). The selected ShopId must belong to that token.
- J&T defaults to `JT_API_BASE_URL=https://demoopenapi.jtexpress.vn`. Set the origin to `https://ylopenapi.jtexpress.vn` for production. Provision `JT_API_ACCOUNT` and `JT_PRIVATE_KEY` through the deployment secret store after enterprise certification and per-interface approval. Each partner-provisioned shop account needs a current vault credential containing JSON fields `customerCode` and `password`. Keep the branch-issued password exactly as supplied. The connection test submits a signed sample fee inquiry.
- Install stable Google Chrome on the API host to print self-contained GHN HTML labels. Run the API as a user that can launch sandboxed headless Chrome. If rendering is unavailable, the label endpoint serves its normalized shipment label.
- `VERIFICATION_DELIVERY_PROVIDER` (API): email/SMS provider for account verification and OTP. `stub` (default) delivers nothing. `smtp` (FEAT-COM-10) delivers through the SMTP relay and ZNS/SMS settings below, and is selected only when `NOTIFICATION_EMAIL_PROVIDER_MODE=smtp` and every SMTP setting is present. With the stub in `NODE_ENV=production`, `smtp` with incomplete settings, or an unknown value, the API still starts, logs one error, reports `checks.verification_delivery: "down"` on the private `/health/ready` (readiness is not affected), and answers every flow that must send a code or link (registration, resend, forgot password, OTP login) with `503 VERIFICATION_UNAVAILABLE` and invitation dispatch with its existing `502 DELIVERY_FAILED`; it never reports a delivery that did not happen. Those flows stay unavailable until `smtp` is selected with complete settings.
- For live GHTK accounts, set `GHTK_CLIENT_SOURCE` to the platform partner code issued by GHTK. Each shop supplies its own Token via the carrier credential vault. `GHTK_API_BASE_URL` defaults to `https://services-staging.ghtklab.com`. Set `https://services.giaohangtietkiem.vn` for production accounts.
- Name-only secrets (required in production by `validateConfig`; inject via secret manager):
  - `DATABASE_URL`
  - `REDIS_PASSWORD` (when Redis authentication is enabled)
  - `S3_ACCESS_KEY`
  - `S3_SECRET_KEY`
  - `AUTH_TOKEN_SECRET` (minimum 32 characters)
  - `MFA_ENCRYPTION_KEY` (minimum 32 characters)
  - `CARRIER_VAULT_KEY` (32 bytes encoded as exactly 64 hex characters)
  - `AUDIT_IDENTIFIER_HMAC_KEY` (minimum 32 characters)

### Email and OTP delivery

Set `NOTIFICATION_EMAIL_PROVIDER_MODE=unconfigured` to disable SMTP. To enable it, supply the same seven settings to the API and worker, then select `smtp`. The API validates supplied values and disables verification delivery if a field is missing. Production workers require all seven settings at startup.

| Key                                                 | Production value                                                                                                   |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `SMTP_HOST`                                         | SES regional SMTP hostname (use ap-southeast-1 for Singapore) or the Brevo relay hostname                          |
| `SMTP_PORT`, `SMTP_SECURE`                          | Port 587 with `starttls` or port 465 with `tls`                                                                    |
| `SMTP_USER`, `SMTP_PASS`                            | SMTP credentials injected from the secret manager                                                                  |
| `SMTP_FROM`                                         | Provider-verified sender, e.g. `ShipDe <sender@example.invalid>`                                                   |
| `SMTP_TIMEOUT_MS`                                   | Positive integer deadline for the whole submission, e.g. `10000`                                                   |
| `OTP_CHANNEL_ORDER`                                 | Comma-separated, unique channels. Defaults to `email`. Use `zns,sms,email` for phone-first login OTP.              |
| `ZNS_ACCESS_TOKEN`, `ZNS_TEMPLATE_ID_OTP`           | Current OA access token from secret storage and approved ZNS template with parameter `otp`                         |
| `ESMS_API_KEY`, `ESMS_SECRET_KEY`, `ESMS_BRANDNAME` | Secret-manager credentials and registered brand name. Register the SMS text `Ma xac thuc ShipDe cua ban la <otp>`. |

Register the eSMS link texts for phone invitations (`Loi moi tham gia ShipDe: <link>`), password setup/reset (`Thiet lap mat khau ShipDe: <link>`) and existing-account notices (`Tai khoan ShipDe da ton tai: <link>`). The configured ZNS template accepts only an OTP.

An incomplete phone-provider configuration skips that provider. Login fallback uses the same user's verified contact details. Account verification sends only to the contact being verified. A timeout or missing provider receipt stops fallback. Investigate ambiguous notification sends using the recorded submission ID and provider records before releasing a retry.

### Worker queue and outbox retention

Both BullMQ queues prune completed and failed jobs as jobs finish. The worker accepts the following optional integer overrides. Omit a key to use its default. An empty or out-of-range value fails worker startup.

| Variable                               | Default | Accepted range                                |
| -------------------------------------- | ------: | --------------------------------------------- |
| `BULLMQ_COMPLETED_JOB_MAX_AGE_SECONDS` |  604800 | 60–7776000 seconds                            |
| `BULLMQ_COMPLETED_JOB_MAX_COUNT`       |   10000 | 1–1000000 jobs per queue                      |
| `BULLMQ_FAILED_JOB_MAX_AGE_SECONDS`    | 2592000 | 60–31536000 seconds                           |
| `BULLMQ_FAILED_JOB_MAX_COUNT`          |   50000 | 1–1000000 jobs per queue                      |
| `OUTBOX_RETENTION_DAYS`                |      30 | 7–3650 days                                   |
| `OUTBOX_CLEANUP_INTERVAL_MS`           | 3600000 | 0 to disable the purge, or 60000–604800000 ms |
| `OUTBOX_CLEANUP_BATCH_SIZE`            |    1000 | 1–10000 rows per statement                    |
| `OUTBOX_CLEANUP_MAX_BATCHES`           |      50 | 1–50 statements per run per replica           |

The database purge deletes only `PUBLISHED` outbox rows older than the retention window. Each replica skips rows another transaction has locked.

## Tracking poll capacity

Each API replica starts a scheduled run every 120 seconds. Apply the tracking permit migration before rollout and use the same carrier limits on every replica. PostgreSQL shares both the shipment leases and the carrier call slots across replicas.

| Environment key                     | Default | Accepted range | Controls                                                                           |
| ----------------------------------- | ------: | -------------: | ---------------------------------------------------------------------------------- |
| `TRACKING_POLL_BATCH_SIZE`          |      50 |        1–1,000 | Due shipments per scheduled claim                                                  |
| `TRACKING_POLL_MAX_BATCHES`         |      10 |          1–100 | Nonempty claims per scheduled run across all configured carriers                   |
| `TRACKING_POLL_RUN_BUDGET_MS`       | 100,000 |      1–105,000 | Deadline for claims and carrier calls. Final database writes can finish afterward. |
| `TRACKING_POLL_CARRIER_CONCURRENCY` |       4 |           1–32 | Maximum in-flight calls per carrier across replicas                                |
| `TRACKING_POLL_CARRIER_RPS`         |       5 |          1–100 | Maximum call starts per carrier in a rolling second across replicas                |

For an hourly target, divide active shipments by 30 runs/hour and round up. For 10,000 shipments this requires **334 completed polls per run**. The default batch ceiling is 50 × 10 = 500. A single healthy carrier with 5 starts/second has a rate budget of 500 starts in 100 seconds. Size for observed carrier latency, sequential calls within an account, database overhead and the provider's approved quota. Extra replicas share the carrier budget.

The `Tracking poll run` structured log reports `claimed`, `polled` (actual call starts), `deferred` (pre-call deferrals and unstarted claims returned to the queue) and `remainingDue` (eligible due schedules plus pollable shipments awaiting their first schedule). An HTTP 429 or 5xx pauses new calls to that carrier for the rest of its run. Its attempted shipment keeps the normal failure backoff. The shop reconciliation command keeps its single batch of 50.

## Deferred work items (out of scope for this slice)

1. **Pending OCI Packaging Work Item (separate):** Multi-stage Docker/OCI build recipe (`api`, `worker`, `web`, and static-only `assets` targets using `bun@1.4.5`, `--frozen-lockfile`, and Prisma generation) cannot be built or started on this Windows host without Docker/WSL. Deliver and verify it in a dedicated pending OCI Work Item on an approved isolated Linux builder with disposable PostgreSQL, Redis, and S3 dependencies, recording source SHA, base image digest, output digests, `bun run db:migrate`, and dependency-backed readiness.
2. **Pending TLS, CDN, and Replica Rollout Work Items (separate):** Add HTTPS/TLS termination, certificate provisioning/renewal, HTTP-to-HTTPS redirect, startup readiness gating, multi-replica API drain/recovery, static-only CDN caching, and independent worker queue verification in follow-up Work Items using this same host and routing contract.

### Carrier webhook payload retention

Set `CARRIER_WEBHOOK_RETENTION_DAYS` in the API environment to retain completed webhook bodies for 1–3650 days. The default is 30. Each processor tick removes expired bytes in a bounded batch. Receipt hashes, verification headers and deduplication keys remain available after expiry.

## Backup, recovery and key custody

Self-hosted PostgreSQL PITR, the offsite object copy, backup alerting and key custody live in [`recovery/`](recovery/README.md). For a new server, follow the [server setup checklist](recovery/SERVER-SETUP-CHECKLIST.md) in order. Add `CARRIER_VAULT_KEY` to the API and worker secrets above (64 hex characters; without it, carrier credentials cannot be stored). Keep the three copies of every key described in [KEY-CUSTODY.md](recovery/KEY-CUSTODY.md).
