# TASK-AI-270 — Install, run scripts and run tests with Bun instead of pnpm and Node

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-270` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 397 |
| Base | `89fca20e` |
| Difficulty | L3 |
| Risk | Tier B tooling and gate change, approved by the owner on 2026-12-03 ("đổi hết. lỗi ở đâu fix ở đó", "đổi node qua chạy cái khác"). It changes the package manager, the lockfile, `.github/workflows/*`, `lefthook.yml`, `scripts/ai/prepush-check.mjs`, `tools/factory/*` and the runtime of scripts and tests. No check or test is removed or weakened. ESLint/Prettier config is untouched (TASK-AI-269 replaces it separately). |
| Reuse Decision | APPROVED_DEP: Bun `1.3.12` (MIT, https://github.com/oven-sh/bun pin:bun-v1.3.12 SPDX:MIT) as package manager, script runner and runtime; `oven-sh/setup-bun@v2` in CI. `bun.lock` was produced by Bun's pnpm-lock migration, so resolved versions match the pnpm lockfile. |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `chore/toolchain-bun` |
| Allowed paths | root `package.json`, `bun.lock`, `bunfig.toml` (root and per workspace), deleted `pnpm-lock.yaml`/`pnpm-workspace.yaml`/`.npmrc`, workspace `package.json` scripts, `apps/api/test-manifest/*.txt`, `.github/workflows/*`, `lefthook.yml`, `scripts/**`, `tools/**`, `apps/web` Playwright/Lighthouse configs, test files that spawned `pnpm`/`tsx`, import statements that Bun's decorator metadata needs as `import type`, README/DESIGN/sgconfig text, this Work Item and its register row |

## Outcome

pnpm is gone: `bun install --frozen-lockfile` installs the workspaces from `bun.lock`, every script runs with
`bun run <name>` (same names as before), and CI installs Bun 1.3.12. Bun is also the runtime for repository scripts,
the API and worker (`start`, `dev`, integration and k6 runs), the TypeScript test files and the TypeScript CLIs
(`tsc`, `eslint`, `prisma`) of the API, worker and packages. Node 24 stays installed and runs only what Bun cannot,
each listed below with the failing command and error.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | `bun install --frozen-lockfile` installs every workspace; only the six reviewed packages may run install scripts (`trustedDependencies`), lefthook/msw/ast-grep postinstalls stay denied. | Install log; regression-audit 6e now checks `trustedDependencies` against the same allowlist |
| AC2 | No runtime path calls `pnpm`: package scripts, workflows, lefthook, prepush-check, factory verify catalog, ai-guard, ai-brain launcher/gates, ps1 tooling, Playwright/Lighthouse web servers and test helpers use `bun`. | `git grep pnpm` over code paths; tests updated |
| AC3 | TypeScript scripts and tests run on Bun: plain scripts with `bun <file>`, `node:test` files with `bun test <file>` (one process per file, like `node --test`). | API unit specs, web tests, testkit, local-DB supertests (PGlite) on Bun |
| AC4 | The Nest API and worker boot and pass their supertests on Bun with decorator metadata. | `bun scripts/test-local-db.mjs` |
| AC5 | Typecheck, lint, build, contract:check and the web baseline stay green; CI wiring still runs the DB-backed supertests and integration suites. | Verification table in the PR |
| AC6 | Node remains only where Bun fails, each with command and error recorded here. | Section "Stays on Node" |

## Stays on Node (Bun failure evidence)

| Area | Command tried on Bun | Error |
| --- | --- | --- |
| Next.js build and server (`apps/web` build/start/dev) | `bun --bun next build` (apps/web) | `Error: Failed to load external module next/dist/compiled/next-server/app-page-turbo.runtime.prod.js: TypeError: Expected CommonJS module to have a function wrapper` → `Failed to collect page data for /_not-found` |
| Playwright (a11y, visual, interactions) | `bun --bun playwright test --list` (apps/web) | `AggregateError: N errors building ".../e2e/*.spec.ts"`, 0 tests listed |
| node:test files that use `mock` | `bun test ./src/support/support.controller.unit.spec.ts` (and 6 more unit specs) | `NotImplementedError: mock is not yet implemented in Bun ... oven-sh/bun#5090` |
| node:test files with nested `t.test()` | factory runner tests, 4 API supertests | `NotImplementedError: test() inside another test() is not yet implemented in Bun ... #5090` |
| `test:factory`, `test:brain`, ai-guard tests | `bun test <17 factory files>`: 97 pass / 19 fail / 13 errors (Node: 204 pass); ai-guard: 108 pass / 7 fail | the two errors above; 27 of 245 ai-brain test files use `mock`/nested tests; runner tests spawn `process.execPath --test` and the factory gate parses Node's test summary (`VERIFY_NO_COUNTS`); verify-trivy tests: `error: preload not found "file:///.../tsx/dist/loader.mjs"` |
| promptfoo (`test:prompts`) | not tried | installed with npm outside the workspace and run by Node as before; it depends on the `better-sqlite3` native addon, which Bun documents as unsupported (follow-up) |
| Lighthouse CI | not tried | `lhci` keeps its Node shebang; its web server is now started with `bun run next start` (follow-up) |

The 18 node:test files that use `mock` or nested `t.test()` keep their `tsx --test` line (Node) in the manifest;
`scripts/test-local-db.mjs` applies the same rule automatically.

## Notes

- Decision: `linker = "isolated"` keeps pnpm's strict layout (a workspace resolves only its declared dependencies).
- Decision: `env = false` in every `bunfig.toml`: Bun must not load `.env` implicitly (Node never did); commands
  that need a file pass `--env-file`. bunfig is read from the working directory only, hence one per workspace.
- Decision: `[run] bun = true` in API, worker and package workspaces, so `tsc`, `eslint` and `prisma` run on Bun.
  `apps/web` does not set it, so Next/Playwright/Lighthouse keep Node where needed.
- Decision: Bun emits decorator metadata from the source file alone, so an interface imported with a plain
  `import { X }` and used in a decorated signature becomes a runtime import of a missing export. 83 such
  specifiers in 33 API/worker files are now `type` imports, and `onboarding.dto.ts` re-exports types with
  `export type`. Runtime behaviour is unchanged (tsc already emitted `Object` for them).
- Decision: `express` is now a declared dependency of API and worker (it was only reachable through
  `@nestjs/platform-express`).
- `tsx` stays a devDependency so the Node-only test lines and feature branches that still add `tsx` lines run.
- Merge guide for open feature branches: delete `pnpm-lock.yaml`, take main's `bun.lock`, run `bun install`.

## WHERE (key files and lines)

- `package.json:6` `packageManager: bun@1.3.12`; `package.json:7` workspaces; `package.json:75` overrides;
  `package.json:85` trustedDependencies.
- `bunfig.toml:17` `env = false`; `bunfig.toml:22` isolated linker; one `bunfig.toml` per workspace.
- `.github/workflows/current-application.yml:76` `oven-sh/setup-bun@v2` (same in `ai-brain-tests.yml`, `security-baseline.yml`).
- `scripts/ai/prepush-check.mjs:128` affected workspaces via `turbo ls --filter=...[merge-base]`.
- `tools/ai-brain/isolation-launcher.js:746` worker dependency cache keyed on `bun.lock`.
- `scripts/test-local-db.mjs:35` Node-only rule for node:test suites using `mock` or nested tests.
- `scripts/bun-test-setup.mjs:7` per-test timeout for every `bun test`.
- `apps/api/test-manifest/*.txt`, `apps/*/package.json`, `packages/testkit/package.json` test commands.

## Verification commands

```sh
bun install --frozen-lockfile
bun run typecheck
bun run lint
bun run build
bun run contract:check
bun run test:baseline
bun run test:local-db
bun run test:brain
bun run test:factory
node tools/ai-brain/validate-work-item.js --wi TASK-AI-270 --file docs/product-spec/work-items/TASK-AI-270.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
bun install --frozen-lockfile && bun run test
```

RED: on the base `bun install` has no lockfile and `pnpm` is required by every script, hook and workflow.
GREEN: install, scripts and tests run through Bun; Node only runs the tools listed above.
