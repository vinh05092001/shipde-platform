# FEAT-SEC-01 — Let a shop set how long each kind of personal and file data is kept

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-SEC-01` |
| Feature ID | `FEAT-SEC-01` |
| Status | `IN_PROGRESS` |
| Delivery order | 133, S11, Reporting, billing and administration |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged sessions (`FEAT-AUTH-06`), RBAC (`FEAT-RBAC-01`) and the shop profile (`FEAT-ORG-01`). |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03); `MIMI` (Slice B, 2026-12-06; under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A later deletion job will act on these periods, so a wrong or foreign value would remove a shop's data too early; a leaked value tells another shop nothing sensitive. |
| Allowed paths | Slice C: `apps/api/src/security-headers.ts`, `apps/api/src/security-headers.supertest.spec.ts`, `apps/api/src/main.ts`, `apps/web/next.config.mjs`, `apps/web/src/tests/next-security-headers.test.ts`, `apps/web/src/proxy.ts`, `apps/web/e2e/browser-content-policy.spec.ts`, `apps/web/e2e/settlement-periods.responsive.spec.ts`, `apps/web/e2e/admin-shop-create.responsive.spec.ts`, `apps/web/e2e/claim-policies-rates-alias-a11y.spec.ts`, `apps/web/e2e/search.spec.ts`, `apps/web/e2e/onboarding.responsive.spec.ts` and `apps/web/e2e/return-scan-handoff.responsive.spec.ts` (Axe preload compatibility only), `apps/web/src/app/admin/shops/new/page.tsx` (landmark only), this Work Item. Slice B: `apps/web/src/features/privacy-retention/**`, `apps/web/src/app/settings/privacy/**`, `apps/web/src/tests/retention-policies.test.ts`, `apps/web/e2e/retention-policies.interactions.spec.ts`, this Work Item, its register row and one TRACEABILITY row. A1 (merged): `apps/api/src/privacy/**`, `apps/api/src/app.module.ts`, `apps/api/src/body-parsers.ts`, `apps/api/src/cors.ts`, `apps/api/src/cors.supertest.spec.ts`, `apps/api/test-manifest/690-retention-policies.txt`, `prisma/schema.prisma`, `prisma/migrations/20261206420000_feat_sec_01_retention_policies/`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/{openapi,index}.ts`. Slice B read-only follow-up: `apps/web/e2e/cod-ledger-harness.ts` (`serve()` permissions option only). |
| Reviewer | Operator standing authorization (2026-12-05) — self-review at exact pushed head while Codex is on quota cooldown |
| Branch | `feat/feat-sec-01-b-retention-ui` |
| Implementation checkout | Slice B: `.worktrees/20261206-mimi-delivery` from `origin/main` at `8a26cee3c`. A1: `.worktrees/sec01-a1` from main `2c1042bb`. |
| Pull Request | A1 merged. Slice B pending, proposed title `[FEAT-SEC-01] Slice B: per-shop data retention policies UI (/settings/privacy)`. |

## Business outcome

A shop owner can set, for each kind of data Ship Dễ keeps (recipient details on source orders, raw import files, generated exports and evidence media), how many days it is kept, or leave it without automatic deletion. Staff who view the shop configuration can see the current periods, and every change is audited. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [Security and privacy](../docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-SEC-01: minimize, mask, export, retain and delete. |
| [Security and privacy](../docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md) | Retention is configurable and documented; deletion is audited. |
| [Data lifecycle, Retention](../docs/04-data/DATA-LIFECYCLE-IMPORTS.md) | Retention periods are configuration plus policy, not hardcoded; deletion keeps required audit metadata and financial lineage. |
| [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Shop configuration: owner full, finance view; delete/export large PII dataset: owner or authorized data administrator. |
| [Vertical slice plan](../docs/07-ai-build/VERTICAL-SLICE-PLAN.md) | Slice 11: retention/export/delete workflows. |
| [API conventions](../docs/05-api-integrations/INTERNAL-API.md) | Session-derived tenant, canonical errors with correlation id. |

## Preconditions and dependencies

No retention configuration exists on main. Recipient masking on reads (`pii:unmask`) is already merged in orders, search and exports, so masking is not part of this item's first slice. The drafts purge (`FEAT-COM-08`) and export maintenance (`FEAT-COM-05`) keep their own fixed windows; they are not changed here.

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them.

1. **D1 — A1 is configuration only.** A1 stores and shows periods. Nothing is deleted or anonymized; the deletion job, the data export and the audited delete request are later slices. A period therefore has no effect on data until A2 ships.
2. **D2 — Closed data classes.** `SOURCE_ORDER_PII`, `IMPORT_RAW_FILES`, `EXPORT_FILES`, `EVIDENCE_MEDIA`. The audit log is not a class: it is immutable and must outlive any deletion. A database CHECK mirrors the set; a new class needs a contract change.
3. **D3 — Period shape.** Whole days from 30 to 3650, or `null` for no automatic deletion (the default for a class never set, so no legal period is hardcoded). The value must be written as an integer literal: `90.0`, `9e1` or `365.00000000000001` are rejected although `JSON.parse` turns them into integers, and a key that appears twice (also through a `\u` escape) is rejected because `JSON.parse` keeps only the last one.
4. **D4 — One PUT per class.** `PUT /api/v1/privacy/retention-policies` with `{data_class, retention_days}` sets one class; the class is in the body, not the path, so no path decoding can bypass the canonical 404/400 envelope. PUT is naturally idempotent: an unchanged value returns 200 and writes no audit row, so no Idempotency-Key is needed. A class without a row already has the period `null`, so setting it to `null` writes neither a row nor an audit row. The web origin may send `PUT` (it is in the CORS allowed methods).
5. **D5 — Permissions.** Reading uses `iam:shop_view` (finance and ops view the shop configuration); setting uses `iam:shop_config` (owner). No new permission and no role change. Settings are shop-wide and hold no branch or warehouse data, so no branch or warehouse scope applies. The session's own shop (set by the session guard) must be non-null and equal to the resolved actor's shop, because the RBAC resolver fills the actor's shop from the user and skips the comparison for a session without one; otherwise 403 before the body is examined or any row is read.
6. **D6 — Consistent reads and writes.** The GET re-reads session (status, expiry and inactivity limit), user and grant with ordinary reads in the same RepeatableRead transaction as the rows (the shared non-locking reader), so it takes no row locks. The PUT runs in READ COMMITTED: it locks the shop row, then re-authorizes with `RbacService.lockAndAuthorizeActor`, then reads the current value; under READ COMMITTED each statement after the lock sees a value another writer committed while this one waited. A unique `(merchant_id, data_class)` index backs it; a residual collision returns 409 CONFLICT (retryable).
7. **D7 — Errors and caching.** The module's catch-all filter passes through only an error with string `code` and `message` and boolean `retryable`, rebuilds `fields` from string field/code/message only, maps other 4xx by status (`HTTP_ERROR` otherwise), any 5xx to 503 and non-HTTP errors to 500 with one structured log line naming only the error class (a non-UUID correlation id is logged as `withheld:<uuid>`). A 401 SESSION_INVALID without `next_action` gets `LOGIN`. Every response, success or error, is written with `res.end` and `Cache-Control: private, no-store`, so Express adds no ETag and a conditional GET never gets 304. Every body sent to the route is read by a route-scoped reader registered in `applyBodyParsers` before the global JSON parser, so that parser never sees it. The reader never answers: it records a malformed, non-JSON or non-UTF-8 PUT body, a GET body that claims JSON and is malformed, or any body over 1 KB, and the controller reports it as the canonical 400 or 413 (with no-store) only after 401 and 403; `Content-Length` is read as a decimal number.
8. **D8 — Audit.** Each change writes one `AuditLog` row in the same transaction with old and new `{data_class, retention_days}`; the request correlation id is stored only when it is a UUID. No free text is accepted, so none can reach the audit trail.

## Author boundary and scope

In scope: the table and migration, `GET` and `PUT /api/v1/privacy/retention-policies`, OpenAPI and generated contract types, unit and HTTP + PostgreSQL tests.

Out of scope: any deletion or anonymization, personal data export, delete requests, retention screens, changes to existing purge jobs and any per-branch setting.

## Business rules and edge cases

- The tenant comes only from the session; a body carrying `merchant_id` or any other key is rejected with 400 and nothing is written.
- Validation errors name the field and never echo submitted values.
- The GET always returns the four classes in contract order; an unset class has `retention_days`, `updated_by` and `updated_at` null.
- Setting `null` turns automatic deletion off again and is audited like any change.

## API, event and data impact

New table `retention_policies` (additive migration, unique `(merchant_id, data_class)`, CHECK on class and range). New operations `listRetentionPolicies`, `setRetentionPolicy` and schemas `RetentionDataClass`, `RetentionPolicy*` in OpenAPI; generated types exported from `@shipde/contracts`. No outbox event, job or change to an existing operation.

## WHERE (key files)

- `apps/api/src/privacy/retention.controller.ts:33` — routes, guards, permission per route, session tenant, no-store responses.
- `apps/api/src/privacy/retention.service.ts:42` — snapshot read with in-transaction session recheck; locked, re-authorized set with audit.
- `apps/api/src/privacy/retention-input.ts:39` — strict body: closed keys, duplicate keys and integer literal checked on the raw text.
- `apps/api/src/privacy/retention-body-parser.ts:64` — route-scoped body reader that flags body problems for the controller, registered in `applyBodyParsers`.
- `apps/api/src/cors.ts:17` — `PUT` allowed for the web origin.
- `apps/api/src/privacy/retention.filter.ts:46` — catch-all canonical error envelope.
- `prisma/migrations/20261206420000_feat_sec_01_retention_policies/migration.sql:1` — table, unique index, CHECK constraint.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-SEC-01-01 | A1. An owner reads the defaults, sets a class twice to the same value, then to null, and a viewer reads. | Four classes with null by default; 200 with the stored value and no-store, no ETag; one audit row per actual change with old and new value; the viewer sees the stored periods. | integration, HTTP + PostgreSQL |
| AC-SEC-01-02 | A1. A body with an unknown key, unknown class, out-of-range, non-integer literal or duplicate key, malformed or oversized JSON. | 400 VALIDATION_ERROR naming the field (413 when oversized) without echoing values; nothing is written. | unit table + integration |
| AC-SEC-01-03 | A1. No session; a set without the configuration grant; a read without the view grant. | 401 or 403 canonical error with meta.correlation_id and no data. | integration, HTTP |
| AC-SEC-01-04 | A1. Another shop's owner reads and sets its own periods. | It sees only its own (all null at first); its change does not alter the first shop's values or audit rows. | integration, HTTP + PostgreSQL |
| AC-SEC-01-05 | A1. A session without a shop (or bound to another shop than the user's current one) calls either route, also with a malformed or oversized body. | 403 FORBIDDEN before the body is validated or the service is called; the body problem is reported only to a bound session. | unit, controller + reader |
| AC-SEC-01-06 | A1. A handler fails with a non-HTTP error; a canonical error carries extra field data; a SESSION_INVALID has no next_action. | 500 INTERNAL_ERROR without detail and one class-only log line; fields rebuilt without values; next_action LOGIN added. | unit, exception filter |
| AC-SEC-01-07 | Slice B. Shop owner opens `/settings/privacy`, inspects all four retention classes, sets whole days (`30..3650`) via `PUT /api/v1/privacy/retention-policies`, and turns automatic deletion back off (`null`). | Displays all four classes with current periods and timestamps, explicitly notes immutable audit logs are excluded, updates via strict integer or `null` PUT, and passes axe 0 violations. | unit + Playwright Chromium + axe |
| AC-SEC-01-08 | Slice B. Read-only viewer receives `403` on PUT, unauthorized user receives `403` on GET, out-of-range days blocked client-side, and `401` session expiry. | Out-of-range days disable submit with inline alert; `403` on PUT shows safe warning without raw server text; `403` on GET shows `ForbiddenPanel`; `401` ends session cleanly via `SessionScreen`. | unit + Playwright Chromium + axe |

## UI states

Shop settings privacy & retention screen (`/settings/privacy`, Slice B):
- **Overview banner**: clarifies immutable audit logs are excluded from automatic deletion and whole-day bounds (`30..3650` or off).
- **Four data-class cards**: `SOURCE_ORDER_PII`, `IMPORT_RAW_FILES`, `EXPORT_FILES`, `EVIDENCE_MEDIA`, each showing current badge (`Không tự động xóa` or `N ngày`), last updated timestamp, whole-day input with quick presets (`90d`/`180d`/`365d`/`730d`), save button, and one-click disable (`null`).
- **Access & session states**: `LoadingPanel`, `ForbiddenPanel` (403 GET), safe warning banners for `403` PUT / `409` / `400` with `CorrelationId`, `ErrorPanel` with retry, and `401` session end via `SessionScreen`.

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Retention settings (merged) | Table, GET/PUT API, contract, AC-01…06. |
| A2 — Retention enforcement | Scheduled job that anonymizes recipient PII and removes files past their period, skipping evidence linked to an open case or claim and keeping audit metadata and financial lineage; audited per run. |
| A3 — Data export and delete requests | Owner-requested personal data export and audited delete request for a recipient (RBAC "Delete/export large PII dataset"). |
| B — Screen (this branch) | Retention section in shop settings at `/settings/privacy` (AC-07…08). |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write the A1 tests and observe RED on the unit rows.
- [x] T03 — Implement the module, migration and contract; unit rows GREEN.
- [x] T04 — Isolated gate ran the HTTP + PostgreSQL suite and A1 merged.
- [x] T05 — Slice B: implement `/settings/privacy` UI (`retention-api.ts`, `RetentionPoliciesPanel.tsx`, `app/settings/privacy/page.tsx`), unit tests (`retention-policies.test.ts`), and Playwright Chromium + axe suite (`retention-policies.interactions.spec.ts`).

## Constitution check

- [x] Every query filters by the session `merchant_id`; the client cannot supply a tenant.
- [x] Session, RBAC and permission guards on every route; cross-tenant negative test per endpoint.
- [x] Audit metadata is structured; no free text is accepted.
- [x] No money values, external calls or hardcoded legal periods.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/privacy/retention.unit.spec.ts src/privacy/retention-order.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-SEC-01-02 | `apps/api/src/privacy/retention.unit.spec.ts` | RED with the raw literal and duplicate-key checks removed: `actual: undefined, expected: 'retention_days'` for `90.0`. GREEN: pass. |
| AC-SEC-01-05, AC-SEC-01-06 | `apps/api/src/privacy/retention.unit.spec.ts` | GREEN: pass. |
| D5–D6 tenant and session checks | `apps/api/src/privacy/retention-order.unit.spec.ts` | On 4e5a502e the three new synthetic tests failed on the missing GET session merchant, the PUT policy read before session validation, and the ID-only update. After repair, all 12 retention unit tests passed. |
| Review round 1 (AC-SEC-01-05, D4, D7, CORS) | `apps/api/src/privacy/retention-order.unit.spec.ts` | RED on head 4c8d0454 with the fixes stashed, 5 of 5 fail: shopless session `actual: [200,'OK'], expected: [403,'FORBIDDEN']`; malformed PUT answered by the reader `actual: 400, expected: undefined`; malformed GET body `actual: undefined, expected: 'invalid_json'`; unset class set to null `actual: ['create','audit'], expected: []`; CORS PUT `actual: false`. GREEN: 5 of 5 pass. |
| AC-SEC-01-01…04 | `apps/api/src/privacy/retention.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Runs from `apps/api/test-manifest/690-retention-policies.txt` with an injected DATABASE_URL in the isolated gate. |
| AC-SEC-01-07…08 | `apps/web/src/tests/retention-policies.test.ts`, `apps/web/e2e/retention-policies.interactions.spec.ts` | Unit tests verify `30..3650` / `null` parsing and closed-schema `RetentionPolicy` decoding (rejecting `AUDIT_LOGS` and mismatched audit pairs); Playwright Chromium + axe suite verifies loading 4 classes, PUT update + disable to `null` + axe 0 violations, `403` PUT safe warning, `403 ForbiddenPanel`, and `401` session end. |
| Slice C (HTTP Security Headers) | `apps/api/src/security-headers.supertest.spec.ts`, `apps/web/src/tests/next-security-headers.test.ts` | Verified `X-Powered-By` disabled on both API and Web, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Resource-Policy: same-site`, and production-only `Strict-Transport-Security`. Also ran `security:secrets`, `security:semgrep`, and `security:trivy` (0 findings). |
| Slice D (CDN Static Cache Headers) | `apps/web/next.config.mjs`, `apps/web/src/tests/next-security-headers.test.ts` | Verified `compress: true`, immutable 1-year `Cache-Control` for `/_next/static/:path*`, and 1-day SWR cache for `/favicon.ico` while preserving `no-store` on private tracking and invite routes. |
| Slice C (production document CSP) | `apps/web/src/proxy.ts`, `apps/web/e2e/browser-content-policy.spec.ts` | Next production build and serial Chromium passed. Verified distinct response nonces, matching bootstrap script nonces, client navigation to sign-in, a synthetic MFA challenge, private no-store documents, no-referrer on invite and immutable static bundles. The policy retains inline style attributes for existing components and allows the configured HTTP(S) API origins plus Google Fonts. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-SEC-01 --file docs/product-spec/work-items/FEAT-SEC-01.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/privacy/retention.unit.spec.ts src/privacy/retention-order.unit.spec.ts src/privacy/retention.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the HTTP suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval. Round 1 (head 4c8d0454): FAIL, 1 P0 + 4 P1 (shopless session inherits the user's shop; reader body errors precede the 403; null on an unset class audited; malformed GET body bypasses the envelope; CORS blocks PUT); all five fixed in the next commit, see Verify & RED.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

Periods have no effect on data until A2. The HTTP + PostgreSQL suite and the migration were not executed locally. GET calls `assertLiveSession` and the tenant-pinned `RbacService.getActorPermissions` in the policy snapshot. PUT calls `assertLiveSession` after the locked authorizer and before reading the current policy.

The follow-up production build passed six serial Chromium checks across the nonce policy, settlement and admin shop creation. Axe uses media-only preloading so the audit does not inject stylesheet tooling into production documents. Shop creation labels its local navigation inside the shared application shell.

## Read-only retention verification

Saving a period needs `iam:shop_config`, so a view-only role such as OPS_CSKH (`iam:shop_view`) only got a 403 from "Lưu thời hạn". The panel now reads the shell permissions. Without `iam:shop_config` it shows the current periods with one "Chỉ xem" line, and the day inputs, presets, "Tắt tự động xóa" and "Lưu thời hạn" are disabled. A new Chromium case serves only `iam:shop_view` and asserts the disabled controls and that no request other than GET is sent. The existing owner cases now grant `iam:shop_config` through the harness `serve()` permissions option.
