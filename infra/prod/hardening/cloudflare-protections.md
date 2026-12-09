# Cloudflare protections runbook

These are the edge controls in front of the origin. They come on top of the TLS, origin authentication and cache design in [phase-4-tls-cdn.md](../phase-4-tls-cdn.md). Replace `app.example.vn` and `api.example.vn` with `WEB_HOST` and `API_HOST`. Record every rule's ID and version in the release record. Start each new rule in **Log** mode for a day where the plan allows it, then switch it to its final action.

Plan notes: rule counts, rate-limit periods and the managed rulesets depend on the plan. Free gives one rate-limiting rule (10 s period) and the Free Managed Ruleset. Pro and above add the Cloudflare Managed Ruleset, OWASP and Super Bot Fight Mode. The numbers below fit Pro. On Free, merge the `/auth/*` and `/api/v1/*` limits into one rule and rely on the API throttle for the rest.

## 0. Baseline settings (both hosts)

- SSL/TLS: **Full (strict)**, Minimum TLS 1.2, TLS 1.3 on, **Always Use HTTPS** (or a host-scoped redirect), Authenticated Origin Pulls on with **your own** uploaded certificate. Configure all of these as in phase-4.
- Turn on HSTS only after both hosts have served HTTPS cleanly for a week: `max-age=15552000`, no `preload` until you are sure.
- Leave **Security Level** at Medium. Turn **Browser Integrity Check** on for the Web host only (see rule 6 for the API host).
- Network: **WebSockets** off unless a feature needs them. **0-RTT** off, because replayable early data must not reach POST routes.

## 1. WAF managed rules: on

1. **Security → WAF → Managed rules.** Deploy the **Cloudflare Managed Ruleset** (Free: the Free Managed Ruleset) on both hosts with default actions.
2. Pro and above: deploy the **OWASP Core Ruleset** at paranoia level 1 with score threshold _Medium_, action **Log** for 48 h. Review `Security → Events` for false positives on `/api/v1/*` JSON bodies, then switch to **Block**. Add a narrow exception, by path plus rule ID, rather than lowering the whole set.
3. Leave **Exposed credentials check** on for `/auth/login`.

## 2. Unknown hosts and `*.workers.dev`: block

The origin already closes unknown Host and SNI requests. Blocking them at the edge keeps that traffic off the origin entirely.

- **Custom rule "only our hosts"** (first in order):
  `not http.host in {"app.example.vn" "api.example.vn"}` → **Block**.
  If you add more proxied hostnames, such as a marketing site on another origin, list them here.
- **Workers and Pages.** If the account has Workers, disable the `workers.dev` route on each one (**Workers → Settings → Domains & Routes → workers.dev: Disable**). Do the same for Pages `*.pages.dev` previews of anything that calls the API. Make sure no Worker `fetch()`es the origin by IP. A Worker is reachable on `workers.dev` independently of your zone's WAF.
- No Cloudflare customer other than you can present your own AOP client certificate, so pointing their zone at your IP fails at the ingress.

## 3. Rate limiting (coarse edge layer)

