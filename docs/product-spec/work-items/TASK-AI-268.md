# TASK-AI-268 — Audit rows keep a correlation id only when it is a UUID

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-268` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 396 |
| Base | `e2bff59d` |
| Difficulty | L2 |
| Risk | Tier B security fix: changes only what API audit rows store for the correlation id. Responses (`meta.correlation_id`, the `X-Correlation-ID` header), outbox rows, logs, schema, OpenAPI and contracts are unchanged. |
| Reuse Decision | IN_REPO: `isUuid` from `apps/api/src/orders/order-input.ts`, the UUID check the tracking, orders and support modules already use |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `fix/audit-correlation-uuid-only` |
| Allowed paths | `apps/api/src/audit/**`, the audit writes, supertest and unit fixtures listed under WHERE, `apps/api/src/tracking/tracking.unit.spec.ts`, `apps/api/test-manifest/985-audit-correlation.txt`, this Work Item and its register row |

## Outcome

The correlation middleware keeps any client `X-Correlation-ID` value of 8-128 characters from `[A-Za-z0-9_-]`
(`isValidCorrelationId` in `packages/config/src/index.ts`), so a client can send `0912345678` and it is accepted.
Many API audit writes stored that value verbatim: in `new_value` / `old_value` (`correlation_id`) or in `reason`
(`correlation_id:<id>`). FEAT-TRK-04's 404 audit (`tracking.service.ts`) was reported; a sweep of `apps/api/src` found
the same pattern in 27 more production files (56 audit writes in all). Audit rows are kept for years and read by staff, so a phone number or
other free text must not reach them.

House rule (already applied to logs and the admin-jobs outbox view): an audit row keeps the correlation id only when it
is a UUID, otherwise it stores null. It is never hashed, because short phone numbers are brute-forceable.

`apps/api/src/audit/audit-correlation.ts` adds `auditCorrelationId(value)` (the UUID unchanged, else null) and
`auditCorrelationReason(value)` (`correlation_id:<uuid>`, else null). Every audit write that stored the request
correlation id now goes through one of them. The value written for a UUID is unchanged, so existing readers (branch
activity's `eventCorrelation`, supertests that look rows up by a UUID correlation id) keep working.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | `auditCorrelationId` returns a UUID unchanged and null for a phone number, free text, a padded or suffixed UUID, an empty string or a non-string; `auditCorrelationReason` returns `correlation_id:<uuid>` or null. | unit: `apps/api/src/audit/audit-correlation.unit.spec.ts` |
| AC2 | FEAT-TRK-04's 404 audit stores `new_value.correlation_id = null` for `0912345678` and the UUID for a UUID. Observed failing on `origin/main`. | unit: `apps/api/src/tracking/tracking.unit.spec.ts` (TASK-AI-268 AC2) |
| AC3 | Every other audit write in `apps/api/src` that stored the request correlation id uses the helper; responses still echo the client's id unchanged. | Diff review against the WHERE list; unit: `apps/api/src/audit/audit-correlation.response.unit.spec.ts` (scope update and MFA reset echo the id in `meta.correlation_id` and in the stored replay body while the audit row holds null; claim policy draft metadata holds null) |
| AC4 | Supertests that looked audit rows up by a non-UUID correlation id now send a UUID, so they still find the row. | Diff review; the isolated gate runs them |
| AC5 | Type-check, lint, format and the unit specs of every touched module pass. | Verification commands below; 52 unit spec files, 0 failures |

## Notes

- Decision: `invitations.service.ts` is unchanged. It already writes `sanitizeCorrelationId(...)`, which keeps a UUID or
  generates a fresh one, so no client free text reaches its audit rows.
- Decision: the auth and session `logAudit` helpers pass `correlationId` only to the structured log, not to the audit
  row; logs follow the separate `logCorrelation` rule and are out of scope here.
- Decision: non-audit tables that store the correlation id (outbox events, MFA challenges, verification tokens, claim
  policy versions, attachment rows, notification deliveries) are out of scope: the bug and the house rule are about
  audit rows. The admin-jobs view already withholds a non-UUID outbox correlation id. Follow-up worth considering.
- Decision: the notification recovery audit `reason` keeps its text and writes `correlation=withheld` instead of a
  non-UUID id.
- Decision: the UUID is kept as sent (not lower-cased) so the audit row matches the response's `meta.correlation_id`.
- Decision (round 2): the helper is applied only where a value reaches `audit_logs`, including metadata objects built
  before the `auditLog.create` call (claim policy draft `metadata`). Response bodies, `meta.correlation_id` and the
  stored MFA-reset idempotent-replay body keep the request's id unchanged.

## WHERE (key files and lines)

- `apps/api/src/audit/audit-correlation.ts:9-17` the two helpers.
- `apps/api/src/tracking/tracking.service.ts:57` the reported FEAT-TRK-04 404 audit.
- `apps/api/src/orders/orders.read.service.ts:51` and `apps/api/src/support/support.read.service.ts:55` the same
  denial-audit pattern.
- `new_value` / `old_value` writes, all under `apps/api/src/`: `attachments/upload-audit.ts:82`,
  `bulk/bulk-scope.executor.ts:136`, `carrier-accounts/carrier-account-store.ts:102`,
  `carrier-accounts/carrier-accounts.service.ts:164`, `carrier-accounts/connection-test.service.ts:267` and `:289`,
  `drafts/drafts.service.ts:161`, `exports/exports.service.ts:115`, `orders/orders.create.service.ts:171`,
  `shipment-drafts/shipment-drafts.service.ts:139` and `:204`, `support/support.create.service.ts:86`,
  `users/me.service.ts:562`, `rbac/rbac.service.ts` (7 writes), `users/users.service.ts` (9 writes).
- `reason` writes, all under `apps/api/src/`: `attachments/upload-audit.ts:88`, `branches/activity/activity.service.ts:37`,
  `branches/branches.service.ts` (5), `carrier-accounts/carrier-profile.service.ts:55`,
  `claim-policies/claim-policies.service.ts:85` (metadata) and `:103`, `exports/export-audit.ts:34`, `imports/import-audit.ts:42`,
  `notifications/notifications.redeliver.ts:320`, `onboarding/onboarding.service.ts` (5),
  `raw-imports/raw-imports.service.ts:88`, `search/search.service.ts:426`, `shops/shops.service.ts:239`,
  `warehouses/warehouses.service.ts` (4).
- Supertest fixtures now sending a UUID: `apps/api/src/branches/branches.supertest.spec.ts:837`,
  `apps/api/src/imports/imports-upload.supertest.spec.ts:36`,
  `apps/api/src/notifications/notifications.inbox.supertest.spec.ts:94`, `apps/api/src/rbac/rbac.supertest.spec.ts:304`.
- Unit fixtures that asserted the old verbatim value: `apps/api/src/rbac/rbac.unit.spec.ts:2901`,
  `apps/api/src/shops/shops.unit.spec.ts:285`, `apps/api/src/attachments/upload.unit-support.ts:12` now send a UUID;
  `apps/api/src/bulk/bulk-scopes.unit.spec.ts:71` keeps its free-text id and now expects `correlation_id: null`.

## Verification commands

```sh
pnpm --filter @shipde/api typecheck
pnpm --filter @shipde/api lint
pnpm format:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/audit/audit-correlation.unit.spec.ts src/tracking/tracking.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/bulk/bulk-scopes.unit.spec.ts src/rbac/rbac.unit.spec.ts src/shops/shops.unit.spec.ts src/attachments/upload.unit.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/audit/audit-correlation.response.unit.spec.ts src/claim-policies/claim-policies.unit.spec.ts src/users/users.suspend-lock.unit.spec.ts src/users/users.scopes.unit.spec.ts src/users/users.unit.spec.ts
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi TASK-AI-268 --file docs/product-spec/work-items/TASK-AI-268.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/audit/audit-correlation.unit.spec.ts src/tracking/tracking.unit.spec.ts
```

RED: with `tracking.service.ts` as on `origin/main`, the TASK-AI-268 AC2 test fails (`new_value` holds
`{ correlation_id: '0912345678' }`). GREEN: on this branch both specs pass. Supertests run only in the isolated gate,
never against the shared services.

RED (round 2): with `users.service.ts` and `claim-policies.service.ts` as at `d71a3001`,
`audit-correlation.response.unit.spec.ts` fails 3 of 6: scope update and MFA reset return
`meta.correlation_id: null` for `customer_nguyen_0912345678`, and the claim policy audit `new_value` holds the raw id.
GREEN: 6/6 pass on the fix; with the related users, claim-policies, tracking and audit specs, 71 tests, 0 failures.

## Review rounds

| Round | Head | Verdict | Findings and fixes |
| --- | --- | --- | --- |
| 1 | `d71a3001` | CHANGES_REQUIRED | P1 `users.service.ts:1041` scope update response `meta.correlation_id` filtered: restored to the raw request id. P1 `users.service.ts:1795` MFA reset response and stored replay body filtered: restored. P1 `claim-policies.service.ts:85` audit metadata kept the raw id: now `auditCorrelationId`. Swept the 28 production files for both classes: no other response/replay meta uses the helper, no other audit write keeps the raw id. |
| 2 | pending | pending | |
