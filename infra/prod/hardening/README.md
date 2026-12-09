# Self-hosted origin hardening pack

This pack answers the owner's three questions for the self-hosted Linux server: how to keep it from being attacked, how to stop the timeouts, and how to stop exposing the server IP. It builds on the traffic path already designed in [phase-4-tls-cdn.md](../phase-4-tls-cdn.md):

```text
viewer ─► Cloudflare (WAF, rate limits, Full strict) ─► TLS ingress :443 (Cloudflare IPs only, AOP client cert)
       ─► Caddy 127.0.0.1:{EDGE_PORT} ─► Nest 127.0.0.1:3001 / Next 127.0.0.1:3000 ─► PostgreSQL, Redis, MinIO on loopback
admin  ─► WireGuard / Tailscale ─► SSH (keys only)
```

| Question                         | Short answer                                                                                                                                                                                                                                                                                             | Document                                                                                               |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Hide the server IP               | Proxy every DNS record. Publish no origin record and no public certificate for the origin. Mail goes through a provider. The ingress refuses unknown SNI and Host. Rotate the IP once if it was ever exposed.                                                                                            | [origin-ip-hiding.md](origin-ip-hiding.md)                                                             |
| Stop attacks reaching the server | Port 443 accepts Cloudflare ranges only, refreshed daily. Every other inbound packet drops. SSH runs over a VPN with keys only. All data services, the API and the worker listen on loopback, and the API and worker units refuse to start without the firewall. Units run sandboxed as a non-root user. | [admin-access.md](admin-access.md), [firewall/](firewall/), [systemd/](systemd/), [ssh/](ssh/)         |
| Stop attacks at the edge         | Managed WAF rules, coarse rate limits on top of the API throttle (#1400), bot protection that spares carrier webhooks, an under-attack procedure that does not break the API, and unknown hosts blocked.                                                                                                 | [cloudflare-protections.md](cloudflare-protections.md)                                                 |
| Stop the timeouts                | Inner hops give up first (Caddy 150 s outlasts the 120 s request-path transactions, so it never errors while one can commit; app work under 50 s; 30 s SQL; 10 s carrier). Node 65 s > Caddy 60 s keep-alive. Long jobs go to the worker.                                                                | [timeout-budget.md](timeout-budget.md), [postgres/](postgres/), [ingress/](ingress/nginx-ingress.conf) |

## Order of work on a fresh server

1. **Admin access first:** VPN, named admin keys, the sshd drop-in, fail2ban, unattended upgrades ([admin-access.md](admin-access.md) §1 and §5). Keep the provider console open.
2. **Firewall:** run `update-cloudflare-ips.sh` once, then load `nftables.conf` and enable the timer (§2).
3. **Data services on loopback:** PostgreSQL with the role timeouts in [postgres/roles-timeouts.sql](postgres/roles-timeouts.sql), Redis and MinIO (§3).
4. **Application units:** the `shipde` user and the sandboxed API, worker and web units (§4). Runtime variables come from [../README.md](../README.md). The API timeout variables are listed in `.env.example` (`HTTP_*_TIMEOUT_MS`, `API_JSON_BODY_LIMIT_BYTES`, `DB_*_TIMEOUT_MS`).
5. **Caddy and the TLS ingress:** the shipped [Caddyfile](../Caddyfile) and the sample [ingress](ingress/nginx-ingress.conf), with the Cloudflare Origin CA certificate and your own Authenticated Origin Pulls certificate.
6. **Cloudflare:** the DNS checklist ([origin-ip-hiding.md](origin-ip-hiding.md) §1 to §3), then the rules in [cloudflare-protections.md](cloudflare-protections.md), then the bounded public acceptance in phase-4.
7. **After go-live:** check DNS-history exposure and rotate the IP if needed (§5 of the IP checklist).

## Client IP: one header, one source

Rate limits and audit need the real viewer address. The contract is defined by PR #1400 (TASK-FOUND-03, "Client IP binding"). This pack ships its edge side, with the same Caddyfile lines as #1400:

- Only Cloudflare can reach the ingress: the nftables allow-list plus the AOP client certificate.
- The ingress passes Cloudflare's `CF-Connecting-IP` unchanged and blanks `X-Forwarded-For`, `X-Real-IP`, `Forwarded` and `True-Client-IP`. A viewer-supplied copy of `CF-Connecting-IP` never survives Cloudflare, because Cloudflare overwrites it. The ingress itself never adds one.
- Caddy trusts `CF-Connecting-IP` only from `EDGE_TRUSTED_PROXIES` (default loopback: the ingress), so the value always comes from a Cloudflare range. It strips `CF-Connecting-IP` and **overwrites** `X-Real-IP` and `X-Forwarded-For` with that one `{client_ip}`. It never deletes `X-Real-IP`. Any other peer is identified by its socket address.
- Nest reads `X-Real-IP` only when the socket peer is in `TRUSTED_PROXY_CIDRS` (#1400, default loopback: Caddy); `X-Forwarded-For`, `Forwarded` and Express `req.ip` are never used for client identity. Each viewer therefore gets its own rate-limit bucket, and a client that sends `X-Real-IP` or `CF-Connecting-IP` itself is still identified by the address Cloudflare saw.

Keep the ingress on the same host as Caddy. If it moves off-host, set `EDGE_TRUSTED_PROXIES` to its exact address, as #1400 documents.

## What is verified here and what is not

- `bun infra/prod/verify-edge.mjs` with native Caddy 2.11.9 checks the Caddyfile: the transport timeouts, the unknown-Host connection close, the `X-Real-IP` / `X-Forwarded-For` overwrite from a trusted `CF-Connecting-IP`, and all earlier routing invariants.
- `LISTEN_HOST` (API and worker bind address) is covered by `apps/api/src/environment-mode.unit.spec.ts`: production defaults to `127.0.0.1` and refuses wildcards and hostnames.
- `firewall/update-cloudflare-ips.sh` was exercised with `DRY_RUN=1` against the live Cloudflare lists: success, unchanged, fetch failure keeps the last good list, a malformed list is rejected, and there is no last good list on the first run. `bash firewall/test-update-cloudflare-ips.sh` runs 41 offline checks against stubbed `curl`, `cp` and a stateful stubbed `nft`. They include: the script's chain template equals `nftables.conf`; a dormant or missing table; an extra unrestricted 443 rule, SSH on a public interface, a missing VPN rule, a wrong WireGuard port and reordered rules; the Tailscale variant; a stale live CIDR that is re-applied (or fails if it persists); prefix bounds, malformed IPv6 and host bits; `nft -c` failure, a truncated last good copy and a failed restore load each leaving the include untouched; interrupted writes leaving the old files intact; and dry runs. The real `nft list` output format has not been checked on a Linux host.
- The nftables ruleset, systemd units, sshd drop-in, fail2ban jail, nginx ingress and PgBouncer sample have **not** run on a Linux host in this change. Validate them on the server with the commands in each document (`nft -c`, `sshd -t`, `nginx -t`, `systemd-analyze verify` and `systemd-analyze security`, `fail2ban-client -t`) before enabling them.
