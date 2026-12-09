# Phase 4 operator runbook — public HTTPS and static-only CDN

**Release gate: awaiting approved host binding.** The human production owner authorizes the provider, both public hosts, the origin, the change window and the rollback target. `GOAL-PRODUCTION-READINESS-1` authorizes this local documentation. Complete the gates below in the release record before opening traffic. Cloudflare is a worked configuration for a future binding. If a different provider is selected, record its equivalent controls and pass the same acceptance checks.

## What the operator starts with

Native Caddy 2.11.9 passed synthetic loopback routing, cache policy, gzip, forwarding-header sanitization and readiness withdrawal and recovery. The fixture k6 checks passed 22/22 in smoke and 352/352 in stress. A separate native run used two built API and two built Next replicas with PostgreSQL, Redis and object storage and passed bounded load and API failover. Database and object restore receipts cover disposable targets. Public TLS, CDN cache hits and staging capacity each require evidence from the bound environment. [Edge and replica receipts](../../docs/product-spec/work-items/GOAL-PRODUCTION-READINESS-1.md) · [Load fixture](load/README.md) · [Database restore](recovery/README.md) · [Object restore](recovery/s3/README.md)

**Traffic path:** client → public CDN HTTPS endpoint → strictly authenticated HTTPS origin ingress → same-host HTTP loopback Caddy → private Web or API. The hosting operator supplies the TLS ingress in the same network namespace as Caddy. Caddy listens on `http://:{$EDGE_PORT}` bound to `127.0.0.1`, with `admin off`, `auto_https off`, `persist_config off` and `encode gzip`. Keep this listener, private services and health endpoints unreachable from public networks. [Shipped Caddyfile](Caddyfile)

