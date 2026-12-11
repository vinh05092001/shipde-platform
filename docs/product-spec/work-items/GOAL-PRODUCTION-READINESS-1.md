# GOAL-PRODUCTION-READINESS-1 — Define portable edge routing and loopback verification harness

## Control

| Field | Value |
|---|---|
| Work Item ID | `GOAL-PRODUCTION-READINESS-1` |
| Feature ID | `GOAL-PRODUCTION-READINESS` |
| Status | `READY_FOR_CODEX` |
| Delivery order | `408` |
| Dependencies | `TASK-FOUND-03` |
| Assigned author | `Gemini` (sole writer continuation, 2026-12-06) |
| Difficulty | `L4` |
| Reuse Decision | `EXTERNAL_OSS https://github.com/caddyserver/caddy pin:v2.11.9 SPDX:Apache-2.0` |
| Risk | `HIGH` |
| Allowed paths | `infra/prod/**`, `docs/product-spec/docs/09-delivery/OPERATIONS-RUNBOOK.md`, `docs/product-spec/work-items/GOAL-PRODUCTION-READINESS-1.md`, `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`, `apps/api/src/main.ts`, `apps/api/src/environment-mode.unit.spec.ts`, `apps/worker/src/main.ts`, `packages/config/src/index.ts`, `.env.example` |
| Reviewer | Fresh independent high-tier cross-family reviewer |
| Branch | `feat/task-found-08-proxy-topology` |
| Checkout | `20261206-infra-edge-topology` |
| Base SHA | `78b65590eddf60d0ee40fe0bbc14ec05451601aa` |
| Owner | Ship Dễ operator |
| Authority | Local implementation and synthetic loopback evidence. Production release requires operator approval. |
| Pull Request | Pending |

## Business outcome

Provide a portable Caddy v2.11.9 edge routing policy, a CRLF-safe synthetic loopback verification harness, and a name-only environment/secret contract that admit only intended Web and API traffic while keeping authenticated responses out of shared caches and stripping spoofed proxy headers (`Forwarded`, `X-Real-IP`).

## Source references and dependencies

- [Security, NFR and observability](../docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md), Security baseline and TLS in transit.
- [CI/CD and deployment](../docs/09-delivery/CI-CD-DEPLOYMENT.md), Deployment readiness gates.
- `TASK-FOUND-03` provides the API/worker foundation; merged commit `c0b6fb7ea` defines Next.js static asset compression and immutable cache headers.
- The OpenAPI server description generalizes `/api/v1` to all non-health endpoints, while browser authentication directly calls Nest `/auth/*` (`apps/web/src/context/AuthContext.tsx`). This edge policy preserves `/auth/*` as an explicit compatibility route. Next.js uses its own `/api/admin/shops` bridge (`apps/web/src/app/api/admin/shops/route.ts`) with private Nest `/admin/shops` as its server-side upstream.

## Scope and authority

