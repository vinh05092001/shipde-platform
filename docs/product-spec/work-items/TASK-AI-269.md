# TASK-AI-269 — Lint with Oxlint and format with Biome instead of ESLint and Prettier

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-269` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 395 |
| Base | `89fca20e` |
| Difficulty | L3 |
| Risk | Tier B gate change, approved by the owner on 2026-12-03 ("đổi hết. lỗi ở đâu fix ở đó"): replaces the lint and format tools behind `pnpm lint`, `pnpm format:check`, `contract:generate`, the pre-push `ai:check`, the Controller format gate and the factory format hook. No check is dropped or weakened; no new required check, merge queue or gate is added. |
| Reuse Decision | APPROVED_DEP: `oxlint` 1.96.0 and `oxlint-tsgolint` 7.0.2009 (MIT, oxc-project/oxc), `@biomejs/biome` 2.6.9 (MIT OR Apache-2.0, biomejs/biome), pinned exactly. Removed: `eslint`, `eslint-config-next`, `typescript-eslint`, `prettier`, and `@typescript-eslint/parser` (its `eslint` peer pulled ESLint back into the install); `scripts/ai/check-no-hardcode.mjs` now parses with `@typescript-eslint/typescript-estree` 8.68.0, the same ESTree producer without an ESLint peer. |
| Assigned author | Claude, with Codex completing the handoff |
| Reviewer | AGY 08, independent, exact head |
| Branch | `chore/toolchain-oxlint-biome` |
| Allowed paths | lint/format configs (`biome.json`, `.oxlintrc.json`, `apps/*/.oxlintrc.json`, `packages/*/.oxlintrc.json`, `packages/config/oxlint.base.json`, `tools/biome/`), removed ESLint/Prettier configs, `package.json` files and `pnpm-lock.yaml`, `apps/api/tsconfig.json`, `apps/worker/tsconfig.json`, `apps/web/src/features/carriers/catalog/CarrierCatalogView.tsx`, `turbo.json`, `.github/workflows/current-application.yml`, `scripts/verify-formatting.ts`, `scripts/verify-contracts.ts`, `scripts/ai/prepush-check.mjs`, `scripts/ai/install-ecosystem.ps1`, `packages/contracts/src/openapi.ts` (regenerated), `tools/ai-brain/orchestrate/gates.js` and its callers/tests, `tools/factory/hooks/format-changed.mjs`, `tools/factory/protected-paths.*`, tool manifests and their tests, the repo-integration evidence docs, README rows, this Work Item and its register row; follow-up: `scripts/ai/check-no-hardcode.mjs`, the `pnpm-workspace.yaml` `allowBuilds` list and its audit in `apps/web/src/tests/regression-audit.test.ts` |

## Outcome

ESLint and Prettier no longer run anywhere. `pnpm lint` runs Oxlint in every workspace (type-aware through
`oxlint-tsgolint`) plus `oxlint scripts` at the root; the web workspace also runs `biome lint` for the single
enforced rule Oxlint lacks, ported as a GritQL plugin. `pnpm format:check`, `format:write`, `contract:generate`,
the Controller format gate and the factory PostToolUse hook format with Biome, configured to Prettier's options.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | Every ESLint rule that was enforced (error) on main is enforced by Oxlint or the Biome plugin with the same scope; warnings stay warnings. | Rule-port table below; negative fixture per rule fails, clean code passes |
| AC2 | The current tree passes the new lint with no new disable comment, and every existing `eslint-disable` directive is still honoured; unused directives still fail where `reportUnusedDisableDirectives` was `error`. | `pnpm lint` exit 0; unused-directive fixture fails in `apps/worker` |
| AC3 | Biome reproduces Prettier's output for the repository options (single quotes, trailing commas es5, width 100, 2 spaces, LF, `arrowParens: always`); residual differences are listed, not committed, except the generated `openapi.ts`. | Full-repo `biome format` count below |
| AC4 | `format:check` keeps its contract: changed files only, ignore list honoured, unformatted or unparsable file exits 1, invalid `BASE_SHA` exits 2, the negative proof exits 1. | Commands below |
| AC5 | `pnpm lint`, `format:check`, `ai:check`, CI and the Controller/factory format tooling call only Oxlint/Biome. | `git grep` for eslint/prettier invocations is empty |

## Rule port (AC1)

Enforced on main = severity `error` in the effective ESLint config (`eslint --print-config`).

| Scope | Old rule (severity) | New rule |
| --- | --- | --- |
| api, worker, config, contracts, testkit, ui (non-test `*.ts/tsx`) | `@typescript-eslint/no-floating-promises` (error) | Oxlint `typescript/no-floating-promises` (type-aware, tsgolint) |
| same | `@typescript-eslint/no-misused-promises` (error) | Oxlint `typescript/no-misused-promises` (type-aware) |
| same packages | `linterOptions.reportUnusedDisableDirectives: error` | `options.reportUnusedDisableDirectives: "error"` |
| api `src/**/*.controller.ts` | `no-restricted-imports` (error, `@prisma/client`, `**/prisma/prisma.service*`) | Oxlint `no-restricted-imports`, same paths and patterns |
| web | `no-restricted-imports` (error, API source) | Oxlint `no-restricted-imports`, same patterns |
| web | `react/display-name`, `jsx-key`, `jsx-no-comment-textnodes`, `jsx-no-duplicate-props`, `jsx-no-undef`, `no-children-prop`, `no-danger-with-children`, `no-direct-mutation-state`, `no-find-dom-node`, `no-is-mounted`, `no-render-return-value`, `no-string-refs`, `no-unescaped-entities`, `require-render-return` (error) | Oxlint `react/*` same names (error) |
| web | `react/no-deprecated` (error) | Biome GritQL plugin `tools/biome/react-no-deprecated.grit` (error): same API list as eslint-plugin-react 7.37 |
| web | `react/jsx-uses-react`, `react/jsx-uses-vars` (error) | Not needed: they only mark variables used for `no-unused-vars`, which is not enabled; they never report |
| web | `react-hooks/rules-of-hooks`, `static-components`, `use-memo`, `preserve-manual-memoization`, `immutability`, `globals`, `refs`, `set-state-in-effect`, `error-boundaries`, `purity`, `set-state-in-render` (error) | Oxlint `react/*` same names (error) |
| web | `react-hooks/exhaustive-deps`, `incompatible-library`, `unsupported-syntax` (warn) | Oxlint `react/*` (warn) |
| web | `react-hooks/config`, `react-hooks/gating` (error) | Not applicable: they validate React Compiler options, and none are configured; they cannot report on this repository |
| web | `@next/next/inline-script-id`, `no-assign-module-variable`, `no-document-import-in-page`, `no-duplicate-head`, `no-head-import-in-document`, `no-script-component-in-head` (error) | Oxlint `nextjs/*` (error) |
| web | 15 `@next/next/*` warnings | Oxlint `nextjs/*` (warn); `no-location-assign-relative-destination` (warn) has no equivalent and was never enforced |
| web | `import/no-anonymous-default-export`, 6 `jsx-a11y/*` (warn) | Oxlint same names (warn) |
| web | `reportUnusedDisableDirectives` (warn) | `options.reportUnusedDisableDirectives: "warn"` |
| root `scripts/` | parse only (no rules) | `oxlint scripts`, parse only (all categories off) |

Every Oxlint category is off; only the rules above run, so nothing overlaps with Biome, whose built-in rules are all
off (`preset: none`) and which only runs the GritQL plugin, scoped to `apps/web/**`.

## Formatter parity (AC3)

The complete Biome check processed 1,610 files and reported 64 formatting differences outside the migration diff.
Use `pnpm exec biome format --reporter=json --max-diagnostics=none .` to reproduce the diagnostic paths.

## Measurements

- Local Windows `pnpm lint` passed all 12 Turbo tasks with two warnings in web.
- OpenAPI generation and `pnpm contract:check` passed for 107 endpoints.

## Notes

- Decision: per-package `.oxlintrc.json` files extend `packages/config/oxlint.base.json`, mirroring the old
  `eslint.base.mjs` layout, so `turbo lint --affected` keeps per-workspace caching. `turbo.json` lint inputs name the
  base config, `biome.json` and the GritQL plugin.
- Decision: `format:check` stays incremental and keeps its exit codes; Biome's ignore list in `biome.json` replaces
  `.prettierignore` entry for entry. HTML formatting is enabled (Prettier checked `.html`); Tailwind directives are
  parsed in CSS.
- Decision: `scripts/ai/prepush-check.mjs` treats `biome.json`, `.oxlintrc*`, `oxlint.*.json` and `*.grit` as
  config files that force the full test run, as ESLint/Prettier configs did.
- `GOAL-AUTOCLAW-REPOS-5` AC-6 ("no Oxc beside Biome") is superseded by the owner's 2026-12-03 decision; the
  GROUP-4 evidence document records the migration.
- Follow-up (branch `chore/drop-ts-eslint-parser`): ESLint is no longer installed at all. The root
  `@typescript-eslint/parser` devDependency, kept for the AST guard, pulled `eslint` 9 and its `@eslint/*`
  tree back in as an auto-installed peer; the guard now imports `parse` from
  `@typescript-eslint/typescript-estree` 8.68.0, which has no ESLint peer. The `unrs-resolver` build
  approval, needed only by the `eslint-config-next` import resolver, is removed from `pnpm-workspace.yaml`,
  its audit list and the README table. After `pnpm install`, `pnpm-lock.yaml` and `node_modules` contain no
  `eslint`, `@eslint/*`, `eslint-config-next`, `typescript-eslint` or `@typescript-eslint/parser`.
- Open branches that touch `packages/contracts/src/openapi.ts` must run `pnpm contract:generate` after merging main;
  branches that touch a residual-difference file run `pnpm exec biome format --write <file>` on it.

## WHERE (key files)

- Workspace Oxlint configuration and the Biome React compatibility plugin preserve the lint entry points.
- `scripts/verify-formatting.ts:317` checks changed files. The Controller gate and factory hook also run Biome.
- `scripts/verify-contracts.ts` formats regenerated OpenAPI types with the same configuration.

## Verification commands

```sh
pnpm lint
pnpm format:check
pnpm format:check -- --test-negative
pnpm contract:check
pnpm lint:style-money
node --test tools/ai-brain/test/repo-integration-groups.test.js tools/ai-brain/test/tool-manifest-truth.test.js tools/ai-brain/test/tool-usage-audit.test.js
node --test tools/factory/protected-paths.test.mjs
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi TASK-AI-269 --file docs/product-spec/work-items/TASK-AI-269.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

- `pnpm lint` first failed with the Oxlint effect rule in the carrier catalog. With request startup deferred
  and request invalidation preserved, the web lint and carrier catalog tests passed.
- API and worker lint exposed `baseUrl` and implicit `rootDir` errors in the type-aware engine. Both apps
  now declare the original `src` output root explicitly and pass lint and typecheck.
- Worker negative probes exited 1 with the intended diagnostics for an unused ESLint directive and a
  floating promise. Biome rejects a deprecated `react-dom` named import and accepts the same name from an
  unrelated module.
- Negative-fixture sweep (temporary files, removed after the run): worker `no-floating-promises`,
  `no-misused-promises` and an unused `eslint-disable` directive; api controller `no-restricted-imports` for
  `@prisma/client` and `../prisma/prisma.service`; web `no-restricted-imports`, `react/` `display-name`,
  `jsx-key`, `jsx-no-comment-textnodes`, `jsx-no-duplicate-props`, `jsx-no-undef`, `no-children-prop`,
  `no-danger-with-children`, `no-direct-mutation-state`, `no-find-dom-node`, `no-is-mounted`,
  `no-render-return-value`, `no-string-refs`, `no-unescaped-entities`, `require-render-return`, `rules-of-hooks`,
  `static-components`, `immutability`, `globals`, `refs`, `set-state-in-effect`, `set-state-in-render`,
  `error-boundaries`, `purity`, `next/inline-script-id`, `no-assign-module-variable`, `no-document-import-in-page`,
  `no-duplicate-head`, `no-head-import-in-document`, `no-script-component-in-head`, and the GritQL
  `react/no-deprecated` import and lifecycle cases: each reported as an error, exit 1. `use-memo` and
  `preserve-manual-memoization` stay enabled; the probe fixtures for them were flagged by neither ESLint on
  main nor Oxlint, so they are parity-checked but not exercised.
- Incremental formatting caught seven out-of-format files before repair. Its negative fixture and an
  unparsable TypeScript probe exit 1. An invalid `BASE_SHA` exits 2.
- The focused migrated Controller and factory tests passed 69 of 69 on Windows.
