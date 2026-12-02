# FEAT-RBAC-01-F1 — Map only database outages to 503 and send LOGIN on an invalid session in RBAC

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `FEAT-RBAC-01-F1` |
| Feature ID | `FEAT-RBAC-01` (follow-up; the register row leaves `feature_id` empty so the feature keeps one row) |
| Status | `READY_FOR_CODEX` |
| Delivery order | 383 |
| Base | `59cc015c` |
| Difficulty | L2 |
| Risk | Tier B: shared RBAC code used by every permission check. Only the error mapping changes; grants, tenant scope and transactions are unchanged. |
| Reuse Decision | IN_REPO: `Prisma` error classes from `@prisma/client`; the transient code list already used by `apps/api/src/imports/import-recovery.ts` |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `fix/feat-rbac-01-error-mapping` |
| Allowed paths | `apps/api/src/rbac/rbac.service.ts`, `apps/api/src/rbac/db-connectivity.ts`, `apps/api/src/rbac/rbac.unit.spec.ts`, this Work Item, its register row and its traceability row |

## Outcome

Several feature reviews found two defects in shared RBAC code. `getActorPermissions` turned every error while reading
the user, custom role or system role into a retryable 503 `SERVICE_UNAVAILABLE`, so a code defect told clients to
retry. `lockAndAuthorizeActor` threw 401 `SESSION_INVALID` without `next_action`, although the published
`SessionInvalid` response and `SessionGuard` send `next_action: "LOGIN"`. Now only database connectivity failures map
to 503, other errors are rethrown, and both `SESSION_INVALID` throws carry `LOGIN`.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
| --- | --- | --- | --- |
| AC-RBAC-01-F1-01 | A permission read of the user, custom role or system role fails with a Prisma initialisation error, engine panic or code P1001, P1002, P1008, P1017, P2024, P2028 or P2034 | 503 SERVICE_UNAVAILABLE, retryable true | `rbac.unit.spec.ts` Finding 2 / BR-RBAC-02 (P1001) |
| AC-RBAC-01-F1-02 | The same read fails with any other error, such as a TypeError or Prisma P2002 | The original error is rethrown unchanged, so the caller's filter returns a 500, never a retryable 503 | `rbac.unit.spec.ts` Finding 2 / BR-RBAC-02 (TypeError, P2002) |
| AC-RBAC-01-F1-03 | lockAndAuthorizeActor finds the caller's device session revoked, expired or missing | 401 SESSION_INVALID with next_action LOGIN, before any role or audit write | `rbac.unit.spec.ts` revoked and expired session cases |

## Notes

- Decision: the follow-up gets its own id `FEAT-RBAC-01-F1` (parent id plus `-F<n>`, like the `GOAL-AUTOCLAW-REPOS-<n>`
  children) instead of a `TASK-AI` id, because `TASK-AI` is the AI workflow group and this is product code.
- Decision: the system-role read in the same function had the same blanket 503 and gets the same mapping, so all
  three reads behave alike.
- Decision: only `PrismaClientKnownRequestError` codes count, not a `code` field on any object, so an unrelated error
  with a matching string cannot become a 503.
- Callers checked: `actorHasPermissions` (PermissionsGuard and service checks in addresses, branches, bulk, drafts,
  exports, onboarding, search, shops, support, users, warehouses), `attachments/return-scope.ts`,
  `branches/activity/activity.service.ts`, `carrier-accounts.service.ts` and `lockAndAuthorizeActor`. Callers that
  wrap the call in their own catch (carrier accounts, bulk, export executor, activity filter) keep their own mapping.
  Routes without a catch-all filter return Nest's default 500 for a rethrown defect.
- No supertest asserted the old behaviour; `rbac.supertest.spec.ts` is unchanged.

## WHERE (key files and lines)

- `apps/api/src/rbac/db-connectivity.ts:18-25` decides which errors are database connectivity failures.
- `apps/api/src/rbac/rbac.service.ts:702`, `:725`, `:752` rethrow anything else; `:853-870` add `next_action` LOGIN.
- `apps/api/src/rbac/rbac.unit.spec.ts:1899-1943` and `:3507`, `:3536` cover the three criteria.

## Verification commands

```sh
pnpm --filter @shipde/api exec tsx --test src/rbac/rbac.unit.spec.ts
pnpm --filter @shipde/api typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-RBAC-01-F1 --file docs/product-spec/work-items/FEAT-RBAC-01-F1.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
pnpm --filter @shipde/api exec tsx --test src/rbac/rbac.unit.spec.ts
```

RED: with `rbac.service.ts` from the base and this branch's spec, 2 of 80 tests fail (the TypeError is turned into a
503, and SESSION_INVALID has no `next_action`). GREEN: 80 of 80 pass on this branch.