- **In scope:** Portable Caddy v2.11.9 configuration (`infra/prod/Caddyfile`), CRLF-safe contract and synthetic loopback harness (`infra/prod/verify-edge.mjs`) including the single `X-Real-IP` / `X-Forwarded-For` overwrite invariant (#1400 client-IP contract), and operator runbook with name-only environment and secret documentation (`infra/prod/README.md`).
- **Out of scope (deferred to separate pending Work Items):**
  - **Pending OCI Packaging Work Item (separate):** Multi-stage Docker/OCI packaging (`api`, `worker`, `web`, and `assets` targets) is moved out of this slice because Docker/WSL cannot be built or started on this host. It must be authored and verified on an approved isolated Linux builder with dependency-backed startup proof.
  - **Pending TLS, CDN, and Replica Rollout Work Items (separate):** TLS termination, certificate provisioning/renewal, HTTP-to-HTTPS redirect, startup readiness admission gate, multi-replica API drain/recovery, CDN static-only caching, backup/restore, and production traffic testing.

## Acceptance matrix

| ID | Scenario | Expected result | Evidence |
|---|---|---|---|
| AC-01 | Validate contract anchors on Windows/Linux (CRLF-safe) | `verify-edge.mjs --contract-only` verifies `apps/web`, `apps/api`, and `infra/prod/Caddyfile` anchors (`bind 127.0.0.1`, `header_up -Forwarded`, `header_up -CF-Connecting-IP`, `header_up X-Real-IP {client_ip}` (never deleted), `no-store`, `/api/v1/* /auth/*`, `/api/admin/shops`, `/health/ready`) | `bun infra/prod/verify-edge.mjs --contract-only` |
| AC-02 | Send Web, API, auth, admin bridge, and disallowed requests through native Caddy v2.11.9 loopback fixture | Hosts and paths select only their owning upstream; method, query, body, `Host`, `Origin`, `Authorization`, and `Cookie` are preserved; client-supplied `Forwarded` and `CF-Connecting-IP` are stripped; `X-Real-IP` and `X-Forwarded-For` are overwritten with one client address (the loopback peer, or `CF-Connecting-IP` from the trusted ingress); disallowed routes return `404` and unknown hosts are closed without a response, without touching upstreams | Controller-confirmed native Caddy v2.11.9 loopback fixture + `X-Real-IP` overwrite assertions in `infra/prod/verify-edge.mjs` |
| AC-03 | Fetch a synthetic release asset, a missing asset, and private responses | Static `200`/`304` responses use `public, max-age=31536000, immutable` and support gzip compression; missing assets, application responses, and edge errors use `no-store` and strip CDN cache headers | Controller-confirmed native Caddy v2.11.9 loopback fixture |
| AC-04 | Toggle API `/health/ready` while `/health/live` stays `200` | Failed readiness probe causes `503` with `no-store` without forwarding to API; passing readiness probe restores `200` admission | Controller-confirmed native Caddy v2.11.9 loopback fixture |
| AC-05 | Document runtime environment and secrets without leaking values | `infra/prod/README.md` lists edge, Web, and API/worker variables with name-only secrets (`DATABASE_URL`, `REDIS_PASSWORD`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `AUTH_TOKEN_SECRET`, `MFA_ENCRYPTION_KEY`, `AUDIT_IDENTIFIER_HMAC_KEY`) and passes secret scan | `bun run security:secrets` |

## TLS and static CDN readiness

The Phase 4 runbook at `infra/prod/phase-4-tls-cdn.md` records the public TLS, static cache isolation, trusted proxy and rollback acceptance checks. Offline syntax and edge configuration checks cover the repository assets. Public certificates, CDN behavior and the forwarding chain require evidence from an approved staging environment.

## Verification commands

- `node tools/ai-brain/validate-work-item.js --wi GOAL-PRODUCTION-READINESS-1 --file docs/product-spec/work-items/GOAL-PRODUCTION-READINESS-1.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict`
- `python3 docs/product-spec/scripts/validate_docs.py`
- `bun infra/prod/verify-edge.mjs --contract-only`
- `bun infra/prod/verify-edge.mjs` (requires native Caddy v2.11.9 verified against publisher SHA256 on `PATH`)
- `git diff --check`
- `bun run security:secrets`

## WHERE

- `infra/prod/Caddyfile` `(private_proxy)` strips client-supplied `Forwarded` and `CF-Connecting-IP`, overwrites `X-Real-IP` and `X-Forwarded-For` with `{client_ip}`, and sets `no-store`.
- `infra/prod/verify-edge.mjs:7` implements CRLF-safe file reads, contract anchor checks, and the synthetic loopback fixture.
- `apps/web/next.config.mjs:10` defines application compression and immutable static cache headers.
- `apps/web/src/app/api/admin/shops/route.ts:4` defines the private server-side API address and `AUTH_TOKEN_SECRET` check.
- `apps/api/src/health/health.controller.ts:22` defines the `/health/ready` readiness endpoint.
- `packages/config/src/index.ts:151` validates the production environment and required secret names.

## Verify & RED

```sh
bun infra/prod/verify-edge.mjs --contract-only
bun infra/prod/verify-edge.mjs
```

- Prior RED observed `foundation-register-mismatch` under the hardcoded `TASK-FOUND-01..06` namespace, unverified Docker/OCI files included without a Linux builder, CRLF-sensitive newline regex in `verify-edge.mjs`, and missing `X-Real-IP` stripping assertion in the loopback harness.
- Controller verified the downloaded native Caddy v2.11.9 archive against publisher SHA-256 and ran `bun infra/prod/verify-edge.mjs` on the final candidate. Loopback route isolation, cache policy, `X-Real-IP` sanitization and readiness recovery passed.
- GREEN in this writer pass: adopted `GOAL-PRODUCTION-READINESS-1` in the existing `GOAL` register namespace, removed the unbuilt Docker recipe to a separate pending OCI Work Item, hardened `verify-edge.mjs` with CRLF-safe reads and the `X-Real-IP` stripping invariant, documented name-only secrets in `infra/prod/README.md`, and verified `--contract-only`, strict WI validation, docs validation invariants, `git diff --check`, and secret scan.

## Residual limitations

- Windows loopback proof against synthetic HTTP responders does **not** prove OCI container images, container startup, dependency-backed readiness, TLS termination, CDN caching, or production traffic.
- The Docker/OCI packaging recipe is deferred to a separate pending OCI Work Item on an approved isolated Linux builder.
- Codex independently reviewed the Gemini-authored Caddy configuration, fixture, and scope against the final loopback run.

## Actual replica loopback verification (2026-12-07)

- The Windows harness in `infra/prod/load/native/` exercised two production-built APIs and two production-built Next replicas at app SHA `112c28544091665e94bfaadf7e0d4633519a39c7` behind Caddy 2.11.9. Both APIs passed direct readiness with PostgreSQL, authenticated Redis, object storage and RBAC. The edge denied public readiness.
- Each run attributed 32 authenticated order reads and 32 web reads across their correct replica pairs. Eight requests succeeded through API B while A was stopped, and 32 additional requests verified restored distribution. Smoke completed 4 k6 requests at p95 97.69 ms. Stress completed 64 at p95 286.80 ms. Both reported zero request errors and cleared their owned listeners and scratch data.
- The runbook specifies prerequisites, hashes and operator steps. Public TLS, CDN behavior, staging load capacity and multi-worker behavior require separate evidence.

## Phase 4 Prisma pool follow-up (2026-12-07)

The operator assigned the native harness follow-up on PR #1243 at `2ed66130e62b39d81156405dba4254f0cf3f582f` to Codex 8. Changes are confined to `infra/prod/load/native/` and this Work Item. Root owns the builds, execution and runtime evidence. The coordinator procedure is in `infra/prod/load/native/README.md` under “Prisma runtime pool proof”.

Acceptance requires one scratch PostgreSQL sample showing two connections and two lock waiters for each API, plus one connection and one waiter for the worker. Each process must return a timed Prisma `P2024` from an ordinary overflow query on its existing Nest provider. The longer-wait and extra-slot controls must change the predicted outcomes. Recovery requires five completed holders, three successful fresh queries, dependency readiness, the post-recovery k6 profile, and cleanup with zero remaining application or gate backends.

Run the 13 offline cases with `python -B infra/prod/load/native/test_offline.py`.

Runtime receipt `p4poolcurrent1207`: the 8/8 build at `7f98fa6308cb20637ea5729931c098d8a7e89d30` used an owned PostgreSQL database with 146 migrations, authenticated Redis and MinIO. Baseline at 2 / 2 / 1 returned Prisma `P2024` in 1006, 1005 and 1006 ms. The 4-second wait control succeeded in 2111, 2104 and 2108 ms. The 3 / 2 / 1 control let API A succeed in 29 ms while the other two callers timed out in 1018 and 1020 ms. In each case, five held queries and three fresh queries completed and three readiness checks returned healthy. Caddy and k6 completed four requests at p95 46.75 ms with zero request errors. The final PostgreSQL drain found zero application and gate backends. All owned listeners and scratch files were cleared. The run used a fresh build checkout after a dependency junction in the prior checkout became stale after merge cleanup. All 13 offline cases passed.

## Self-hosted origin hardening pack (2026-12-09)

`infra/prod/hardening/` answers the owner's three questions for the self-hosted Linux server: hiding the origin IP, blocking attacks, and stopping timeouts. It contains:

- an origin IP hiding checklist: proxied DNS, provider mail, Origin CA, rejection of unknown SNI and Host, IP rotation, and egress options;
- an nftables ruleset that admits only Cloudflare ranges on port 443, with a refresh script and a systemd timer that keep the last good list when a fetch fails;
- VPN-only, key-only SSH, fail2ban, unattended security upgrades, and sandboxed non-root API, worker and web units;
- a Cloudflare protections runbook;
- an end-to-end timeout budget, with PostgreSQL role, PgBouncer and nginx ingress samples.

The Caddyfile gains explicit upstream transport timeouts: dial 3 s, response header 60 s, read and write 60 s, keepalive 60 s. Caddy now closes the connection for an unknown Host instead of answering 404. The full native Caddy 2.11.9 run of `bun infra/prod/verify-edge.mjs` passed with the new contract assertions. The refresh script passed five dry runs against the live Cloudflare lists: success, unchanged, fetch failure, malformed list, and first run without a last good list. The host-level files have not run on Linux here; each document lists its on-host validation command.

Review fixes (Codex review of `b81e2b302`):

- The API and worker bind `LISTEN_HOST`: `127.0.0.1` by default in production, one specific IP if set, wildcards and hostnames refused (`packages/config`, unit test in `apps/api/src/environment-mode.unit.spec.ts`). Their units `Requires=` and start `After=nftables.service`.
- The firewall install reloads the rules and runs `update-cloudflare-ips.sh --verify`, which reads the live ruleset. Every refresh verifies the live drop policy, the Cloudflare-only 443 rules and both sets, re-applies once, and fails otherwise. `nftables.conf` replaces only its own table instead of flushing the ruleset.
- The Cloudflare feed is rejected when a prefix is broader than IPv4 /12 or IPv6 /29, or the total exceeds 2^22 IPv4 addresses or 64 IPv6 /32s.
- Caddy follows the #1400 client-IP contract: `CF-Connecting-IP` only from `EDGE_TRUSTED_PROXIES`, `X-Real-IP` and `X-Forwarded-For` overwritten with `{client_ip}`, never deleted.
- Caddy's response wait and read timeout are 150 s and the ingress read timeout 155 s, above the 120 s request-path transactions such as bank statement promotion, so no origin hop reports an error while that work can still commit.

Review fixes (Codex review of `5aebb4989`):

- `LISTEN_HOST` is normalized before the wildcard check; every spelling of `0.0.0.0`, `::` and `::ffff:0.0.0.0` is refused in production, as are zone ids and non-literals.
- The live check compares exactly: every accepting rule must be a shipped rule (one Cloudflare rule per family, no other 443, `jump`, `goto` or UDP 443), and live set elements must equal the validated list after normalization. Drift is re-applied once, then fails.
- Every entry is parsed as an IPv4 or IPv6 prefix (no regex), host bits must be zero, and the candidate passes `nft -c` (also in `DRY_RUN`) before the include changes. The last good copy is only written after a live load and verify; failures restore it. Offline scenarios: `bash infra/prod/hardening/firewall/test-update-cloudflare-ips.sh`.

Review fixes (Codex review of `289df8826`):

- The live check fails when `inet shipde_edge` is missing or `dormant`.
- The complete, ordered input chain must equal the shipped chain rendered from `ADMIN_IFACE` and `WIREGUARD_PORT` in the installed `nftables.conf` (no WireGuard rule when the define is absent). The loose allowlist is gone; the test checks the template against `nftables.conf`.
- The include and last good copy are written through a same-directory temp file, flushed and renamed. Recovery stages the last good copy, checks it with `nft -c` and loads it before it replaces the include; a rejected copy or load leaves the include as it was.
- The timeout budget uses Cloudflare's documented 125 s default proxy read timeout and keeps the 524 unknown-outcome note.

## API rollout readiness follow-up (2026-12-11)

- Add the systemd slot and sandbox, bounded consecutive readiness and unauthenticated liveness checks before Caddy reload, selector rollback, and passive transport failure detection.
- Exercise the probe with local fake upstreams; use staging for the real Caddy/systemd cutover and document rollback in the operations runbook.
