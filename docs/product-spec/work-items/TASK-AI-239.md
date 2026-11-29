# TASK-AI-239 — Install the Mini AI Factory v1 foundation and real lint sensors

## Control

| Field          | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Work Item ID   | `TASK-AI-239`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Status         | `READY_FOR_CODEX`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Delivery order | 356                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Dependencies   | none                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Base           | `66d54a1b1ef61b6adddfdb737eacd200fba925a8`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Assigned author | `CLAUDE`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Reviewer       | Codex, independent, exact head                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Branch         | `feat/task-ai-239-mini-ai-factory`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Allowed paths  | `tools/factory/**`; `.github/workflows/factory-protected-paths.yml`; `tests/holdout/README.md`; `packages/config/eslint.base.mjs`; `packages/config/package.json`; `apps/api/eslint.config.mjs`; `apps/web/eslint.config.mjs`; `apps/worker/eslint.config.mjs`; `packages/testkit/eslint.config.mjs`; `apps/api/src/branches/branches.unit.spec.ts`; `apps/web/e2e/carrier-catalog.interactions.spec.ts`; line-level disable comments only: one each in `apps/api/src/shops/shops.controller.ts`, `apps/worker/src/dispatcher/outbox.dispatcher.ts` and `apps/worker/src/queue/smoke.worker.ts`, three in `packages/testkit/src/carriers/server.ts`; `pnpm-lock.yaml`; `package.json`; `.gitignore`; `POLICY.md`; `DESIGN.md`; `docs/ai-factory/**`; this Work Item and its register row |

## Business outcome

The operator does not sit at the machine. Work produced by AI must be proven by machine checks
before anyone relies on it. This Work Item installs the foundation for that: real lint rules,
tests that catch the tenant mistakes an earlier pilot showed slipping through, a runtime guard on
the carrier catalog UI suite, a check that factory branches cannot change protected paths, and a
local runner that proves every process it starts has stopped.

## Operator decision and scope

On 2026-11-29 08:34 (+07) the operator ordered the rebuild, and at 10:17 approved the Master
Plan and decisions D1–D12 (relayed by AGY 08; recorded in `docs/ai-factory/Decision-Log.md` and
`POLICY.md`). D1 allows this PR to change `.github/`, ESLint config and `pnpm-lock.yaml`, and to
merge only with GitHub CI fully green.

In scope: the paths above. Out of scope: deleting `tools/ai-brain` or `scripts/ai/control.ps1`
(see `docs/ai-factory/removal-plan.md`), product behaviour, enabling any real writer adapter, and
publishing from the factory. Existing lint violations are silenced line by line, not fixed.

## Acceptance

| ID  | Criterion                                                                                                                                   | Evidence                                                                                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| AC1 | `pnpm lint` passes on current code and fails on a controller importing Prisma, an unawaited promise, web importing API source, and a new violation in a debt file. | Lint run plus the deliberate violations recorded in the commits.                                                       |
| AC2 | Branches unit tests catch cross-tenant activate, deactivate and delete, and empty or unmatched scopes.                                     | 48/48 on current code; each of mutants M1–M5 fails one test.                                                           |
| AC3 | The carrier catalog interaction suite fails on console and page errors, foreign origins, failed requests and undeclared HTTP errors.        | 17/17 on current code; injected cases fail with the matching message.                                                  |
| AC4 | A `factory/*` branch that changes a protected path fails the `Factory protected paths` check, which runs its definition and checker from the base. | Checker tests; the workflow is exercised on GitHub only once it is on the base.                                        |
| AC5 | The runner proves stops, holds ownership until proven, and survives a killed runner.                                                        | `pnpm test:factory`, including real-process stress and restart tests.                                                   |

## Verification

- `pnpm lint`
- `pnpm test:factory`
- `cd apps/api && pnpm exec tsx --tsconfig tsconfig.json --test src/branches/branches.unit.spec.ts`
- `cd apps/web && node node_modules/@playwright/test/cli.js test -c playwright.interactions.config.ts carrier-catalog.interactions.spec.ts --workers=1 --retries=0`
- `git diff --check`
- `node scripts/ai/check-no-hardcode.mjs`