| Request at Caddy                                                                                                                                | Shipped result                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WEB_HOST`, GET/HEAD `/_next/static/*`                                                                                                          | Strip `/_next/static` and serve files from `{$STATIC_ROOT:/dev/null}/next-static`. Only 200, 206 and 304 carry `public, max-age=31536000, immutable`. Missing files return 404 with `no-store`. |
| `WEB_HOST`, exact `/api/admin/shops`                                                                                                            | Proxy to Next. Its bridge uses the private API address for `/admin/shops`. Response is `no-store`.                                                                                              |
| `WEB_HOST`, other `/api` or `/api/*`, bare `/_next/static`, non-GET/HEAD under `/_next/static/*`, `/health`, `/health/*`, `/healthz`, `/readyz` | Edge 404 with `no-store`.                                                                                                                                                                       |
| All remaining Web paths                                                                                                                         | Proxy to Next with `no-store`, including pages, favicon, invite, tracking and unknown routes. Next determines their status.                                                                     |
| `API_HOST`, `/api/v1/*` or `/auth/*`                                                                                                            | Proxy to Nest with `no-store`. Caddy probes the private API at `/health/ready` every 2s, timeout 1s, requiring 200. A withdrawn upstream yields 503 with `no-store`.                            |
| Other API paths                                                                                                                                 | Edge 404 with `no-store`. Caddy's 5xx error handler emits 503 with `no-store`. Upstream HTTP responses handled normally by the proxy retain their status.                                       |
| Unmatched Host (direct-IP scans, unlisted names)                                                                                                | Caddy closes the connection without a response (`abort`); no upstream is contacted.                                                                                                             |

On private proxies Caddy removes incoming `Forwarded` and `CF-Connecting-IP`, overwrites `X-Real-IP` and `X-Forwarded-For` with one resolved client address (see [Client IP binding](#client-ip-binding-p0-1)), sets downstream `Cache-Control: no-store`, and removes `CDN-Cache-Control`, `Cloudflare-CDN-Cache-Control` and `Surrogate-Control`. Preserve those decisions through the ingress and CDN. [Routing and header fixture](verify-edge.mjs)

## Prerequisites and admission

1. **Hosting operator:** obtain approved distinct `WEB_HOST` and `API_HOST`, zone ownership, proxied host-to-origin mappings, origin SNI and expected Host for each route, and read access to redacted CDN/ingress telemetry. Record provider plan, rule versions, certificate owners and expiration alerts, previous bindings, propagation window and the rollback operator. Keep actual names and credentials in the restricted release system.
2. **Runtime operator:** record release SHA, base and output digests for API, worker, Web and assets from an approved build. The handoff deferred OCI packaging to an isolated Linux builder. Set the build-time `NEXT_PUBLIC_API_URL` to the approved HTTPS API origin, `FRONTEND_URL` to the exact HTTPS Web origin, and `API_BASE_URL` to the private Nest origin. Bind the private upstreams. Export only immutable Next build files to `STATIC_ROOT/next-static`. Keep their canonical paths and byte digests in the release manifest. Never reuse an immutable URL for different bytes. Retain previous assets for clients during rollout and rollback. [Environment contract](README.md)
3. **Release operator:** obtain green CI, independent review, UAT/security sign-off, a verified recovery point and scratch restore before migration. Provision PostgreSQL, Redis and object storage, runtime secret injection and production carrier settings. Apply forward-compatible migrations, start compatible backend and workers, publish assets, then deploy the matching Web build. [Release and rollback gates](../../docs/product-spec/docs/09-delivery/CI-CD-DEPLOYMENT.md)
4. **Before admitting either host:** from the private runtime, require 200 from each API and worker replica's own `/health/ready`. API checks PostgreSQL, Redis, storage and RBAC. Worker checks PostgreSQL, Redis and storage. Review separate replica drain/recovery and queue-completion evidence. Caddy may admit an upstream before its first probe. A passing liveness check alone cannot open admission. [API readiness](../../apps/api/src/health/health.service.ts) · [Worker readiness](../../apps/worker/src/health/health.service.ts)

## Bind TLS and preserve request identity

1. Stage the two CDN host mappings with admission closed. At the public edge require an active, publicly trusted certificate covering each exact host and a verified renewal path. Redirect plain HTTP to HTTPS on the same host, path and query before origin forwarding. In Cloudflare use **Always Use HTTPS** only for an approved whole zone, or a host-scoped Single Redirect for the two hosts. Clients send credentials only over HTTPS. [Edge certificates](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/) · [HTTPS redirects](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/always-use-https/)
2. Configure both origin connections as HTTPS on the approved TLS ingress. Select **Full (strict)** for both mappings. Install an in-date origin certificate with a complete trusted chain (public CA or Cloudflare Origin CA) covering the name Cloudflare validates. Check SNI, expected certificate name and HTTP Host for each route. Preserve the approved Web/API Host into Caddy. A Host override can also change origin SNI. Require strict validation to fail closed on expiry, name mismatch or an untrusted issuer. Rehearse these failures on isolated staging. [Full (strict)](https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/full-strict/) · [Origin rules](https://developers.cloudflare.com/rules/origin-rules/features/)
3. Authenticate the CDN **to** the ingress as well. Restrict the origin network path and require a zone-specific client certificate using Authenticated Origin Pulls for the approved zone (host-scoped equivalent on a shared zone). Configure ingress to require and validate it. Rehearse rejection of a missing client certificate privately. Track edge, origin and client certificate expiry, renewal, overlapping rotation and which operator verifies each leg after renewal. Cloudflare Origin CA expiry requires your own monitoring. [Authenticated Origin Pulls](https://developers.cloudflare.com/ssl/origin-configuration/authenticated-origin-pull/set-up/zone-level/) · [Origin CA](https://developers.cloudflare.com/ssl/origin-configuration/origin-ca/)
4. For forwarded application requests preserve method, path, query, body, `Host`, `Origin`, `Authorization` and `Cookie`. At the authenticated ingress discard viewer-supplied proxy identity. Cloudflare supplies `CF-Connecting-IP`; consume it only from the authenticated edge, normalize it there, and strip provider identity headers before the application boundary. Pin each accepted Host to its own routing identity. [Cloudflare request headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/)
5. Prove the forwarding contract **at each hop** in staging with synthetic identities, including the shorter Next → private Nest bridge. Shipped Caddy reconstructs `X-Forwarded-Host` and `X-Forwarded-Proto` from the direct peer, Host and local HTTP connection, and binds the client address as described in [Client IP binding](#client-ip-binding-p0-1). `TRUST_PROXY_HOPS=1` describes the shipped single-edge case for scheme only; it plays no part in client IP. Hold admission until the staging two-client check below passes on every alternate path. Preserve signed-in identity end to end in staging using disposable sessions. Run forwarding-header and failure tests there only. [Edge contract](README.md) · [Nest trust setting](../../apps/api/src/main.ts) · [Client IP consumer](../../apps/api/src/utils/ip.util.ts)

## Client IP binding (P0-1)

Rate limits (login, registration, OTP, invitations, recipient tracking, webhooks, the global API throttle) and audit IP hashes key on one client address. It is resolved once and passed down as a single overwritten header:

| Hop                 | Rule                                                                                                                                                                                                                                                                                   | Setting                                                                                                                                                                                                                                                                                                                                                |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| CDN → ingress       | Cloudflare sets `CF-Connecting-IP`. Only Cloudflare can reach the ingress (Authenticated Origin Pulls + origin network restriction), so a viewer cannot reach the ingress with its own value. The ingress forwards `CF-Connecting-IP` unchanged and must not add it on any other path. | Provider + ingress                                                                                                                                                                                                                                                                                                                                     |
| ingress → Caddy     | Caddy believes `CF-Connecting-IP` only when the TCP peer is in `trusted_proxies`; any other peer gets its socket address. `trusted_proxies_strict` is set.                                                                                                                             | `EDGE_TRUSTED_PROXIES` (space-separated CIDRs, default `127.0.0.1/32 ::1/128`: an ingress in the same network namespace)                                                                                                                                                                                                                               |
| Caddy → Nest / Next | Caddy deletes `Forwarded` and `CF-Connecting-IP`, then **overwrites** `X-Real-IP` and `X-Forwarded-For` with `{client_ip}`. Nothing is appended.                                                                                                                                       | Shipped `(private_proxy)` snippet                                                                                                                                                                                                                                                                                                                      |
| Nest                | `extractClientIp` reads `X-Real-IP` only when the socket peer is in `TRUSTED_PROXY_CIDRS`, and only a single valid IP literal; otherwise it uses the socket address. `X-Forwarded-For`, `Forwarded` and Express `req.ip` are never read for identity.                                  | `TRUSTED_PROXY_CIDRS` (comma-separated, default `127.0.0.1/32,::1/128`). Set it to the Caddy address as Nest sees it if Caddy is not on loopback. With `NODE_ENV=production` and the variable unset, the API logs one warning at startup; an `X-Real-IP` from an untrusted peer is ignored and logged at most once a minute (no addresses in the log). |

Safe-default reasoning: with defaults, only same-host processes can supply an identity, and the only same-host listener in front of Nest is Caddy, which always overwrites the header. If the ingress is moved off-host, set `EDGE_TRUSTED_PROXIES` to its exact address before admission; never set it to a broad private range shared with other tenants.

Staging acceptance (synthetic identities, no production traffic):

1. Through the CDN from two different client networks, send 11 failed logins from client A and 1 from client B within 15 minutes. A's 11th returns `429 RATE_LIMITED` with `Retry-After`; B's returns `401`.
2. From one client, send `X-Real-IP`, `X-Forwarded-For` and `CF-Connecting-IP` with forged values. The audit IP hash and rate-limit bucket match the client's real address.
3. Directly against the ingress without the CDN client certificate: the connection is refused.

Local fixture: `bun infra/prod/verify-edge.mjs` (with Caddy v2.11.9) checks the overwrite and the trusted `CF-Connecting-IP` path; `bun test ./src/utils/ip.util.unit.spec.ts` and `bun test ./src/auth/client-ip-login.supertest.spec.ts` in `apps/api` check the Nest side.

### API throttle (P0-2)

Nest applies `ThrottleGuard` (`apps/api/src/throttle/`) to every route before its own guards, using the shared Redis. Budgets per fixed window: anonymous 300/min per client IP; signed-in 120/min per user and 600/min per shop; list/search/tracking 60/min per user; export creation 10/hour per user, plus 50 per Vietnam calendar day per shop counted by `ExportsService` only after the export is authorized; platform admin overview/finance 20/min per admin; `/auth/*` 30/min per IP on top of the BR-AUTH limits, applied to signed-in callers too. IPv6 clients are keyed by their /64 (also for the password-login IP gate). Denials are `429 RATE_LIMITED` with `Retry-After`. `/health/*` and `/api/v1/carrier-webhooks/*` (own 120/min/IP limit) are exempt.

Redis outage choice: `/auth/*`, the password login IP gate and export creation **fail closed** (`503 SERVICE_UNAVAILABLE` / `429`, with `Retry-After`), because an unmetered credential or bulk-export endpoint is the abuse path. Every other route **fails open** and logs `Global throttle Redis unavailable` at most every 30 s, so a Redis outage does not take the console down; per-route limits that already fail closed (invitations, recipient tracking, webhooks, MFA) keep doing so. Alert on that log line.

Recommended edge limits in addition to the API throttle (provider configuration, not shipped): `/auth/*` 20 req/min/IP, `/api/v1/recipient-tracking/*` 60 req/min/IP, `/api/v1/*` 600 req/min/IP, and an IP allowlist for `/api/v1/carrier-webhooks/*`.

## Configure Cloudflare caching and compression

| In the provider configuration        | Operator action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Cache Rules**, in evaluation order | First bypass cache for both bound hosts on every request. Then add one narrower **Eligible for cache** exception on the Web host using the predicate below. Keep the default bypass effective for all other requests. Check later rules, Workers, redirects, rewrites and inherited zone settings for overrides. Unknown hosts have no application binding. [Rule precedence](https://developers.cloudflare.com/cache/how-to/cache-rules/order/)                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Static request predicate             | Match HTTPS + exact Web Host + GET/HEAD + canonical release-manifest path under `/_next/static/` + empty query + neither `Authorization` nor `Cookie` present. In the expression editor, match exact paths with `http.request.uri.path in {…}` and test header absence by key, including empty headers. Keep cache-key host and path aligned with the origin request. Publish only as many manifest paths as the plan can represent safely. Remaining paths stay bypassed. [Cache Rules](https://developers.cloudflare.com/cache/how-to/cache-rules/settings/) · [Rules language](https://developers.cloudflare.com/ruleset-engine/rules-language/functions/#has_key)                                                                                                                                                                                                    |
| Static response admission            | Enable Origin Cache Control. For eligible requests set Edge TTL to `bypass_by_default`, Browser TTL to **Respect origin**, and remove status TTL overrides. Honor Caddy's exact immutable header on 200/206 and on 304 revalidation of the same cached representation. Keep misses, errors, redirects, private or `no-store` responses, missing/unexpected cache headers and responses with `Set-Cookie` out of shared storage. Enforce this at the ingress or with a Cache Response Rule that sets `no-store` on exceptions before storage. Preserve `Set-Cookie` for its intended client. Disable stale error substitutions and custom error caching on these hosts. [Origin Cache Control](https://developers.cloudflare.com/cache/concepts/cache-control/) · [Response rule settings](https://developers.cloudflare.com/cache/how-to/cache-response-rules/settings/) |
| **Compression Rules**                | On the Web host's eligible compressible static JS/CSS, select **Custom** with `brotli` first and `gzip` second. Verify negotiation and `Vary: Accept-Encoding` at the viewer edge. A client asking only for identity gets unencoded bytes. Caddy offers gzip locally. Cloudflare negotiates the origin and visitor legs separately. Use a full 200 response for a compressible file several KiB in size. [Compression settings](https://developers.cloudflare.com/rules/compression-rules/settings/) · [Compression between hops](https://developers.cloudflare.com/speed/optimization/content/compression/)                                                                                                                                                                                                                                                             |

For the second Cache Rule, replace the bracketed values in the expression editor with the approved Web hostname and exact manifest paths. Include only files present in the immutable export. Test for header presence before lookup so a warm anonymous object cannot satisfy a credential-bearing request.

```text
ssl and http.host eq "<WEB_HOST>"
and http.request.method in {"GET" "HEAD"}
and http.request.uri.path in {"<manifest-path-1>" "<manifest-path-2>"}
and http.request.uri.query eq ""
and not has_key(http.request.headers, "authorization")
and not has_key(http.request.headers, "cookie")
```

Preview the effective rules before binding. Trace a manifest hit, an absent asset, the same asset with a Cookie or Authorization header, a query variant, a non-read method, a Web page, the admin bridge, an API route, an auth route and an unknown path ending in a static extension. Only the anonymous manifest hit may use shared cache. Use synthetic values in the simulator. Keep cache bypass active if the provider cannot prove the predicate or the response controls.

## Cutover and bounded public acceptance

After the hosting operator confirms the approved host binding, strict origin authentication, private readiness and staging identity proof, have the owner admit the bounded smoke from one approved client. Start with shared caching bypassed. Verify redirects, TLS and dynamic routing, then activate only the staged static exception and compression rule. Expand traffic after every check passes and the owner records the decision.

Use Python 3 and curl 7.84+ with Brotli and gzip support on a clean, approved client. Export the two bare hostnames from the authorized binding. Set `ASSET` and `ASSET_SHA256` from the release manifest, `MISSING_ASSET` to a confirmed absent path under the same prefix, and `WEB_ROOT_STATUS` to the expected anonymous Web root status from staging. Run the two Python blocks in order in the same interpreter, pausing at the activation step. A failed check stops acceptance. Curl uses its normal trust store, ignores user curl configuration and never follows redirects.

```python
import hashlib
import os
import re
import subprocess

def require(ok, message):
    if not ok:
        raise RuntimeError(message)

web, api = (os.environ[key] for key in ("WEB_HOST", "API_HOST"))
require(web.lower() != api.lower() and all(re.fullmatch(r"[A-Za-z0-9.-]+", h) for h in (web, api)),
        "Use the two approved, distinct bare hostnames")
asset, missing = (os.environ[key] for key in ("ASSET", "MISSING_ASSET"))
require(asset != missing and all(re.fullmatch(r"/_next/static/[A-Za-z0-9_./-]+", p)
                                 and ".." not in p.split("/") for p in (asset, missing)),
        "Select canonical static paths from the release checklist")
expected = os.environ["ASSET_SHA256"].lower()
require(re.fullmatch(r"[0-9a-f]{64}", expected), "Missing release SHA-256")
root_status = int(os.environ["WEB_ROOT_STATUS"])

def get(url, *options):
    return subprocess.check_output(["curl", "-q", "-sS", "--globoff", "--proto",
                                    "=http,https", "--connect-timeout", "5",
                                    "--max-time", "15", *options, url])

def probe(url, encoding="identity"):
    fields = ("%{http_code}", "%header{cache-control}", "%header{cf-cache-status}",
              "%header{age}", "%header{content-encoding}", "%header{vary}")
    data = get(url, "-H", "Accept-Encoding: " + encoding, "-o", os.devnull,
               "-w", "\\n".join(fields)).decode().split("\n")
    status, cache, edge, age, coding, vary = data
    print(status, cache, edge, age, coding, vary)
    return int(status), {d.strip().lower() for d in cache.split(",")}, edge, age, coding, vary

for host in (web, api):
    path = "/?phase=4"
    result = get("http://" + host + path, "-o", os.devnull, "-w", "%{http_code} %{redirect_url}")
    status, target = result.decode().split(" ", 1)
    require(status in {"301", "302", "307", "308"} and target == "https://" + host + path,
            "Redirect failed to preserve HTTPS host, path and query")

def check_bypass(host, path, expected_status):
    status, cache, edge, age, _, _ = probe("https://" + host + path)
    require(status == expected_status and "no-store" in cache
            and edge in {"BYPASS", "DYNAMIC"} and not age, "Unexpected status or cache admission")

check_bypass(web, "/api/admin/shops", 403)
check_bypass(api, "/api/v1/me", 401)
check_bypass(api, "/auth/mfa/status", 401)
check_bypass(api, "/health/ready", 404)  # Public denial of the private readiness path.
check_bypass(web, "/", root_status)
```

Confirm the bypass decision in provider telemetry. A single MISS cannot prove bypass. Verify both strict origin connections via authenticated ingress handshake records and correlated origin fetches for these uncached requests. A valid public certificate or a warm asset hit proves only the viewer leg.

**Activation step.** After those checks pass, enable the staged static exception and compression rule. On the same approved client run:

```python
url = "https://" + web + asset
for index, encoding in enumerate(("identity", "identity", "gzip", "br")):
    status, cache, edge, age, coding, vary = probe(url, encoding)
    require(status == 200 and cache == {"public", "max-age=31536000", "immutable"},
            "Unexpected static status or cache directives")
    require(coding.lower() == ("" if encoding == "identity" else encoding)
            and "accept-encoding" in {v.strip().lower() for v in vary.split(",")},
            "Wrong encoding or missing Vary: Accept-Encoding")
    if index == 1:
        require(edge == "HIT", "Confirm cache fill and point of presence before retrying")
    if index != 0:
        body = get(url, "--fail", "--compressed", "-H", "Accept-Encoding: " + encoding)
        require(hashlib.sha256(body).hexdigest() == expected, "Decoded bytes differ from release")
check_bypass(web, missing, 404)
```

For a cold release URL expect a fill followed by a HIT at the same point of presence. Accept an already warm HIT with provider evidence of its fill. Correlate Age and origin fetch counts. Use rule traces for authenticated bypass, unknown hosts, mutations and outage cases. Keep public verification to these anonymous reads, without signup, login, live tokens, tracking links, forged headers, induced failures or load. [Cloudflare cache responses](https://developers.cloudflare.com/cache/concepts/cache-responses/)

## Observe, roll back and close

- **During the window** compare both hosts with their pre-change baseline. Watch certificate validity/renewal on both TLS legs, client certificate failures, TLS handshake errors (including 525/526), redirects, origin latency/p95, 4xx/5xx/503, API/worker readiness, queue backlog/dead letters, webhook/provider health and unknown command outcomes. Break cache hits, bypasses and origin fetches down by route class. Page the hosting operator on any private HIT, unexpected content encoding/digest, Host or client identity mismatch. Page the runtime operator on readiness loss or an owner-defined error/latency threshold.
- **On failure** halt expansion. For suspected private caching, immediately bypass both hosts, disable the eligibility override, purge affected objects and variants within the approved scope, confirm purge completion and invoke the incident owner. Preserve redacted evidence. For TLS/identity/routing failures, withdraw the candidate and return traffic to the last approved strictly authenticated binding, or keep admission closed if none exists. Keep certificate validation and origin access controls enforced throughout.
- **Restore service** using the saved provider rules and compatible application digests, with previous immutable assets available. Retain the forward-compatible schema, audit and evidence records. Reconcile unknown external outcomes before replay. Recheck private readiness and repeat the bounded public checks on the approved restored binding. Reopen only with the human owner's decision.
- **Receipt:** record UTC window, approval reference, release SHA/digests, prior and active rule revisions, certificate validity/rotation evidence, private readiness, route-class/status/encoding/cache observations, digest comparison, monitoring owner and release or rollback decision. Use redacted host roles and correlation references. Omit request bodies, raw headers, cookies, tokens, IPs, tenant identifiers and private keys.