The API enforces precise per-user, per-shop and per-IP budgets (`ThrottleGuard`, PR #1400 / TASK-FOUND-03). The edge rules only absorb floods before they cost origin CPU, so they are deliberately looser than the API's limits. Use **IP** as the counting characteristic (Cloudflare uses the real viewer IP). These match the edge limits recommended with #1400.

| Order | Name               | Expression                                                                                            | Rate                                 | Action, duration          |
| ----- | ------------------ | ----------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------- |
| 1     | auth burst         | `http.host eq "api.example.vn" and starts_with(http.request.uri.path, "/auth/")`                      | 20 requests / 1 min (Free: 5 / 10 s) | Block 10 min (Free: 10 s) |
| 2     | recipient tracking | `http.host eq "api.example.vn" and starts_with(http.request.uri.path, "/api/v1/recipient-tracking/")` | 60 / 1 min                           | Managed Challenge 10 min  |
| 3     | API flood          | `http.host eq "api.example.vn" and starts_with(http.request.uri.path, "/api/v1/")`                    | 600 / 1 min                          | Block 1 min               |
| 4     | Web flood          | `http.host eq "app.example.vn" and not starts_with(http.request.uri.path, "/_next/static/")`          | 300 / 1 min                          | Managed Challenge 1 min   |

- Carrier webhooks (`/api/v1/carrier-webhooks/*`): skip rules 1 to 3 with a custom **Skip** rule that matches the carriers' published source ranges, if they publish any. Otherwise give them their own higher limit. A blocked webhook means a lost status update. The API rejects webhooks it cannot verify.
- Shops behind one office NAT share one IP. If support tickets show 429s from a known office IP, raise rule 3 for that IP list instead of for everyone.
- Watch **Security → Events** for the rule IDs during the first week, and tune the thresholds from real p99 traffic per IP.

## 4. Bot protection

- **Free plan: Bot Fight Mode.** It challenges traffic Cloudflare classifies as automated, and **it cannot be skipped by WAF rules**. Carrier webhook callers and any server-to-server client are automated. Turn it on only after you have confirmed in staging that webhooks from every live carrier still arrive. If they do not, leave it off and rely on rules 1 to 4.
- **Pro and above: Super Bot Fight Mode.** Definitely automated → **Managed Challenge** on the Web host. Verified bots → Allow. Static resources → off. Add a WAF custom rule that **skips** Super Bot Fight Mode for `/api/v1/carrier-webhooks/*` and for API calls that carry an `Authorization` header (already authenticated clients). JavaScript detections → on.

## 5. Under attack: procedure

Signs: Cloudflare analytics show a sudden rise in requests or 5xx; the origin CPU is pinned; Caddy logs show `/health/ready` withdrawals; the API throttle logs many 429s from many IPs.

1. **Confirm** it is traffic and not a bad deploy. Compare with the release time, and check `Security → Events` and the top paths, IPs and ASNs.
2. **Web host:** add a configuration rule `http.host eq "app.example.vn"` → Security Level **I'm Under Attack**. Do **not** set it zone-wide: the interstitial JavaScript challenge breaks the JSON API, mobile clients and carrier webhooks.
3. **API host:** tighten instead. Lower rule 3 to 120 requests per minute, and switch rule 1 to Block for 1 h. Add a temporary custom rule for the attacking ASN, country or path, with **Managed Challenge** for browsers and **Block** for API paths.
4. If the origin itself is hit directly, the IP has leaked. The firewall already drops non-Cloudflare traffic. Ask the provider for upstream DDoS filtering if bandwidth is saturated, then follow the IP rotation in [origin-ip-hiding.md](origin-ip-hiding.md).
5. **Communicate:** post on the status page, and give support a note that logins may see a challenge.
6. **Stand down:** remove the temporary rules once traffic has been normal for 1 h. Keep a record of which rule IDs were added and removed, with timestamps.

## 6. Country and ASN rules (optional)

Use these only when the data supports them. Ship De's merchants and recipients are mainly in Vietnam, but carriers, payment providers and travelling users are not.

- **Challenge, not block:** `http.host eq "api.example.vn" and starts_with(http.request.uri.path, "/auth/") and ip.src.country ne "VN"` → **Managed Challenge**. Note that a challenge on a JSON endpoint fails the request, so the web app's login page must show the error clearly.
- **Hosting ASNs on auth:** challenge logins from large cloud and VPS ASNs, for example `ip.src.asnum in {14061 16509 24940 63949}`. Real merchants rarely log in from a data centre.
- **Never** geo-block `/api/v1/carrier-webhooks/*` or recipient tracking links: SMS and email links are opened from anywhere.

## 7. Caching: immutable static assets only (as designed)

Follow the Cache Rules in [phase-4-tls-cdn.md](../phase-4-tls-cdn.md#configure-cloudflare-caching-and-compression) exactly:

- The default for both hosts is **bypass**.
- One **Eligible for cache** exception covers anonymous `GET`/`HEAD` requests to the exact release-manifest paths under `/_next/static/`, with no query, no `Cookie` and no `Authorization`. Caddy marks those `public, max-age=31536000, immutable` and everything else `no-store`.
- No "Cache Everything" page rule, no APO, no caching of HTML or of `/api/*`, and no stale-while-error. A private response in the shared cache is a data leak.

## Acceptance (staging first)

- Create a temporary proxied record `probe.example.vn` pointing at the origin: `curl -s -o /dev/null -w '%{http_code}\n' https://probe.example.vn/` → 403 from rule "only our hosts" (the event shows the rule ID). Delete the record afterwards.
- Twenty-five `POST /auth/login` requests in one minute from one test IP: the API answers 429 first (app throttle), and then the edge blocks with Cloudflare's 429 page. Requests from a second IP are unaffected.
- One webhook from each live carrier arrives while Bot Fight Mode / Super Bot Fight Mode and the rate rules are on.
- `cf-cache-status` is `BYPASS` or `DYNAMIC` for API, auth, HTML and `/api/admin/shops`, and `HIT` only for a manifest static asset after warm-up.
