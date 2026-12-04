# TASK-AI-279 — CI type-checks the API test files

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-279` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 406 |
| Base | `4eaa47da` |
| Difficulty | L2 |
| Risk | Tier B gate change, approved by the operator on 2026-12-04 (gate-config scope only for this item). The API `typecheck` script now also type-checks test files; no workflow, job name or required check changes. Test fixes are type-only except where a value was genuinely invalid (listed below). No production type is weakened. |
| Reuse Decision | IN_REPO: the API `tsconfig.json`, the existing `typecheck` turbo task (its inputs already include `tsconfig*.json`) and `tsgo` (`@typescript/native-preview`, TASK-AI-272). |
| Assigned author | Claude |
| Reviewer | Codex or Claude, independent, exact head |
| Branch | `task/ci-api-spec-typecheck` |
| Allowed paths | `apps/api/package.json`, `apps/api/tsconfig.spec.json`, `apps/api/src/**/*.spec.ts`, `apps/api/src/**/*.test.ts`, `apps/api/src/**/*-support.ts`, `apps/api/test-support/**`, `infra/docker/seed.ts` (return type only), this Work Item and its register row |

## Outcome

`apps/api/tsconfig.json` excludes `src/**/*.spec.ts` and `src/**/*.test.ts` (they must not be emitted by `build`), and
no other config type-checked them, so `bun run typecheck` and CI never saw type errors in API tests. On main
(`4eaa47da`) the test files had 90 type errors, for example `shipment-create.unit.spec.ts:34` (`shipment_id` missing
from a `ShipmentCreateCommand` fixture) and test `AppConfig` objects missing six required fields.

`apps/api/tsconfig.spec.json` extends the API config with `noEmit` and includes `src/**/*` (specs, `*.test.ts`, test
support files) and `test-support/**/*`. The API `typecheck` script runs `tsgo --noEmit` and then
`bun run typecheck:spec` (`tsgo -p tsconfig.spec.json`). CI already runs the API `typecheck` turbo task in
`current-application` (`turbo run ... typecheck --affected` on PRs, `bun run typecheck` on push and merge queue), so
no workflow changes. All 90 errors are fixed.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | `bun run typecheck` in `apps/api` type-checks every `*.spec.ts`, `*.test.ts` and test support file under `apps/api/src` and `apps/api/test-support`, and fails on a type error in any of them. | Mutation: a new `src/zz-red.spec.ts` with `const x: number = 'y'` makes `bun run typecheck` exit 1 |
| AC2 | The production check and build are unchanged: `tsgo --noEmit` and `build` still use `tsconfig.json`, which still excludes tests. | `apps/api/package.json` diff |
| AC3 | `bun run typecheck` in `apps/api` passes on this branch (RED on main: 90 errors with the same config). | Local run, PR verification table |
| AC4 | The fixes do not weaken production types and add no `@ts-ignore`/`@ts-expect-error`; casts are limited to test fixtures and mocks. Test assertions are unchanged except where noted below. | Diff review |
| AC5 | Every changed unit spec still passes with the same pass count. | `bun test ./src/<file>` for each changed unit spec |

## Notes

- Error categories found on main (90, in 27 test files and `infra/docker/seed.ts`): stale test `AppConfig` objects missing `MAX_IMPORT_FILE_SIZE_BYTES`,
  `ALLOWED_IMPORT_MIME_TYPES`, `MALWARE_SCANNER_ENABLED`, `MAX_ATTACHMENT_SIZE_BYTES`,
  `ATTACHMENT_DEFAULT_RETENTION_DAYS`, `BULK_ACTION_MAX_ITEMS` (8 supertests); services constructed with fewer
  arguments than their constructor (`BranchesService` x24, `SettlementPeriodsController`, `InvitationsService`);
  missing null/undefined guards; literal narrowing of mutable test state; out-of-scope identifiers; private members
  read in tests; `.ts` import extensions; `infra/docker/seed.ts` return type missing five counts it returns.
- Decision: the added `AppConfig` fields use the values the code falls back to when they are `undefined` (10 MB
  import limit, `text/csv` + `text/plain`, scanner off, 10 MB attachments, 90 days, 100 bulk items). None of these
  supertests read them, so behaviour is unchanged.
- Decision: a missing constructor dependency that the test never reaches is passed as `undefined as never` or
  `{} as never` (same runtime value as before).
- Genuine fixes (behaviour changes, test-only):
  - `session.supertest.spec.ts`: `ownerMfaUser` and `adminUser` were `const` inside `try`, so the `finally` cleanup
    referred to undeclared names and never ran. They are now declared before `try`; the cleanup runs.
  - `invitations.unit.spec.ts`: the Prisma mock had two `update` keys; the first was dead (the second always won)
    and is removed.
  - `statement-read-views.unit.spec.ts`: `{ import_id, merchant_id, ...warn }` set two keys that `warn` always
    overwrote; the dead keys are removed.
  - `onboarding.unit.spec.ts`: the actor had a `permissions` key that `ActorContext` does not have and nothing reads.
  - `shipment-create.unit.spec.ts`: the `ShipmentCreateCommand` fixture gets `shipment_id: null` like a real row.
- `'FINANCE'` is not a type error on main: the only `'FINANCE'` role in a supertest
  (`lists/user-list.supertest.spec.ts:154`) is a deliberately invalid query value; `rbac.constants.ts` has a
  `FINANCE` template role. Nothing to change.
- Limitation: `seed.ts` and `infra/docker/wait.ts` are outside the API package, so a change to them alone does not
  invalidate the turbo `typecheck` cache or mark the API as affected; the next API change or push to main checks them.

## WHERE (key files and lines)

- `apps/api/tsconfig.spec.json`: extends `tsconfig.json`, `noEmit`, includes `src/**/*` and `test-support/**/*`.
- `apps/api/package.json:11` `typecheck` runs `tsgo --noEmit && bun run typecheck:spec`; `:12` `typecheck:spec`.
- `.github/workflows/current-application.yml:112` (PR, `turbo run ... typecheck --affected`) and `:117`
  (push/merge queue, `bun run typecheck`) run it unchanged.
- `apps/api/src/session/session.supertest.spec.ts:218` cleanup users declared before `try`.
- `infra/docker/seed.ts:214` `seedDatabase` return type.

## Verification commands

```sh
cd apps/api
bun run typecheck
bun x oxlint
bun test ./src/branches/branches.unit.spec.ts   # and every other changed unit spec
bun tools/ai-brain/validate-work-item.js --wi TASK-AI-279 --file docs/product-spec/work-items/TASK-AI-279.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
cd apps/api && bun x tsgo -p tsconfig.spec.json
```

RED: on main with `tsconfig.spec.json` added, 90 errors in 28 files (27 test files and `infra/docker/seed.ts`, which a supertest imports). GREEN: 0 errors, and `bun run typecheck` runs it.

Hotfix after #921 merged (branch `task/fix-api-spec-typecheck`): main had 6 new spec errors from PRs merged meanwhile, `waybill-status.unit.spec.ts` TS2741 x4 (`MatchQuery.sourceOrderId`, #888) and `credential-lifecycle.supertest.spec.ts` TS18047 x2 (nullable `idempotency_key`, #915). The fix passes `sourceOrderId: null` and asserts the key is not null before the existing assertions; `tsgo -p tsconfig.spec.json` is back to 0 errors.
