# TASK-AI-262 — Let tests reach private Postgres, Redis and MinIO through environment variables

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-262` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 380 |
| Base | `8addb12a` |
| Difficulty | L2 |
| Risk | Low: test configuration only. Defaults are unchanged, so CI and the Docker gate behave as before. |
| Reuse Decision | IN_REPO: `createValidTestConfig()` in `packages/testkit/src/index.ts` and the existing `turbo.json` |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `feat/task-ai-262-env-test-endpoints` |
| Allowed paths | `packages/testkit/src/index.ts`, `turbo.json`, the database warning in `apps/api/src/api.test.ts`, the live-suite guard in `apps/worker/src/worker.test.ts`, this Work Item and its register row |

## Outcome

The pre-push gate can run without Docker. `createValidTestConfig()` takes `DATABASE_URL`, `REDIS_HOST`, `REDIS_PORT`
and `S3_ENDPOINT` from the environment and keeps today's localhost values as defaults. `turbo.json` passes those four
variables through to every task (turbo strict env mode otherwise drops them). A native gate can then point the
tests at its own private services on unique ports instead of the shared dev stack on 5433, 6379 and 9000.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | With the four variables unset, `createValidTestConfig()` returns exactly the previous values. | Review of the diff; CI on this head |
| AC2 | With the four variables set, the worker and API tests that make live connections use them and never touch 5433, 6379 or 9000. | Native gate runs on 92acd0f9: unpatched run fails the worker test after attempts to `::1:5433`; patched run passes `ai:check` with no connection to the shared ports (PR body) |
| AC3 | `turbo.json` passes only these four variables through; no other env, cache or task change. | Review of the diff |
| AC4 | The worker's live suites (which dispatch due outbox events database-wide) run only against a loopback test database; a non-loopback `DATABASE_URL` skips them locally and fails in CI. The API test's unreachable-database warning names only the masked `host:port/db`. Existing masking tests that use a synthetic non-loopback URL keep working. | Review; native gate (loopback overrides) and CI (defaults) |

## WHERE (key files and lines)

- `packages/testkit/src/index.ts:165` `createValidTestConfig()` service endpoints.
- `turbo.json:4` `globalPassThroughEnv`.
- Consumers: `apps/worker/src/worker.test.ts:148`, `apps/api/src/api.test.ts:366`.

## Verification commands

```sh
pnpm format:check && pnpm lint && pnpm typecheck
node tools/ai-brain/validate-work-item.js --wi TASK-AI-262 --file docs/product-spec/work-items/TASK-AI-262.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

RED: the native gate on `92acd0f9` without this change fails `pnpm test` ("PostgreSQL and Redis must be reachable in
CI environment"), because the hard-coded endpoints point at ports the private services do not use. GREEN: the same
commit with this change passes all seven `ai:check` steps.

AC4 repair (review of a324bef6): any 127.0.0.0/8 address counts as loopback; a `host` query parameter (which Prisma
prefers over the URL host) is never trusted; `@shipde/worker#test` hashes DATABASE_URL, REDIS_HOST and REDIS_PORT so a
cached loopback pass cannot stand in for a non-loopback CI run (`turbo --dry-run=json` with CI=true: localhost
`b6bf39f0f73d7cbd`, synthetic-host.invalid `bd55fe0820881c60`).
Second repair (review of 37a5229b): the IPv4 loopback check requires a valid address (`node:net` isIPv4) inside 127.0.0.0/8, and the worker test cache key also includes `CI` (dry run, same non-loopback URL: local `58d40d63d518e51f`, CI=true `bd4cab40089fae99`).
