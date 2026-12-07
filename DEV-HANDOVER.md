# Ship Dễ — Developer & Operator Handover Runbook

> **Visibility & Security Notice:** This repository and handover runbook are **public until the release owner changes visibility**. Never commit live credentials, carrier tokens, database URLs, tenant PII, or production hostnames. Inject all secrets at runtime from the operator secret manager.

Use this runbook to reproduce the local baseline and prepare a release. The developer review checklist defines the required handover evidence. [Developer review checklist](docs/product-spec/docs/09-delivery/DEVELOPER-HANDOVER.md)

---

## 1. Verification & Evidence Boundary

Before promoting to staging or production, distinguish clearly between what is verified today and what remains open:

| Category                                 | Verified / Current State                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Explicit Boundary / What It Does Not Prove                                                                                                                                                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Native replica and recovery evidence** | Two built Nest APIs and two built Next replicas at application SHA `112c28544091665e94bfaadf7e0d4633519a39c7` served through Caddy 2.11.9 using native PostgreSQL, authenticated Redis and MinIO. Both replica pairs handled traffic, and API A withdrawal and recovery passed. k6 completed 4 smoke and 64 stress requests with zero errors. PostgreSQL and object storage restore drills passed on disposable targets.                                                                                                                                                                                                                                                                                                                                | Native Windows loopback, synthetic tenant and bounded workload. Provisioned staging, public TLS/CDN, operating capacity and sustained worker behavior require separate evidence. [Replica and recovery receipts](docs/product-spec/work-items/GOAL-PRODUCTION-READINESS-1.md) |
| **Mock browser contracts**               | Playwright E2E, interaction, a11y, and visual suites (`apps/web/e2e/*.spec.ts`) and deterministic mock carriers (`packages/testkit/src/carriers/server.ts`, `CARRIER_MODE=mock`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Proves UI workflows, RBAC/error states, and contract shapes against synthetic fixtures only. Production strictly fails closed on `CARRIER_MODE=mock`.                                                                                                                         |
| **Open staging evidence (pending)**      | **TLS/HTTPS** (cert provisioning/renewal, HTTPS termination, HTTP→HTTPS redirect; current Caddy fixture uses `auto_https off` on `127.0.0.1`), **CDN** (static-only `/_next/static/*` caching, header stripping at real CDN edge, `TRUST_PROXY_HOPS` validation), **connection pooling & replicas** (PgBouncer/pool sizing, multi-replica API drain/recovery, startup readiness admission gate, capacity benchmarks — `OI-008`), **worker production evidence** (sustained queue throughput, DLQ replay, external OTLP exporter replacing default `NoopSpanExporter`, scheduled backups, WAL/PITR, cross-store DB+S3 recovery-point coordination), **OCI packaging** (Linux multi-stage build), and **carrier partner sandboxes** (`OI-001`..`OI-005`). | Must be evidenced in staging/isolated Linux builders before production cutover; do not assume local synthetic passes satisfy these gates.                                                                                                                                     |
| **Repository visibility**                | **Public until release owner changes visibility.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Release owner must flip repository/environment visibility and sign off before binding production secrets, domains, or live carrier accounts.                                                                                                                                  |

---

## 2. System Architecture & Runtime Topology

Authoritative references: [SYSTEM-ARCHITECTURE.md](docs/product-spec/docs/06-architecture/SYSTEM-ARCHITECTURE.md), [README.md](README.md), [infra/prod/README.md](infra/prod/README.md).

- **Runtime & Package Manager:** Bun `1.4.5` (package manager & script runner, deny-by-default lifecycle scripts with 5 `trustedDependencies`), Node.js `>=24.0.0`, Turborepo monorepo (`apps/web`, `apps/api`, `apps/worker`, `packages/contracts`, `packages/config`, `packages/testkit`, `packages/ui`).
- **Services & Default Local Ports:**
  - `apps/web` — Next.js Web/PWA console (`http://localhost:3000`); serves `/api/admin/shops` server-side bridge to private Nest `/admin/shops` (validates `AUTH_TOKEN_SECRET`, blocks cookie-only mutations for CSRF).
  - `apps/api` — NestJS Modular Monolith API (port `3001`); exposes `/api/v1/*`, `/auth/*`, and private `/health/live`, `/health/ready`.
  - `apps/worker` — NestJS background worker & BullMQ/outbox dispatcher (health port `3002`); exposes private `/health/live`, `/health/ready`.
  - **Backing stores (local Docker Compose):** PostgreSQL 16 (`localhost:5433` → container `5432`), Redis 7.4 (`6379`), S3-compatible object storage / MinIO (`9000` API, `9001` console).
- **Edge Routing Policy (`infra/prod/Caddyfile`):**
  - Web `GET`/`HEAD` `/_next/static/*` → exported release assets under `<STATIC_ROOT>/next-static` (`Cache-Control: public, max-age=31536000, immutable` on `200`/`206`/`304`; `no-store` on misses/errors).
  - Web `/api/admin/shops` & Web pages → `WEB_UPSTREAM` (`no-store`).
  - API `/api/v1/*` & `/auth/*` → `API_UPSTREAM` (`no-store`).
  - Unassigned hosts, direct `/health*`, unversioned `/admin/*`, and other Web `/api/*` → Edge `404` (`no-store`).
  - `(private_proxy)` strips client-supplied `Forwarded` and `X-Real-IP`, forces `Cache-Control: no-store`, and strips `CDN-Cache-Control`, `Cloudflare-CDN-Cache-Control`, `Surrogate-Control`.
- **Non-Negotiable Invariants:**
  - Domain code never calls carrier APIs directly; only adapters do.
  - External commands and outbox events commit in one DB transaction; network calls run outside DB transactions; results apply idempotently.
  - Tenant isolation is enforced server-side at repository/query boundaries (never trust client-supplied tenant scope).
  - All VND monetary values use integer arithmetic (no floating point).

---

## 3. Configuration Schema & Placeholder Environment Contract

Authoritative schema: [packages/config/src/index.ts](packages/config/src/index.ts) (`validateConfig()` fails closed without leaking secret values), [packages/config/src/attachments.ts](packages/config/src/attachments.ts), [packages/config/src/drafts.ts](packages/config/src/drafts.ts), [.env.example](.env.example), [infra/prod/README.md](infra/prod/README.md).

### Production Fail-Closed Rules (`NODE_ENV=production`)

- `CARRIER_MODE=mock` is **strictly rejected**; use `disabled` or `live`.
- Required non-empty infrastructure vars: `DATABASE_URL` (`postgresql://`), `REDIS_HOST`, `REDIS_PORT`, `S3_ENDPOINT` (`http://`/`https://`), `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`.
- Required secrets (`>= 32` chars): `AUTH_TOKEN_SECRET`, `MFA_ENCRYPTION_KEY`, `AUDIT_IDENTIFIER_HMAC_KEY`.
- Carrier credential sealing requires `CARRIER_VAULT_KEY` (64 hex chars / 32 bytes; `CarrierVault.fromEnvironment()` fails closed if absent or malformed).
- Set `TRUST_PROXY_HOPS=1` for the documented single-edge Caddy topology. For multiple proxies, verify the exact trusted path and the preserved client identity before admission.

### Placeholder-Only Runtime Template (No Real Credentials)

```env
# --- Core Runtime (API & Worker) ---
NODE_ENV=production
PORT=3001
WORKER_HEALTH_PORT=3002
LOG_LEVEL=info
CARRIER_MODE=disabled
TRUST_PROXY_HOPS=1
FRONTEND_URL=https://<WEB_HOST>

# --- Backing Stores (Inject via Secret Manager) ---
DATABASE_URL=postgresql://<DB_USER>:<DB_PASSWORD>@<DB_HOST>:5432/<DB_NAME>?schema=public
REDIS_HOST=<REDIS_HOST>
REDIS_PORT=6379
REDIS_PASSWORD=<REDIS_PASSWORD>
S3_ENDPOINT=https://<S3_HOST>
S3_REGION=<S3_REGION>
S3_BUCKET=<S3_BUCKET>
S3_FORCE_PATH_STYLE=false
S3_ACCESS_KEY=<S3_ACCESS_KEY>
S3_SECRET_KEY=<S3_SECRET_KEY>

# --- Security & Vault Secrets (Inject via Secret Manager; never commit) ---
AUTH_TOKEN_SECRET=<RANDOM_SECRET_MIN_32_CHARS>
MFA_ENCRYPTION_KEY=<RANDOM_SECRET_MIN_32_CHARS_OR_64_HEX>
AUDIT_IDENTIFIER_HMAC_KEY=<RANDOM_SECRET_MIN_32_CHARS>
CARRIER_VAULT_KEY=<RANDOM_64_HEX_CHARS>

# --- Web Service (apps/web) ---
NEXT_PUBLIC_API_URL=https://<API_HOST>
API_BASE_URL=http://<PRIVATE_API_HOST>:3001

# --- Edge Listener (infra/prod/Caddyfile) ---
EDGE_PORT=8080
WEB_HOST=<WEB_HOST>
API_HOST=<API_HOST>
WEB_UPSTREAM=<PRIVATE_WEB_HOST>:3000
API_UPSTREAM=<PRIVATE_API_HOST>:3001
STATIC_ROOT=/srv/shipde/releases/<RELEASE_ID>

# --- Optional Bounded Operational Controls (defaults shown) ---
AUTH_TOKEN_TTL_SECONDS=43200
AUTH_LOGIN_OTP_ENABLED=false
PASSWORD_RESET_TTL_SECONDS=3600
FORM_DRAFT_TTL_DAYS=7
BULK_ACTION_MAX_ITEMS=100
MAX_IMPORT_FILE_SIZE_BYTES=10485760
MALWARE_SCANNER_ENABLED=true
MAX_ATTACHMENT_SIZE_BYTES=10485760
ATTACHMENT_DEFAULT_RETENTION_DAYS=90
EXPORT_MAX_ROWS=10000
EXPORT_JOB_TTL_SECONDS=86400
EXPORT_RULE_VERSION=RULES_V1_2026
NOTIFICATION_EMAIL_PROVIDER_MODE=unconfigured
```

---

## 4. Carrier Secret Onboarding & Lifecycle

Authoritative references: [CARRIER-ADAPTER.md](docs/product-spec/docs/05-api-integrations/CARRIER-ADAPTER.md), [CARRIER-CAPABILITY-MATRIX.md](docs/product-spec/docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md), [GHN.md](docs/product-spec/docs/05-api-integrations/GHN.md), [GHTK.md](docs/product-spec/docs/05-api-integrations/GHTK.md), [apps/api/src/carrier-accounts/carrier-vault.ts](apps/api/src/carrier-accounts/carrier-vault.ts).

1. **Vault Prerequisite:** Provision `CARRIER_VAULT_KEY` (64 hex chars) via secret manager. `CarrierVault` derives per-`(merchant_id, account_id, version_id)` encryption keys and per-account versioned webhook signing secrets on demand—plaintext carrier tokens are never stored or logged.
2. **Provider Readiness Gate:**
   - **GHN / GHTK:** `VERIFIED_OFFICIAL` public docs; still require a connected shop account, least-privilege token scopes, and recorded sandbox test evidence before enabling `CARRIER_MODE=live`. Optional endpoint overrides: `GHN_SANDBOX_API_URL`, `GHN_PRODUCTION_API_URL`.
   - **Viettel Post / J&T Vietnam:** `PARTNER_CONFIRMATION_REQUIRED` (`OI-001`, `OI-002`). Keep on manual/file fallback until official partner documentation, base URLs, auth scopes, and sandbox evidence are recorded in the decision log.
   - **Settlement APIs:** `UNVERIFIED` across all carriers; use statement file import workflow.
3. **Shop Account Onboarding & Lifecycle Endpoints:**
   - Connect account (observe-first, idempotent): `POST /api/v1/carrier-accounts` with `Idempotency-Key` header (`202 Accepted` async verification).
   - Grant action permissions (separate approval): `PUT /api/v1/carrier-accounts/:id/permission-profile`.
   - Rotate credential: `POST /api/v1/carrier-accounts/:id/credential/rotate` with `Idempotency-Key`.
   - Revoke credential (incident/expiry): `POST /api/v1/carrier-accounts/:id/credential/revoke`.

---

## 5. Backup & Restore Drills

Authoritative references: [infra/prod/recovery/README.md](infra/prod/recovery/README.md), [infra/prod/recovery/s3/README.md](infra/prod/recovery/s3/README.md), [CI-CD-DEPLOYMENT.md](docs/product-spec/docs/09-delivery/CI-CD-DEPLOYMENT.md).

### PostgreSQL Logical Backup & Scratch Restore (`GOAL-PRODUCTION-READINESS-2`)

- Supply credentials strictly out of band via protected `PGPASSFILE`. Pass `--user` explicitly (the script strips inherited `PGUSER`).
- Capture single checksummed ZIP (`pg_dump` custom format + SHA-256 manifest) and drill into an **absent** scratch database (`createdb` with `template0`, single-transaction `pg_restore`):

```sh
python infra/prod/recovery/backup_restore.py pg-backup \
  --host "<SOURCE_HOST>" --port "<SOURCE_PORT>" --user "<SOURCE_READ_USER>" \
  --db "<SOURCE_DB>" --bundle "<BACKUP_BUNDLE_ZIP>"

python infra/prod/recovery/backup_restore.py pg-drill \
  --host "<SCRATCH_HOST>" --port "<SCRATCH_PORT>" --user "<SCRATCH_CREATE_USER>" \
  --db "<SCRATCH_DB>" --bundle "<BACKUP_BUNDLE_ZIP>"
```

- **Verify before marking pass:** expected row counts, schema, object ownership, and least-privilege grants. Record recovery point, UTC start/finish, and outcome.
- **Unverified limits:** Logical single-DB backup only; cluster roles, WAL/PITR, cross-store DB+S3 consistency, and production RPO/RTO (initial target `15m` / `4h`, `OI-008`) require staging validation.

### S3 / MinIO Object Backup & Scratch Restore (`GOAL-PRODUCTION-READINESS-4`)

- Use preconfigured distinct `ALIAS/SOURCE`, `ALIAS/BACKUP`, and empty `ALIAS/SCRATCH` buckets (verified transport uses `mc cp --recursive` with dual-inventory SHA-256 verification and `complete.json` marker):

```sh
python infra/prod/recovery/s3/object_backup_restore.py object-backup \
  --source "<ALIAS>/<SOURCE_BUCKET>" --backup "<ALIAS>/<BACKUP_BUCKET>"

python infra/prod/recovery/s3/object_backup_restore.py object-drill \
  --backup "<ALIAS>/<BACKUP_BUCKET>" --snapshot "<SNAPSHOT_ID>" --scratch "<ALIAS>/<SCRATCH_BUCKET>"
```

- **Unverified limits:** Current object bytes only; version history, delete markers, metadata, concurrent writes, IAM enforcement, and production S3 provider behavior remain outside local drill evidence.

---

## 6. CI/CD, Deployment & Rollback

Authoritative references: [CI-CD-DEPLOYMENT.md](docs/product-spec/docs/09-delivery/CI-CD-DEPLOYMENT.md), [.github/workflows/current-application.yml](.github/workflows/current-application.yml).

### Required CI / Release Gates

1. Clean production install check: `bun install --production --frozen-lockfile`
2. Full workspace install & Prisma client: `bun install --frozen-lockfile && bun run db:generate`
3. On hosted Linux CI or the approved isolated builder, run the infrastructure and migration check: `docker compose -f infra/docker/compose.yml config --quiet`, `bun run infra:up`, `bun run infra:wait`, `bun run db:migrate`, `bun run db:migrate:status`
4. Quality, contract & security gates: `bun run lint`, `bun run format:check`, `bun run typecheck`, `bun run test`, `bun run test:e2e`, `bun run test:baseline`, `bun run build`, `bun run security:secrets`

### Deployment Order

1. Verify build artifact/image provenance and target SHA.
2. Capture and verify pre-migration PostgreSQL recovery point (Section 5).
3. Run forward-compatible database migrations (`bun run db:migrate`).
4. Deploy `apps/api` and `apps/worker`; preflight `/health/ready` directly (`HTTP 200` with `database`, `redis`, `storage`, and API `rbac` all `up`) before admitting edge traffic.
5. Deploy `apps/web` and release static assets (`<STATIC_ROOT>/next-static`).
6. Verify queue depth, webhook ingress, carrier circuit states, and error/latency/unknown-command metrics.

### Rollback Rules

- Prefer application rollback against a backward-compatible schema; destructive schema changes require expand-migrate-contract across releases.
- Disable new external carrier actions independently via feature flags or capability circuits without taking healthy carriers offline.
- **Never blind-retry `OUTCOME_UNKNOWN` commands** (shipment create, cancel, redelivery, claim): freeze retries, reconcile by client reference/approved lookup, and escalate to manual work item if unresolved.
- Rollback must **never** delete immutable audit logs or raw evidence records.

---

## 7. Monitoring, Health Probes & Incident Playbooks

Authoritative references: [SECURITY-NFR-OBSERVABILITY.md](docs/product-spec/docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md), [OPERATIONS-RUNBOOK.md](docs/product-spec/docs/09-delivery/OPERATIONS-RUNBOOK.md), [packages/config/src/telemetry.ts](packages/config/src/telemetry.ts).

- **Health Probes (Private Network Only — Blocked at Edge):**
  - API: `GET http://<PRIVATE_API_HOST>:3001/health/live` and `/health/ready` (`database`, `redis`, `storage`, `rbac` → `200` or `503`). Caddy probes API `/health/ready` every `2s` (`1s` timeout) and returns `503` (`no-store`) when unhealthy.
  - Worker: `GET http://<PRIVATE_WORKER_HOST>:3002/health/live` and `/health/ready` (`database`, `redis`, `storage` → `200` or `503`).
- **Logs & Telemetry:**
  - Single-line structured JSON with `x-correlation-id`, `traceId`, `spanId`, and automatic secret/URI/PII redaction (`redactSensitiveData` in `packages/config/src/index.ts`).
  - **Open staging item:** `initTelemetry()` currently defaults to `NoopSpanExporter`; wire an approved OTLP exporter before staging/production cutover.
- **Core Alert Triggers:** `OUTCOME_UNKNOWN` create aging, cross-tenant/authz failure, repeated carrier credential failure, BullMQ/outbox backlog or dead-letter growth, carrier circuit-open threshold, audit summary invariant failure, backup/restore drill failure.
- **Incident Quick Reference (full steps in [OPERATIONS-RUNBOOK.md](docs/product-spec/docs/09-delivery/OPERATIONS-RUNBOOK.md)):**
  - **Carrier outage:** Open capability circuit only for affected carrier/account; preserve partial results as `UNKNOWN_ERROR`; keep healthy carriers live; reprobe half-open.
  - **Unknown create outcome:** Freeze creates for order/account → query by client reference within bounded window → link if found, retry only if proven absent, else manual work item.
  - **Duplicate waybill:** Halt label/pickup → compare idempotency/remote refs → cancel duplicate only if state allows → invalidate old label & audit.
  - **Webhook backlog:** Check queue depth/age/signature failures → scale/fix workers without dropping durable messages → replay idempotently + run tracking poll backfill.
  - **Audit invariant failure:** Mark run failed/non-official → preserve snapshot/log → fix via approved change → rerun as new run (never overwrite).
  - **Security/privacy incident:** Contain token/session & preserve evidence → identify tenant scope → rotate affected secrets (`AUTH_TOKEN_SECRET`, `CARRIER_VAULT_KEY`, carrier tokens) → notify per policy.

---

## 8. Approvals, Governance & Handover Sign-Off

Authoritative references: [RBAC-APPROVAL-MATRIX.md](docs/product-spec/docs/02-business/RBAC-APPROVAL-MATRIX.md), [DEVELOPER-HANDOVER.md](docs/product-spec/docs/09-delivery/DEVELOPER-HANDOVER.md), [RISKS-OPEN-ISSUES.md](docs/product-spec/docs/09-delivery/RISKS-OPEN-ISSUES.md).

| Sensitive Action                                                    | Mandatory Approval / Control                                                 |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Approve rate, settlement, or claim policy                           | Reviewer strictly different from author                                      |
| Grant carrier action permission                                     | Shop Owner or explicitly delegated Ops Manager                               |
| Enable automatic claim submission                                   | Owner + Finance; bounded by claim type & amount limit                        |
| Reopen closed settlement period / correct confirmed bank allocation | Finance approver + mandatory reason + immutable audit                        |
| Export or delete large PII dataset                                  | Owner / authorized data administrator + step-up/fresh session                |
| Temporary Ship Dễ support access                                    | Shop consent, scoped purpose, time-bound expiry, audited                     |
| Change repository/environment visibility or production cutover      | Release Owner sign-off after staging TLS/CDN/pooling/worker/sandbox evidence |

### Developer Handover Completion Record

For each reviewed module (Architecture, Security, Carrier Integrations, Financial Correctness, Production Readiness — checklist in [DEVELOPER-HANDOVER.md](docs/product-spec/docs/09-delivery/DEVELOPER-HANDOVER.md)), record:

- Reviewer, UTC date, and exact commit SHA.
- Findings and severity, fix or acceptance decision, tests added, and residual risk/owner.

---

## 9. Lightweight Reproduction Commands (Local / Synthetic)

Run from repository root (heavy builds, full test suites, pushes, and merges run under the root shared three-slot gate):

```sh
# 1. Edge routing & cache contract anchors (CRLF-safe, no Caddy binary required)
bun infra/prod/verify-edge.mjs --contract-only

# 2. Native loopback harnesses (require native Caddy v2.11.9 / PG 16 / k6 / MinIO+mc)
bun infra/prod/verify-edge.mjs
python -B infra/prod/recovery/test_backup_restore.py -v
bun infra/prod/load/run.mjs
python -I -B -m unittest discover -s infra/prod/recovery/s3 -p test_object_draft.py -v

# 3. Secret scan & diff hygiene
bun run security:secrets
git diff --check
```
