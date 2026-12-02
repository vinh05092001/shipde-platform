# FEAT-RBAC-01-F1 — Map only database outages to 503 and send LOGIN on an invalid session in RBAC

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `FEAT-RBAC-01-F1` |
| Feature ID | `FEAT-RBAC-01` (follow-up; the register row leaves `feature_id` empty so the feature keeps one row) |
| Status | `READY_FOR_CODEX` |
| Delivery order | 383 |
| Base | `59cc015c` |
| Difficulty | L4 |
| Risk | HIGH: shared RBAC code used by every permission check (L4 per AGENT-OPERATING-RULES difficulty routing: RBAC). Only error mapping changes; grants, tenant scope and transactions are unchanged. |
| Reuse Decision | IN_REPO: `Prisma` error classes from `@prisma/client`; the transient code list already used by `apps/api/src/imports/import-recovery.ts` |
| Assigned author | Claude |
| Reviewer | Codex, strongest cross-family reviewer, independent, exact head; operator merge sign-off under D5 (L4) |
| Branch | `fix/feat-rbac-01-f1-error-mapping` |
| Allowed paths | `apps/api/src/rbac/rbac.service.ts`, `apps/api/src/rbac/db-connectivity.ts`, `apps/api/src/rbac/rbac.unit.spec.ts`, `apps/api/src/rbac/rbac-exception.filter.ts`, `apps/api/src/auth/canonical-exception.filter.ts`, `apps/api/src/carrier-accounts/carrier-accounts.service.ts`, `apps/api/src/carrier-accounts/carrier-accounts.service.unit.spec.ts`, this Work Item, its register row and its traceability row |

## Outcome

