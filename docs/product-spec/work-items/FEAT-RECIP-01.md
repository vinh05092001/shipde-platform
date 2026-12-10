# FEAT-RECIP-01 — A recipient follows their parcel through a protected link, seeing only what they need

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-RECIP-01` |
| Feature ID | `FEAT-RECIP-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 68, S05, Tracking, recipient and exceptions |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Builds on the merged `FEAT-TRK-04` Slice A1 tracking read (current state, freshness, event order, in-snapshot session re-check), sessions, RBAC (`FEAT-RBAC-01`, `FEAT-RBAC-02` grants) and the order read scope rule (`FEAT-SRC-01`). |
| Assigned author | `GEMINI` (Slice B2), `CODEX` (Slice B1), `CLAUDE` (Plan + Slice A1) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | HIGH. The read is public: a leaked or guessable link, or a view carrying too much, exposes a parcel and its recipient to anyone. Issuing is a write that must respect shop and warehouse scope. No carrier call, no money. |
| Allowed paths | `apps/api/src/recipient/**`, one import and one module line in `apps/api/src/app.module.ts`, the guard registration in `apps/api/src/body-parsers.ts`, the `assertLiveSession` export in `apps/api/src/tracking/tracking-actor.ts`, `prisma/schema.prisma` (one model, two back-relations), `prisma/migrations/20261207000000_feat_recip_01_tracking_links/**`, one rate-limit method in `apps/api/src/auth/rate-limit.service.ts`, `apps/api/test-manifest/780-recipient-tracking-link.txt`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-recip-01-b2-verified` |
| Implementation checkout | `.worktrees/recip01` from main `2aaac0b7`. Delivery checkout `.worktrees/recip01-delivery` on `feat/feat-recip-01-a1-delivery` started at `4c94d8427be04accd273fca13d896bf8046d46b1` and incorporated main through `a1a66458c13b2ad145071280e95466f6e6040be8`. |
| Pull Request | #788. Proposed title `[FEAT-RECIP-01] Slice A1: protected recipient tracking links with a minimum-data public view`. |

## Business outcome

A shop's staff send the recipient one link. Opening it, without an account or app, the recipient sees which carrier has the parcel, where it is in its journey and how recent that news is, and nothing else: no shop internals, no contact data, no money. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [Actors](../docs/01-product/ACTORS-PERSONAS.md) (RECIPIENT: only the token/OTP-scoped shipment)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-RECIP-01: signed link or OTP, minimum necessary data. |
| [Security NFR](../docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md) | Recipient tracking exposes the minimum via signed link/OTP; no token or unmasked recipient PII in logs; rate limit public tracking routes. |
| [Data dictionary](../docs/04-data/DATA-DICTIONARY.md) | Recipient contact and address are Restricted. |
| [ADR-008](../docs/06-architecture/ADR.md) | Web/PWA recipient experience first, channel-neutral API (DEC-007). |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | `/tracking`: timeline/current state and recipient-safe view. |
| [FEAT-TRK-04](FEAT-TRK-04.md) | D2 current state, D4 freshness and the event order are reused unchanged. |

## Preconditions and dependencies

`shipments` and `shipment_events` exist on main; FEAT-TRK-04 A1 (merged) supplies `currentState`, `freshnessState`, `EVENT_ORDER`, `TRACK_PERMISSION` and the in-snapshot session re-check. This slice adds one table, `recipient_tracking_links`, by an additive migration.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is the signed link, issue and read.** The catalog allows "signed link or OTP". A1 delivers the link end to end: staff issue it, the holder reads it. OTP step-up, revocation by staff and the recipient page are later slices. The per-IP rate limit on the public route moved into A1 (D8, review round 1).
2. **D2 — Stored, opaque token rather than a stateless signature.** A link is 32 random bytes (256 bits, base64url, 43 characters). Only its SHA-256 is stored (unique, CHECK 64 lowercase hex); the token is returned once, at issue. A stored row can be revoked or expired without a server-wide signing secret, and a database leak does not yield working links.
3. **D3 — Lifetime.** 14 days from issue, measured on the database clock. Each issue creates a new link; earlier links stay valid until they expire (no idempotency key: a repeated issue only adds a link to the same shipment).
4. **D4 — Who may issue.** `shipment:track_exceptions` (RBAC "Track/view exceptions"; no new permission) and the same branch/warehouse read scope as getTracking (`orderScopes`, `orderOrigin`, `orderInScope`, unchanged). It is a write: in one RepeatableRead transaction the session is re-checked (ACTIVE, not revoked, expiry and the shared inactivity limit), then `lockAndAuthorizeActor` locks the actor, role and permissions; permission is decided before the id is looked at. The link and its `RECIPIENT_LINK_CREATED` audit row are written in that transaction. Foreign, missing, out-of-scope and malformed ids get the same 404 with one `RECIPIENT_LINK_DENIED` row.
5. **D5 — Minimum necessary data.** The public view holds the carrier code, the waybill masked to its last four characters (fully masked up to eight: the holder is not verified as the recipient), the canonical current status and its time, the freshness state, at most 50 canonical events (status and time) newest first with `events_truncated`, and the link expiry. No shipment, order, shop, branch or warehouse id, no recipient contact, no money, no raw carrier text (it can name people) and no raw payload.
6. **D6 — One answer for every bad link.** Malformed, unknown, expired and revoked tokens all give 404 `RESOURCE_NOT_FOUND`; a malformed token never reaches the database. The link, shipment, events and clock are read in one RepeatableRead snapshot, and the shipment and events only through the link's own shop. Public reads write no audit row (no actor; a row per view would let anyone fill the audit log).
7. **D7 — Transport.** Both routes use the merged catch-all `/orders` filter (canonical envelope, `meta.correlation_id`, class-only logging). Responses are written with `res.end` and `Cache-Control: private, no-store` (no ETag, no 304); the public view also sends `Referrer-Policy: no-referrer` and `X-Robots-Tag: noindex`. Neither route takes a body: a route-scoped guard registered in `applyBodyParsers` answers any body with the canonical 400 without reading it. An undecodable path value (`%FF`) is rewritten to a fixed unknown value before routing, so it gets the canonical 404 instead of Express's 400. Audit rows keep a correlation id only in UUID form. Express serves HEAD with the GET handler, so the body guard covers HEAD on the public route too (review round 1).
8. **D8 — Rate limit on the public read (review round 1).** SECURITY-NFR requires rate limiting of public tracking routes, and A1 already exposes one. Each read first consumes a per-client-IP slot (120 per 60 seconds, generous for carrier-grade NAT) through the shared `RateLimitService` atomic consume (Redis sorted set, in-memory fallback when Redis is not configured, fail closed when it is configured but unusable), before any token lookup or database transaction. Beyond it the answer is 429 `RATE_LIMITED` (retryable) with `Retry-After`, canonical envelope and no-store. Client IP is `extractClientIp` as elsewhere.

## Author boundary and scope

In scope: `POST /api/v1/shipments/{id}/recipient-links`, `GET /api/v1/recipient-tracking/{token}`, the `recipient_tracking_links` table, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

Out of scope: OTP step-up, staff revocation and listing of links, per-token or per-link limits, sending the link by SMS/Zalo/email, the recipient web page, recipient actions (FEAT-RECIP-02).

## Business rules and edge cases

- The tenant of an issue comes only from the session; the tenant of a read comes only from the stored link.
- A shipment naming neither branch nor warehouse can be shared only by tenant-wide users (as getTracking).
- A link stops working at `expires_at` exactly (`expires_at <= now` is expired).
- A shipment without events shows its stored status with `current_status_at` null and freshness `NO_EVENTS`.

## API, event and data impact

New operations `createRecipientTrackingLink` and `getRecipientTracking` (the latter `security: []`, 429 `RateLimited` declared), schemas `RecipientTrackingLink`, `RecipientTrackingLinkResponse`, `RecipientTracking`, `RecipientTrackingResponse`; generated types exported from `@shipde/contracts`. New table `recipient_tracking_links` (merchant and shipment FKs with cascade, unique token hash, CHECKs on hash shape, expiry after creation and revocation after creation). No event, no change to another operation. `assertLiveSession` becomes an export of `tracking-actor.ts` (unchanged).

## WHERE (key files)

- `apps/api/src/recipient/recipient-link.controller.ts:47` — staff issue route, guards, permission, 201 without ETag.
- `apps/api/src/recipient/recipient-link.controller.ts:65` — public read route, no session, privacy headers.
- `apps/api/src/recipient/recipient-link.service.ts:93` — live session, locked actor, scope, link and audit in one transaction.
- `apps/api/src/recipient/recipient-link.service.ts:142` — token shape, hash, snapshot read and the single 404.
- `apps/api/src/recipient/recipient-view.ts:58` — the minimum-data view and waybill masking.
- `apps/api/src/recipient/recipient-guards.ts:38` — undecodable path rewrite; `:59` body-free guard (GET and HEAD).
- `apps/api/src/auth/rate-limit.service.ts` — `checkRecipientTrackingLimit`, the per-IP consume (D8).
- `prisma/migrations/20261207000000_feat_recip_01_tracking_links/migration.sql` — table, CHECKs, indexes, FKs.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-RECIP-01-01 | A1. A user with shipment:track_exceptions and scope issues a link. | 201 with a 43-character token, link id and expiry 14 days on; only the SHA-256 is stored; one RECIPIENT_LINK_CREATED audit row without token or hash; no-store, no ETag. | unit + integration, HTTP + PostgreSQL |
| AC-RECIP-01-02 | A1. Anyone opens a live link, without a session. | 200 with carrier, masked waybill, canonical current status, freshness, canonical events and link expiry; no ids, contact, money, raw text or payload; no-store, no-referrer, noindex. | unit + integration |
| AC-RECIP-01-03 | A1. Out-of-scope, foreign, unknown or malformed shipment ids; malformed, unknown, expired or revoked tokens. | Issue: the same 404 RESOURCE_NOT_FOUND, one denial audit row, no link. Read: the same 404 RESOURCE_NOT_FOUND; `%FF` is never echoed. | unit + integration |
| AC-RECIP-01-04 | A1. No session, a role without the permission, a body on either route (including HEAD on the public route), a revoked session, too many public reads from one IP. | 401 UNAUTHENTICATED, 403 FORBIDDEN before any lookup, 400 VALIDATION_ERROR, 401 SESSION_INVALID with next_action LOGIN, 429 RATE_LIMITED with Retry-After before any lookup; all canonical with meta.correlation_id and no-store. | unit + integration |

## UI states

No UI in A1. The recipient page (loading, live, stale, final, expired-link and error states) is Slice B and consumes `getRecipientTracking`; the staff "share tracking link" action on SCR-SHIP-01 consumes `createRecipientTrackingLink`.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Signed link, issue and read (this branch) | Table, issue, public minimum view, contract, AC-01…04. About 450 production lines including contract. |
| A2 — Control | Staff revoke and list links; optional OTP step-up before contact-bearing actions. |
| B — Screens | Recipient web/PWA page; share action on the shipment screen. |

- [x] T01 — Record D1–D7 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on unit rows.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [x] T05 — Review round 1 fixes: HEAD body guard, per-IP rate limit on the public read (D8).
- [x] T04 — Run the HTTP suite against isolated PostgreSQL and Redis. All eight HTTP tests passed on the delivery remerge.

## Constitution check

- [x] Issue filters by the session `merchant_id` and the actor's grants; read filters by the link's stored `merchant_id`; no client-supplied tenant.
- [x] Session, RBAC and permission guards on the staff route; cross-tenant negative test. The public route is guarded by the token alone, by design (D1), and rate limited per IP (D8).
- [x] Tokens are never stored, logged or audited; audit rows hold ids, expiry and a UUID correlation id only.
- [x] No money field is returned; no external call.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/recipient/recipient.unit.spec.ts src/recipient/recipient-limit.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-RECIP-01-03 | `apps/api/src/recipient/recipient.unit.spec.ts` | RED with the `orderInScope` check removed: the other warehouse's shipment got a link instead of 404. GREEN: pass. |
| AC-RECIP-01-03 | `apps/api/src/recipient/recipient.unit.spec.ts` | RED with the expiry comparison removed: the expired link returned the view instead of 404. GREEN: pass. |
| AC-RECIP-01-01, 02, 04 | `apps/api/src/recipient/recipient.unit.spec.ts` | GREEN: 9 of 9 pass. |
| AC-RECIP-01-04 (round 1, HEAD) | `apps/api/src/recipient/recipient-limit.unit.spec.ts` | RED before the fix: HEAD with `content-length: 2` or chunked passed the body guard (status 0, expected 400). GREEN: 400 after the guard lists GET and HEAD. |
| SECURITY-NFR (round 1, D8) | `apps/api/src/recipient/recipient-limit.unit.spec.ts` | RED before the fix: the 121st read from one IP reached the token lookup; an unusable Redis store did not reject. GREEN: 429 RATE_LIMITED with Retry-After, lookup count unchanged; fail closed with no lookup. 12 of 12 unit tests pass. |
| AC-RECIP-01-04, D8 | `apps/api/src/recipient/recipient-limit.supertest.spec.ts` | 3/3 passed on the delivery remerge with PostgreSQL 16 and Redis 7.4.2. The limit ran before lookup, exhaustion returned 429 with Retry-After, and HEAD with a body returned 400. |
| AC-RECIP-01-01…04 | `apps/api/src/recipient/recipient.supertest.spec.ts` | 5/5 passed on the same isolated services after applying the repository migrations. Both HTTP suites and both unit suites ran with the four Bun commands in `apps/api/test-manifest/780-recipient-tracking-link.txt` against a frozen install of the merged source. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-RECIP-01 --file docs/product-spec/work-items/FEAT-RECIP-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/recipient/recipient.unit.spec.ts src/recipient/recipient-limit.unit.spec.ts src/recipient/recipient.supertest.spec.ts src/recipient/recipient-limit.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.

Review rounds:

| Round | Head | Verdict | Findings and fixes |
|---|---|---|---|
| 1 | `e9a3151c` | CHANGES_REQUIRED | P1 public route not rate limited → D8 per-IP limit consumed before the lookup, 429 RATE_LIMITED with Retry-After, OpenAPI 429. P1 HEAD bypassed the body guard → guard covers GET and HEAD. |
| 2 | pending | pending | — |
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Slice B1 — Public tracking page

| Field | Value |
|---|---|
| Status | `IN_PROGRESS` |
| Author / reviewer | Codex |
| Branch | `feat/feat-recip-01-b` |
| Base | `8fc5e12fc`, including merged A1 #788 |
| Allowed paths | `apps/web/src/app/recipient-tracking/[token]/page.tsx`, `apps/web/src/features/recipient-tracking/**`, the public-route entry in `apps/web/src/components/shell/AppShell.tsx`, the matching response headers in `apps/web/next.config.mjs`, `apps/web/e2e/live/recipient-tracking.live.ts`, this Work Item, its register and TRACEABILITY rows. |

The public page at `/recipient-tracking/{token}` calls the merged read operation directly from the browser so the API can still apply its per-client-IP limit. The call omits credentials, referrer and redirects. The page sends no-store, no-referrer and noindex headers. It uses the shared Vietnamese tracking labels and timestamps and shows only the carrier, masked code, canonical shipment status, freshness, canonical event times and expiry. An invalid token shape skips the API call. All API 404s use the same expired-link message. Rate-limited and temporary failures have a retry action. This slice keeps the staff share action for a separate Slice B2 and the recipient action form in FEAT-RECIP-02.

| Acceptance ID | Evidence |
|---|---|
| AC-RECIP-01-05 | Signed-out route displays the recipient projection with security headers, no Authorization or Referer, and no extra fields or staff navigation. Playwright RED on base: missing Referrer-Policy; GREEN on Next dev. |
| AC-RECIP-01-06 | API 503 supports retry. Subsequent 404 and malformed page token show the same unavailable message. No upstream details appear. |
| AC-RECIP-01-07 | Fresh, stale, final and empty timeline states render in Vietnamese. Desktop 1440×900 and mobile 390×844 were captured and visually inspected on the actual Next route with a loopback API fixture. ui-shot reported zero console errors, horizontal overflow and unlabeled buttons. |

Native Windows interaction evidence: from `apps/web`, set `SHIPDE_RECIPIENT_WEB_URL` to the running Next app, then run `bun run playwright test -c e2e/live/playwright.config.ts recipient-tracking.live.ts --workers=1` (3/3). Captures: `shipde-ops/shots/20261205-recip01b`.

## Slice B2 — Staff share public tracking link

| Field | Value |
|---|---|
| Status | `IN_PROGRESS` |
| Author / reviewer | Gemini (Slice B2) / Codex (independent review) |
| Branch | `feat/feat-recip-01-b2-verified` |
| Base | `e266bcd6a`, including merged A1 #788 and Slice B1 #1037 |
| Allowed paths | `apps/web/src/features/recipient-tracking/recipient-link-api.ts`, `apps/web/src/features/recipient-tracking/ShareTrackingLinkAction.tsx`, `apps/web/src/features/tracking/ShipmentTrackingScreen.tsx`, `apps/web/src/features/tracking/tracking-api.ts`, `apps/web/src/app/shipments/[id]/tracking/page.tsx`, `apps/web/next.config.mjs`, `apps/web/src/tests/recipient-link-share.test.ts`, `apps/web/e2e/recipient-link-share.interactions.spec.ts`, this Work Item, its register and TRACEABILITY rows. |

### Placement and future SCR-SHIP-01 reuse

The product specification names the future full shipment detail screen `SCR-SHIP-01` at `/shipments/:id`, which does not yet exist in the web app. Slice B2 does not claim `SCR-SHIP-01` exists and does not build that unrelated full detail screen. Instead, Slice B2 implements the self-contained reusable component `ShareTrackingLinkAction` (`apps/web/src/features/recipient-tracking/ShareTrackingLinkAction.tsx`) and mounts it in the existing authenticated shipment tracking detail screen `SCR-TRACK-01` (`/shipments/[id]/tracking`, `ShipmentTrackingScreen`), whose `getTracking` read already enforces `shipment:track_exceptions` and the matching branch/warehouse scope. When `SCR-SHIP-01` is implemented later, it can mount `ShareTrackingLinkAction` directly with `(token, shipmentId, carrierCode, trackingCode, onSessionInvalid)` without duplicating issue, validation, staleness or copy logic.

### Behavior and security contract

- **Deliberate confirmation & authorized ready shipment only:** The trigger button renders only when `getTracking` succeeded (`read && !error`) and is disabled during an active refresh. Opening the `Sheet` shows shipment scope, 14-day minimum-data visibility, and an explicit note that earlier links remain valid until expiration; opening/canceling never sends a `POST`.
- **Bodyless single-flight write & headers:** Confirmed issue sends `POST /api/v1/shipments/{id}/recipient-links` with no request body, no `Content-Type` header, `Authorization: Bearer <token>`, `cache: 'no-store'`, `referrerPolicy: 'no-referrer'`, and `redirect: 'error'`. `/shipments/:id/tracking` also sends `Cache-Control: private, no-store` and `Referrer-Policy: no-referrer`. Only one issue can be in flight at a time; uncertain failures (5xx, network, 400, off-contract 201) never auto-retry and offer no blind retry button.
- **Strict OpenAPI validation & in-memory copy:** Decodes `RecipientTrackingLinkResponse` against its closed schema (UUID `link_id`, matching `shipment_id`, exact 43-character base64url `token`, valid RFC 3339 `expires_at`, non-empty `meta.correlation_id`). Builds the same-origin `/recipient-tracking/{token}` URL purely in memory (never written to `localStorage`/`sessionStorage`, never logged or echoed in errors). Copies via `navigator.clipboard.writeText` with honest status feedback and falls back to focusing and selecting the labeled read-only input when clipboard access is unavailable or denied.
- **Staleness & auth/error handling:** Keyed by `(token, shipmentId)` plus request sequence and `AbortController` so dismissal, unmount, shipment switching, or cross-tab `shipde_token` replacement drops late responses and wipes any in-memory token without leaking tokens or lookup codes. `401` delegates to the shared `session-end.ts` recovery (`onSessionInvalid`); `403`, `404`, and temporary/uncertain failures render dedicated non-retrying states with `CorrelationId` only.

| Acceptance ID | Evidence |
|---|---|
| AC-RECIP-01-08 | Deliberate confirmation required before `POST /api/v1/shipments/{id}/recipient-links`; bodyless single-flight POST with `no-store`/`no-referrer`; strict 43-char token validation; same-origin `/recipient-tracking/{token}` URL copied from memory with accessible manual selection fallback; no token persisted in `localStorage`/`sessionStorage` or logged; earlier-links-stay-valid notice shown before and after issue. Unit RED→GREEN (`recipient-link-share.test.ts` + `shipment-tracking.test.ts`, 16/16) and Playwright (`recipient-link-share.interactions.spec.ts`, `--workers=1`, 11/11, OpenAPI stub validated with `contractErrors('createRecipientTrackingLink', 201, ...)` = `[]`, 0 axe-core violations). |
| AC-RECIP-01-09 | Stale responses across sheet dismissal, shipment switch, and cross-tab session change (both 201 and 401, plus pre-copy session change) are dropped without leaking tokens or lookup codes; `401` signs out only the asking session via `session-end.ts`; `403`, `404`, `503` and invalid 42-char 201 render dedicated non-retrying states without leaking server details; unauthorized `getTracking` hides the trigger. Verified in `recipient-link-share.test.ts` and `recipient-link-share.interactions.spec.ts`. |
| AC-RECIP-01-10 | Visual and craft gates passed: `bun C:/ShipDeWorker/npm/ui-audit.mjs . e266bcd6a` (5 changed web/ui files, 0 UI craft issues, 678 style/VND findings / 0 violations), `lint`, `typecheck`, `format:check`, `check-no-hardcode.mjs`, and `next build`. Compiled `next start` `/shipments/[id]/tracking` verified `Cache-Control: private, no-store` and `Referrer-Policy: no-referrer`, and rendered Desktop `1440×900` and Mobile `390×844` ready, confirm, and issued states were captured and visually inspected with 0 horizontal overflow and 0 console/page errors. |

## Residual limitations

The public route is limited per IP only (D8), not per token or link. Links cannot yet be revoked by staff (the column exists; A2 adds the action). The holder of a link is not verified as the recipient, which is why D5 masks the waybill.

- UI follow-up: the public recipient view uses an icon header, white sections, a semantic freshness badge and a single-column delivery timeline.
- The latest milestone, masked waybill, expiry and recipient-action feedback remain visible without exposing tokens or unprojected fields.
- Public read and action requests, link expiry, refresh recovery and idempotency are unchanged.
