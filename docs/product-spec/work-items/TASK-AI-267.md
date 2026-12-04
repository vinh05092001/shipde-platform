# TASK-AI-267 — Web tests pick up new suites without editing a shared list

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-267` |
| Feature ID | `N/A` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 391 |
| Base | `46a0b257f` |
| Dependencies | `TASK-AI-266` (same pattern for the API test list) |
| Difficulty | L2 |
| Risk | Tier B tooling: changes how `pnpm --filter @shipde/web test` and `test:interactions` find their files. Every file that ran before still runs, in the same way (one Bun process per unit file: `bun test ./<file>` when it imports `node:test` or `bun:test`, otherwise `bun <file>`, as main's Bun toolchain (TASK-AI-270) ran it; Playwright for interaction suites). `turbo.json`, `.github/` and the lockfile are unchanged. |
| Reuse Decision | IN_REPO: the runner shape of `apps/api/scripts/run-test-manifest.mjs`; built-in `fs.readdirSync` (recursive) and `child_process.spawnSync` on the running Bun binary. No new dependency. |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `fix/task-ai-267-web-test-discovery` |
| Allowed paths | `apps/web/playwright.interactions.config.ts`, `apps/web/scripts/run-unit-tests.mjs`, the `test` script in `apps/web/package.json`, this Work Item and its register row |

## Outcome

Every web feature branch added its spec name to the `testMatch` alternation in
`apps/web/playwright.interactions.config.ts` and its unit test file to the `&&` chain in the `test` script of
`apps/web/package.json`. Each merge of main then conflicted on those two lines across the open web branches and
cost a resolver round and a re-review. Both lists now come from file names: a new `e2e/*.interactions.spec.ts` or
`src/**/*.test.ts(x)` runs without editing a shared line.

## In scope

- `testMatch` becomes `/\.interactions\.spec\.ts$/`.
- New `apps/web/scripts/run-unit-tests.mjs` finds `src/**/*.test.{ts,tsx}`, runs each with Bun in sorted path
  order, stops at the first failure with its exit code, and prints the files with `--list`. It leaves out the three
  files that have their own scripts: `regression-audit` (`test:audit`), `e2e-scenarios` (`test:e2e`),
  `preservation-smoke` (`test:baseline`).
- `apps/web/package.json` `test` becomes `bun scripts/run-unit-tests.mjs`.

## Out of scope

- `.github/` workflows. CI runs `pnpm test` (turbo, which reaches web `test`) and `test:a11y`, but never
  `test:interactions`. Adding it is an escalation item for an approved `.github` change.
- `test:audit`, `test:e2e`, `test:baseline`, `test:a11y`, `test:live` and the test files themselves.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | Every `apps/web/e2e/*.interactions.spec.ts` runs with no per-feature edit to the config. | `test:interactions --workers=1`: 54 passed, 0 failed, 0 skipped on base and head (all 6 suites were already listed; none is ignored) |
| AC2 | Every `apps/web/src/**/*.test.ts(x)` runs except the three with their own scripts; a failing file fails the run. | `run-unit-tests.mjs --list` prints 19 files; `pnpm --filter @shipde/web test` exit 0; a temp file that exits 3 makes the runner exit non-zero |
| AC3 | Counts are at least the old counts. | Interactions 54 → 54 tests; unit 17 → 19 files (adds `SessionsTab.test.ts`, `data-table-tablecn.test.ts`, both pass) |

## Convention for new web tests

- Name an interaction suite `apps/web/e2e/<feature>.interactions.spec.ts`. It must stub its HTML and API through
  `page.route`; a suite that needs a live server belongs in `e2e/live`.
- Name a unit test `apps/web/src/**/<name>.test.ts` or `.test.tsx`. It runs as a standalone Bun script (or a `node:test`/`bun:test` file run by `bun test`) and must
  exit non-zero on failure.
- Do not edit `testMatch` or the web `test` script for a new feature.

## WHERE (key files and lines)

- `apps/web/playwright.interactions.config.ts:9` `testMatch`.
- `apps/web/scripts/run-unit-tests.mjs:15-25` file discovery and exclusions; `:36-43` run loop.
- `apps/web/package.json:15` script `test`.

## Verification commands

```sh
node apps/web/scripts/run-unit-tests.mjs --list
pnpm --filter @shipde/web test
pnpm --filter @shipde/web test:interactions --workers=1
pnpm --filter @shipde/web typecheck
pnpm --filter @shipde/web lint
pnpm format:check
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi TASK-AI-267 --file docs/product-spec/work-items/TASK-AI-267.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
git diff --check
```

## Verify & RED

```sh
pnpm --filter @shipde/web test:interactions --workers=1
pnpm --filter @shipde/web test
```

RED: on the base, a new interaction suite or unit test file runs only after its name is added to the shared
`testMatch` line or `test` chain, and every such branch conflicts on that line; the base `test` chain skips
`SessionsTab.test.ts` and `data-table-tablecn.test.ts` (17 files).
GREEN: the Playwright run and `run-unit-tests.mjs` pick up every matching file by name: 54 interaction tests pass,
19 unit files pass, and a temp unit file that exits 3 makes the run exit non-zero.

## Codex review record

| Review round | Commit | Verdict | Findings resolved |
| --- | --- | --- | --- |
| 1 | | | |

## Residual limitations

- Open branches that edit the old `testMatch` or `test` line conflict once more; they resolve it by taking main's line.
- CI does not run `test:interactions` (see Out of scope).
