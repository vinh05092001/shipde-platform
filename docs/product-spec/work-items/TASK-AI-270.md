# TASK-AI-270 — Install, run scripts and run tests with Bun instead of pnpm and Node

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-270` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 397 |
| Base | `aaf4607c` |
| Difficulty | L3 |
| Risk | Tier B tooling and gate change, approved by the owner on 2026-12-03 ("đổi hết. lỗi ở đâu fix ở đó", "đổi node qua chạy cái khác", "chuyển hết, không giữ lại chi cho nó nặng, lỗi thì fix"). It changes the package manager, the lockfile, `.github/workflows/*`, `lefthook.yml`, `scripts/ai/prepush-check.mjs`, `tools/factory/*`, `tools/ai-guard/*` and the runtime of scripts and tests; it also adds the `ai-brain-tests.yml` path filter and the `hardcode-guard.yml` workflow (from PR #845). No check or test is removed or weakened; Oxlint/Biome config from TASK-AI-269 is untouched and only invoked through Bun. |
| Reuse Decision | APPROVED_DEP: Bun `1.4.5` (MIT, https://github.com/oven-sh/bun pin:bun-v1.4.5 SPDX:MIT) as package manager, script runner, test runner and runtime; `oven-sh/setup-bun@v2` in CI; `@playwright/test` `1.65.1` (Apache-2.0, first release that supports the Bun runtime). `bun.lock` was produced by Bun's pnpm-lock migration, so resolved versions match the pnpm lockfile. `tsx` is removed. |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `feat/task-ai-270-toolchain-bun` |
| Allowed paths | root `package.json`, `bun.lock`, `bunfig.toml` (root and per workspace), deleted `pnpm-lock.yaml`/`pnpm-workspace.yaml`/`.npmrc`, workspace `package.json` scripts, `apps/api/test-manifest/*.txt`, `.github/workflows/*`, `lefthook.yml`, `scripts/**`, `tools/**`, `tests/holdout/carrier-focus.test.mjs`, `apps/web` Playwright/Lighthouse configs and e2e fixtures, test files that spawned `pnpm`/`tsx`/`node`, import statements that Bun's decorator metadata needs as `import type`, README/DESIGN/sgconfig/repo-integration docs text, this Work Item and its register row |

## Outcome

pnpm and tsx are gone: `bun install --frozen-lockfile` installs the workspaces from `bun.lock`, every script runs
with `bun run <name>` (same names as before), and CI installs Bun 1.4.5 without `setup-node`. Bun is the runtime
for repository scripts, the API and worker (`start`, `dev`, integration and k6 runs), every test runner
(`bun test` for node:test files, including `test:brain`, `test:factory` and the new `test:guard`), Next.js
build/start/dev, Playwright, Lighthouse CI, promptfoo and the TypeScript CLIs (`tsc`, `tsgo`, `oxlint`, `biome`,
`prisma`, `turbo`). Node is no longer installed in CI; the few places that still need a real Node are listed below.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | `bun install --frozen-lockfile` installs every workspace; only the five reviewed packages may run install scripts (`trustedDependencies`), lefthook/msw/ast-grep postinstalls stay denied. | Install log; regression-audit 6e checks `trustedDependencies` against the same allowlist |
| AC2 | No runtime path calls `pnpm` or `tsx`: package scripts, workflows, lefthook, prepush-check, factory verify catalog, ai-guard, ai-brain launcher/gates, ps1 tooling, Playwright/Lighthouse web servers and test helpers use `bun`. | `git grep pnpm` / `git grep tsx` over code paths; tests updated |
| AC3 | node:test files run with `bun test <file>` (one process per file, like `node --test`), with the same pass counts as on Node, including files that use `mock` and nested `t.test()`. | API unit specs, factory 204/204, ai-guard, ai-brain, holdout: Node vs Bun counts in the PR |
| AC4 | The Nest API and worker boot and pass their supertests on Bun with decorator metadata. | `bun scripts/test-local-db.mjs` |
| AC5 | Typecheck, lint (oxlint), format:check (biome), build, contract:check and the web baseline stay green; CI still runs the DB-backed supertests, integration suites, Playwright and Lighthouse. | Verification table in the PR |
| AC6 | Anything that still needs a real Node is listed with the reason. | Section "Still on Node" |

## Still on Node

| Area | Why |
| --- | --- |
| Operator `.ps1` tooling (`scripts/ai/common.ps1` usage reader, `control.ps1` review-manifest check, `hermes-chat.ps1`, `start-ai-dashboard.ps1`, `doctor.ps1`/`install-clis.ps1`/`install-ecosystem.ps1` version probes) | Run by hand on the operator host, not by CI or tests; they call `node` directly and the operator host keeps Node for the agent CLIs. |
| ai-brain acceptance scripts (`tools/ai-brain/acceptance/ac-*-suite-*.js`) | Run by hand with `node` as their Work Items record; they spawn `process.execPath --test <glob>` and parse Node's `ℹ tests N` summary. Under Bun they stop with `CONTROL_INCONCLUSIVE` (exit 2), never a false pass. |

## Notes

- Decision: `linker = "isolated"` keeps pnpm's strict layout (a workspace resolves only its declared dependencies).
- Decision: `env = false` in every `bunfig.toml`: Bun must not load `.env` implicitly (Node never did); commands
  that need a file pass `--env-file`. bunfig is read from the working directory only, hence one per workspace.
- Decision: `[run] bun = true` in the root and every workspace, so node-shebang CLIs and `node` calls inside
  package scripts run on Bun. Verified: ai-brain tests whose fixtures record `node --test` still pass under the alias.
- Decision: `[test] preload = scripts/bun-test-setup.mjs` sets a 600 s default per-test timeout (Bun's default is
  5 s; the bunfig `timeout` key is not honored by Bun 1.4.5).
- Decision: `test:brain` uses `bun test --parallel=4` (isolated workers, like `node --test`); `test:factory` chains
  one `bun test` per file so each file keeps its own process.
- Decision: Bun emits decorator metadata from the source file alone, so an interface imported with a plain
  `import { X }` and used in a decorated signature becomes a runtime import of a missing export. 83 such
  specifiers in 33 API/worker files are now `type` imports, and `onboarding.dto.ts` re-exports types with
  `export type`. Runtime behaviour is unchanged (tsc already emitted `Object` for them).
- Decision: `express` is a declared dependency of API and worker (it was only reachable through
  `@nestjs/platform-express`); `js-yaml` is declared at the root (contract:check used it as a phantom dependency);
  `esbuild` is declared in `apps/web` (the e2e fixtures found it through tsx).
- The factory gate (`tools/factory/gate.mjs`) reads both `node --test` and `bun test` summaries and still fails
  closed with `VERIFY_NO_COUNTS` when neither is present. A step that chains several `bun test` runs
  (`test:factory`) is summed over every summary block, so a skip or failure in any file is flagged
  (`tools/factory/gate.test.mjs`).
- The ai-brain host gate reruns a new failure alone to tell a race from a real failure. Bun reports a
  `describe` test as `outer > inner` but filters on `outer inner`, so the rerun filter is rewritten for Bun, and a
  rerun that ran fewer tests than there are candidates (a filter that matched nothing) keeps every candidate
  confirmed (fail closed).
- `unrs-resolver` left `trustedDependencies` (and the regression-audit allowlist): it was ESLint's resolver and
  is no longer in `bun.lock` after TASK-AI-269.
- API and worker `start`/`dev` keep `--env-file=../../.env --env-file=.env`: Bun 1.4.5 skips a missing env file
  and exits 0 (checked), which is what `--env-file-if-exists` did on Node. Bun accepts
  `--env-file-if-exists` but does not load the file, so it is not used.
- The holdout `tests/holdout/carrier-focus.test.mjs` swaps `react` with `bun:test` `mock.module` under Bun and
  `node:module` `registerHooks` under Node; its `testBlob` in `verify-catalog.json` is updated.
- Merge round 3 (main `14f13301`, 38 commits after `aaf4607c`): main moved typecheck and build to
  `tsgo` (`@typescript/native-preview` `7.0.0-dev.20260707.2`) and replaced `@typescript-eslint/parser` with
  `@typescript-eslint/typescript-estree`. Both sides are kept: `typecheck:scripts` runs `tsgo` and is invoked with
  `bun run`, every workspace keeps main's `tsgo` commands, `js-yaml` stays declared, and `bun.lock` gains
  `@typescript/native-preview` and drops ESLint (`bun install --frozen-lockfile` then reports no changes).
  `tsgo`'s launcher is a node-shebang script, so it runs on Bun through `[run] bun = true` (checked:
  `bun run build` in `packages/contracts`). Every test main added runs on Bun: 46 manifest lines in 29
  `apps/api/test-manifest/*.txt` files (`tsx --test a b` becomes `bun test ./a && bun test ./b`, one process
  per file; `node --test scripts/run-test-manifest.test.mjs` becomes `bun test ./scripts/run-test-manifest.test.mjs`),
  five new web node:test files in `apps/web` `test` (`bun test ./src/tests/<file>`), and the CI typecheck step
  (`bun run typecheck:scripts`). Six new e2e fixtures resolved esbuild through `tsx`; they now `require('esbuild')`
  like the existing ones. Nothing new is kept on Node.
- Decision (JSON.parse reviver `context.source`): `carrier-probe.ts` (`exactShopIds`) and
  `rate-version-body-parser.ts` (`integerTokens`) check number literals on the reviver's `context.source` and fail
  closed when it is missing. Bun 1.4.5 passes `context.source` exactly like Node 21+: a primitive gets its source
  token (`12345.0000000000001`, `1e3`, `-7`, `"x"`, `null`), an object or array gets `{}`. Checked with a Bun
  script that runs the same reviver logic (`15000` kept, `15000.0000000000001` and `1e3` become NaN), with a
  `bun test` assertion, and with `rate-versions.unit.spec.ts` on Bun (7/7, including the `15000.0`,
  `15000.0000000000001`, `1.5e4` and `15000E0` rejections). An earlier note that Bun's reviver had no
  `context.source` was wrong. No spec has to stay on Node and no product code changed.
- Owner follow-up, 2026-12-03 ("no Node process locally"): checked that each item already runs on Bun, and
  changed what did not.
  - Git hooks: `lefthook.yml` already runs `bun tools/ai-guard/cli.js check|staged-secrets` and
    `bun scripts/ai/check-no-hardcode.mjs`, so a commit starts no Node (the merge commit's hooks ran that way).
  - `contract:check` and `contract:generate` (`bun scripts/verify-contracts.ts [--generate]`) run on Bun with no
    tsx loader and no `NODE_PATH`, because `js-yaml` is a declared root dependency. `--generate` reproduces
    `packages/contracts/src/openapi.ts` byte for byte.
  - `validate-work-item` and the `tools/factory/*.mjs` modules run on Bun (validator `--strict`; the
    factory test files that import them).
  - Package scripts contain no `npx` and no plain-TS `tsx`. The last `npx` on a code path was the
    lefthook install fallback in `tools/ai-guard/writer-claim.js`: it is now `bunx lefthook@1.11.3 install`, still
    pinned, never bare, and its first runner's label names the running runtime instead of `node`.
  - The "Still on Node" table gets no new rows. On this branch Next.js build/dev, Playwright, Lighthouse and the API
    and worker `start` already run on Bun (AC4/AC5). The JSON.parse `context.source` specs need no Node either
    (decision above).
- CI path filter, folded in from PR #845 (owner: "ok sửa path"). `ai-brain-tests.yml` runs only for changes under
  `tools/ai-brain/**`, `tools/factory/**`, `tools/ai-guard/**`, `scripts/ai/**`, `scripts/bun-test-setup.mjs`,
  `package.json`, `bun.lock`, `bunfig.toml` or the workflow itself, on both `pull_request` and `push`. That
  workflow also runs `test:guard`, so `tools/ai-guard/**` and the Bun test config are in the filter too. The
  hardcode guard moved out of it into the new `hardcode-guard.yml`, which still runs
  `bun scripts/ai/check-no-hardcode.mjs` on every PR and every main push.
- Review round mq1 (head `75c2d347`, Codex and Claude): CHANGES_REQUIRED, three P1 findings, all fixed.
  - P1 path filter: `ai-brain-tests.yml` skipped gate inputs the suites pin (a PR that removes `staged-secret-scan`
    from `lefthook.yml` skipped the suite that asserts it). Fix: both filters also cover `.github/workflows/**`,
    `lefthook.yml`, `.gitleaks.toml`, `docs/product-spec/scripts/**`, `docs/product-spec/docs/10-ai-collaboration/**`,
    `tools/ecosystem-*.json`, `scripts/verify-*.ts`, `apps/web/.oxlintrc.json` and every other repository file a test
    reads by path (grep of the ai-brain, ai-guard, factory and scripts/ai tests): `.gitignore`, `.trivyignore`,
    `.serena/**`, `eslint.config.mjs` and `.prettierrc` (asserted absent), `apps/*/package.json`, `apps/*/Dockerfile`,
    `packages/*/package.json`, `packages/testkit/src/**`, `packages/contracts/src/openapi.ts`, the source files the
    tool-usage audit cites, `docs/product-spec/contracts/openapi.yaml`, the TASK-AI-133 and TASK-AI-187 Work Items,
    `docs/ai-audit/**`, `tools/ai-dashboard/**`, `tools/openspec-check/**` and `tools/controller-eval/**`. The one
    whole-repository assertion (the `secret-surface` scan is clean) also runs on every PR and main push in
    `hardcode-guard.yml` (`bun tools/ai-guard/cli.js secret-surface`, under 1 s). `docs/product-spec/**` as a whole is
    not in the filter: the goal-row docs test copies it and runs `validate_docs.py`, which
    `product-spec-validation.yml` already runs on every change there.
  - P1 worker verification: `deriveInfraFreeCommand` kept `pnpm lint` and the writer loop executed it, so a Bun-only
    worker failed before lint. Fix: `toBunCommand` in `tools/ai-brain/verification-split.js` rewrites every pnpm form
    (`pnpm x`, `run`, `exec`, `--filter`/`-F`, `-r`, `-C`, `install`/`i`, `add`/`remove`, `dlx`) to Bun, per
    `&&`/`||`/`;`/`|` segment. The splitter, `runVerificationCommand` (isolated or not), `measureFailBefore` and the
    carry-over `captureFailBefore` all execute the Bun form. No other executed pnpm command string is left under
    `tools/` or `scripts/` (the rest are lockfile names and accepted-prefix patterns).
    RED: `bun test ./tools/ai-brain/test/ci-final-verification.test.js` on the old code, 8 pass / 4 fail (splitter
    returned `pnpm lint && bun run contract:check`, `toBunCommand` missing, the writer loop ran
    `pnpm lint && pnpm run typecheck`, fail-before ran `pnpm test`). GREEN: 12/12.
  - P1 branch routing: a Tier B Work Item needs `feat/<id>-<slug>`. The branch is now `feat/task-ai-270-toolchain-bun`
    (Control table and register row); `chore/toolchain-bun` is kept unchanged.
- Review round mq2 (head `ac04275f`, Codex): CHANGES_REQUIRED, two P1 findings, both fixed.
  - P1 path filter: both filters still missed files the suite asserts exist. `repo-integration-groups.test.js:739`
    checks every `scripts|apps|packages|infra|prisma` path cited in the Group 7-9 docs, and the Group 1-6 records'
    caller and evidence paths, so a PR renaming `apps/worker/src/queue/smoke.worker.ts` skipped the test.
    Root-cause fix: the new `tools/ai-brain/test/ai-brain-path-filter-coverage.test.js` derives the dependency set
    (quoted paths and `path.join` literals in the ai-brain, ai-guard and scripts/ai tests that name a tracked file,
    plus every tracked path cited in `docs/product-spec/docs/10-ai-collaboration/repo-integration/**` and
    `tools/ai-brain/data/tool-manifest.json`) and fails when either filter misses one; it also asserts the
    `pull_request` and `push` lists are identical. Strings that only name a fixture (written into a temp repository
    or fed to a classifier, never read from the checkout) are listed with the reason in `FIXTURE_ONLY`. Both filters
    now add `apps/worker/src/queue/smoke.worker.ts`, `infra/docker/compose.yml`, `infra/docker/wait.ts`,
    `prisma/schema.prisma`, `packages/config/oxlint.base.json`, `tools/biome/**` and the TASK-AI-269 Work Item.
    Because the cited docs are themselves watched, a new citation fails this test until the filter covers it.
    RED: `bun test ./tools/ai-brain/test/ai-brain-path-filter-coverage.test.js` against the mq2 filters, 1 pass /
    1 fail listing the 7 unwatched files. GREEN: 2/2.
  - P1 node-only executables: `toBunCommand` passed the bin after `pnpm exec` through, so the FEAT-ADR-02 command
    became `bun run --filter @shipde/api tsx --tsconfig tsconfig.json --test <spec>`, and a Bun-only worker has no
    `tsx`. Fix in `tools/ai-brain/verification-split.js`, mirroring how this branch converted the package scripts:
    `tsx|node [--tsconfig tsconfig.json] --test a b` becomes `bun test ./a ./b`, `tsx|node file` becomes
    `bun file`, `--env-file(-if-exists)` becomes `--env-file`, another tsconfig becomes `--tsconfig-override`,
    `node --import tsx` drops the loader, `node -e` stays `bun -e`, `npx` becomes `bunx` (or the tsx form), and
    `npm`/`yarn` scripts become `bun run`. A `--filter <pkg>`/`-C <dir>` scope runs in the package directory
    (`bun --cwd=apps/api test ./src/...`, resolved from the root `workspaces`). Anything else node-only (`ts-node`,
    `nodemon`, `tsx watch`, unknown node flags, an unknown or multi-package scope) throws `NODE_ONLY_COMMAND`;
    `runVerificationCommand` returns `VERIFICATION_NODE_ONLY_COMMAND` without running it and `measureFailBefore`
    records no measurement, instead of a silent pass-through that fails later as "command not found".
    RED: `bun test ./tools/ai-brain/test/ci-final-verification.test.js` on the mq2 code, 11 pass / 4 fail (FEAT-ADR-02
    command kept `tsx`, `pnpm dlx tsx` became `bunx tsx`, no NODE_ONLY_COMMAND, writer loop ran `ts-node`). GREEN:
    15/15. Regression check: the 39 ai-brain test files that run verification commands (`node --test`, `node -e`,
    `npm test`) give the same 24 Windows-host failures before and after (CI is the gate), 256 → 259 pass.
  - Next review round mq3: pending.
- CI round on head `515f3b54` (GitHub job ai-brain-tests, `bun run test:brain` on Linux): two failures, both fixed.
  - `controller-canary.test.js:73`: the spawnSync mock still expected `node --test canary-gate.test.js`, but the
    verification-split translator (mq2 fix) always yields `bun test ./canary-gate.test.js`. The expectation now
    names the Bun form; the translator is unchanged. RED: `bun test ./tools/ai-brain/test/controller-canary.test.js`
    on the old test, 0 pass / 1 fail (`+ bun test ./canary-gate.test.js`). GREEN: 1/1.
  - `work-guard.test.js:484` (codex ee9ce83, a released generation cannot be reacquired): `lockGenerations` sorted
    only by generation, so `lane.lock.g1` and `lane.lock.g1.released` tied and kept readdir order. Node (libuv
    scandir) sorts names, so the tombstone came last and the generation read as released; Bun on Linux returns raw
    getdents order, the late `.g1` came last, read as a live holder, and C got LOCK_HELD. Windows NTFS returns
    sorted names, so it passed locally. Fix in `tools/ai-brain/work-guard.js`: tie-break on `released`, so a
    tombstone always outranks a same-generation file created late; lock semantics unchanged. New test reverses
    readdir order. RED: `bun test ./tools/ai-brain/test/work-guard.test.js`, 53 pass / 1 fail. GREEN: 54/54.
  - Review of the CI fix: pending.
- Merge guide for open feature branches: delete `pnpm-lock.yaml`, take main's `bun.lock`, run `bun install`,
  write new manifest lines as `bun test ./src/<file>.spec.ts`.

## Measurements (Windows dev host, same commit)

| Metric | pnpm 11 + Node 24 | Bun 1.4.5 |
| --- | --- | --- |
| Install, cold cache | not re-measured | 95 s |
| Install, warm cache, empty `node_modules` | not re-measured | 32 s, peak 6 processes / 459 MB |
| `node_modules` size | 1193 MB | 1335 MB (+1441 MB global cache) |
| `typecheck` (turbo, 12 tasks) | 49 s | 43–44 s |
| `lint` (oxlint, 12 tasks) | n/a | 38 s |
| One API unit spec (totp) | 2.1 s | 0.2 s |

## WHERE (key files and lines)

- `package.json:6` `packageManager: bun@1.4.5`; `package.json:7` workspaces; `package.json:32` `test:guard`;
  `package.json:33` `test:brain`; `package.json:59` `test:factory`; `package.json:76` overrides;
  `package.json:89` trustedDependencies.
- `bunfig.toml:17` `env = false`; `bunfig.toml:22` isolated linker; `bunfig.toml:29` `[run] bun = true`;
  `bunfig.toml:33` test preload; one `bunfig.toml` per workspace.
- `.github/workflows/current-application.yml:72` `oven-sh/setup-bun@v2` (same in `ai-brain-tests.yml`,
  `security-baseline.yml`, `factory-protected-paths.yml`).
- `scripts/ai/prepush-check.mjs:96` affected workspaces via turbo.
- `tools/ai-brain/isolation-launcher.js:746` worker dependency cache keyed on `bun.lock`.
- `tools/factory/gate.mjs:102` node:test and bun test summary parser (summed over chained runs).
- `tools/ai-brain/orchestrate/host-gate.js:133` Bun rerun filter; `host-gate.js:154` fail-closed rerun count.
- `scripts/test-local-db.mjs:29` node:test suites run with `bun test`, others with `bun <file>`.
- `scripts/bun-test-setup.mjs:7` per-test timeout for every `bun test`.
- `apps/api/test-manifest/*.txt`, `apps/*/package.json`, `packages/testkit/package.json` test commands.
- `tools/ai-brain/verification-split.js` `toBunCommand`/`nodeBinToBun`: pnpm, tsx, node, npx and npm verification
  commands in Bun form, `NODE_ONLY_COMMAND` otherwise; `tools/ai-brain/orchestrate/writer-loop.js`
  `runVerificationCommand` (`VERIFICATION_NODE_ONLY_COMMAND`).
- `tools/ai-brain/test/ai-brain-path-filter-coverage.test.js`: the `ai-brain-tests.yml` filters cover every file
  the suites read by path, and the two lists are identical.

## Verification commands

```sh
bun install --frozen-lockfile
bun run typecheck
bun run lint
bun run format:check
bun run build
bun run contract:check
bun run test:baseline
bun run test:local-db
bun run test:brain
bun run test:guard
bun run test:factory
bun tools/ai-brain/validate-work-item.js --wi TASK-AI-270 --file docs/product-spec/work-items/TASK-AI-270.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
bun install --frozen-lockfile && bun run test
```

RED: on the base `bun install` has no lockfile and `pnpm` is required by every script, hook and workflow.
GREEN: install, scripts and tests run through Bun; CI has no Node setup step.

- CI round on head 2b752678: `apps/api/src/api.test.ts` started `node --env-file-if-exists=…`; on the Bun CI runner `node` is not the runtime that starts the API, and PORT came back undefined. Fix: the test starts `process.execPath` with `--env-file=…`, the same form as the `start` script. Verified locally: `bun --env-file=<tmp>/.env -e 'console.log(process.env.PORT)'` prints 3099. Review of the CI fix: pending.