Several feature reviews found two defects in shared RBAC code. `getActorPermissions` turned every error while reading
the user, custom role or system role into a retryable 503 `SERVICE_UNAVAILABLE`, so a code defect told clients to
retry. `lockAndAuthorizeActor` threw 401 `SESSION_INVALID` without `next_action`, although the published
`SessionInvalid` response and `SessionGuard` send `next_action: "LOGIN"`. Now only database connectivity failures map
to 503, any other error becomes a canonical non-retryable 500 `INTERNAL_ERROR` at the RBAC boundary, and both
`SESSION_INVALID` throws carry `LOGIN`.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
| --- | --- | --- | --- |
| AC-RBAC-01-F1-01 | A permission read of the user, custom role or system role fails with a Prisma initialisation error, engine panic or code P1001, P1002, P1008, P1017, P2024, P2028 or P2034 | 503 SERVICE_UNAVAILABLE, retryable true | `rbac.unit.spec.ts` Finding 2 / BR-RBAC-02 (P1001) |
| AC-RBAC-01-F1-02 | The same read fails with any other error, such as a TypeError or Prisma P2002 | Canonical 500 INTERNAL_ERROR, retryable false, with meta.correlation_id on every route (never Nest's default body, never a retryable 503) | `rbac.unit.spec.ts` Finding 2 / BR-RBAC-02 (TypeError, P2002) |
| AC-RBAC-01-F1-03 | lockAndAuthorizeActor finds the caller's device session revoked, expired or missing | 401 SESSION_INVALID with next_action LOGIN, before any role or audit write | `rbac.unit.spec.ts` revoked and expired session cases |
| AC-RBAC-01-F1-04 | POST /api/v1/carrier-accounts fails before createAccount runs, such as in the authorization read | 500 INTERNAL_ERROR (503 only for a connectivity failure), without the unknown-outcome message or retry-with-same-key guidance | `carrier-accounts.service.unit.spec.ts` AC-RBAC-01-F1-04 |

## Notes

- Decision: the follow-up gets its own id `FEAT-RBAC-01-F1` (parent id plus `-F<n>`, like the `GOAL-AUTOCLAW-REPOS-<n>`
  children) instead of a `TASK-AI` id, because `TASK-AI` is the AI workflow group and this is product code.
- Decision: the system-role read in the same function had the same blanket 503 and gets the same mapping, so all
  three reads behave alike.
- Decision (review round 1): the RBAC service wraps a non-connectivity failure into `CanonicalApiException(500,
  'INTERNAL_ERROR', retryable false)` itself instead of rethrowing it, because `RbacExceptionFilter` and
  `CanonicalExceptionFilter` catch only `CanonicalApiException` and guards (`PermissionsGuard`) and controllers
  (`ShopsController`) call it outside any route catch, so a raw error reached Nest's default 500 body. The code is
  `INTERNAL_ERROR`, the code the other API filters use for a 500.
- Decision (review round 1): both filters now add `meta.correlation_id` (the middleware's id, or a new one also sent
  as the header), because `ErrorResponse` in OpenAPI requires `meta`. The change is additive to the body.
- Decision (review round 1): carrier connect sets `commandStarted` just before `createAccount`. Only a failure after
  that (including a lost acknowledgement) keeps 503 with the unknown-outcome message; an earlier failure rolled back
  and saved nothing, so it maps like any other request: 503 for connectivity, else 500. 500 is not added to the
  operation's OpenAPI responses, like the other unexpected-defect paths.
- Decision (review round 1): difficulty is L4 because the change is RBAC (AGENT-OPERATING-RULES difficulty routing),
  and the branch is renamed to `fix/feat-rbac-01-f1-error-mapping` so it contains the Work Item id (the old name
  was never pushed).
- Decision: only `PrismaClientKnownRequestError` codes count, not a `code` field on any object, so an unrelated error
  with a matching string cannot become a 503.
- Callers checked: `actorHasPermissions` (PermissionsGuard and service checks in addresses, branches, bulk, drafts,
  exports, onboarding, search, shops, support, users, warehouses), `attachments/return-scope.ts`,
  `branches/activity/activity.service.ts`, `carrier-accounts.service.ts` and `lockAndAuthorizeActor`. Callers that
  wrap the call in their own catch pass a `CanonicalApiException` through, so they now return the canonical 500.
- No supertest asserted the old behaviour; `rbac.supertest.spec.ts` is unchanged.

## WHERE (key files and lines)

- `apps/api/src/rbac/db-connectivity.ts:18-25` decides which errors are database connectivity failures.
- `apps/api/src/rbac/rbac.service.ts:105-124` maps a failed permission read; `:728`, `:745`, `:766` use it;
  `:862-877` add `next_action` LOGIN.
- `apps/api/src/rbac/rbac-exception.filter.ts` and `apps/api/src/auth/canonical-exception.filter.ts` add
  `meta.correlation_id`.
- `apps/api/src/carrier-accounts/carrier-accounts.service.ts:96`, `:118`, `:130-138` keep the unknown outcome only after
  the command started.
- `apps/api/src/rbac/rbac.unit.spec.ts:1901-1950` and `:3514`, `:3543`, and
  `apps/api/src/carrier-accounts/carrier-accounts.service.unit.spec.ts:121` cover the four criteria.

## Verification commands

```sh
pnpm --filter @shipde/api exec tsx --test src/rbac/rbac.unit.spec.ts
pnpm --filter @shipde/api exec tsx --test src/carrier-accounts/carrier-accounts.service.unit.spec.ts
pnpm --filter @shipde/api typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-RBAC-01-F1 --file docs/product-spec/work-items/FEAT-RBAC-01-F1.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --test src/rbac/rbac.unit.spec.ts
```

RED: with `rbac.service.ts` from the base and this branch's spec, 2 of 80 tests fail (the TypeError is turned into a
503, and SESSION_INVALID has no `next_action`). Round 1: with `carrier-accounts.service.ts` from `b46e5ea7`,
AC-RBAC-01-F1-04 fails (a retryable 503 with the unknown-outcome message). GREEN: 80 of 80 RBAC and 4 of 4 carrier
account unit tests pass on this branch.
