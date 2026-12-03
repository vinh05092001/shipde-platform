# TASK-AI-272 — Type-check and build TypeScript with tsgo instead of tsc

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-272` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 399 |
| Base | `822d3489` (merged origin/main after TASK-AI-269; first authored on `580b473b`) |
| Difficulty | L3 |
| Risk | Tier B gate change, approved by the owner on 2026-12-03 (toolchain migration: Oxlint+Biome, Bun, then tsgo; "thay hết, đụng đâu fix đó"): replaces the compiler behind every workspace `typecheck` and `build` script, the root `pnpm typecheck`, and therefore the pre-push `ai:check`, the factory verify catalog and CI. No check is dropped or weakened; CI pull requests gain the root `scripts/` type-check they did not run before. |
| Reuse Decision | APPROVED_DEP: `@typescript/native-preview` 7.0.0-dev.20260707.2 (Apache-2.0, microsoft/typescript-go), pinned exactly in the root and in all seven workspaces. `typescript@^5` stays (see "TypeScript 5 kept for Next.js and tooling"). |
| Assigned author | Claude |
| Reviewer | Codex — fresh independent task, exact head |
| Branch | `chore/toolchain-tsgo` |
| Allowed paths | `package.json`, `apps/*/package.json`, `packages/*/package.json`, `pnpm-lock.yaml`, `apps/api/tsconfig.json`, `apps/worker/tsconfig.json`, `packages/config/tsconfig.json` (`types` only), `.github/workflows/current-application.yml` (one line), `docs/product-spec/docs/10-ai-collaboration/WORKER-PLAYBOOK.md` (one row), this Work Item and its register row |

## Outcome

`pnpm typecheck` and every workspace `typecheck` and `build` script run `tsgo`, the Go TypeScript compiler, on the
same tsconfig files. Each package reports exactly the same diagnostics as `tsc` did, both on the clean tree and on
deliberately broken files, while checking 4-6x faster with about 4x less CPU in the apps (up to 17x in small packages) and 18-76% less peak memory. Several lanes
can type-check at once on the shared host.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | Every workspace and the root `scripts/` project report the same diagnostic set under `tsgo --noEmit` as under `tsc --noEmit` on the same tsconfig: same file, line, column and code. | Clean tree 0/0 in all 8 projects; injected-error probe below |
| AC2 | Injected errors in one real file per project (type mismatch, implicit any, unknown property, arity, possibly-undefined, missing module, readonly write, enum, plus Nest decorator errors in api, JSX/props errors in web, Node globals in worker) are reported identically by both compilers. | Probe table below |
| AC3 | `build` output stays equivalent: emitted JavaScript, including `design:paramtypes` decorator metadata, is identical apart from whitespace; declaration files are type-equivalent. | Emit comparison below |
| AC4 | CI, the pre-push `ai:check`, lefthook and the factory verify catalog run the same command as local: `pnpm typecheck` / the package `typecheck` scripts. No caller invokes `tsc` for type-checking. | Callers listed below |
| AC5 | Measurements per package (wall time, CPU time, peak RAM) are recorded for both compilers. | Measurements table |

## Measurements (AC5)

Windows 10 host shared with other lanes, cold runs (`*.tsbuildinfo` deleted), `NODE_OPTIONS=--max-old-space-size=1536`,
`--noEmit --pretty false`, launched through each package's `node_modules` bin as the scripts do. Wall time and peak
RAM: median of 3 runs; peak RAM is the summed working set of the whole process tree, sampled about every 200 ms
(runs under 0.5 s may read low). CPU: user+kernel seconds of the compiler process, mean of 2 runs.

| Project | tsc wall s | tsgo wall s | tsc CPU s | tsgo CPU s | tsc peak MB | tsgo peak MB | Diagnostics clean (tsc/tsgo) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| root `scripts/` | 1.7 | 0.3 | 3.2 | 0.5 | 294 | 70 | 0 / 0 |
| `@shipde/api` | 9.7 | 1.7 | 12.2 | 3.4 | 660 | 487 | 0 / 0 |
| `@shipde/web` | 13.7 | 2.3 | 21.8 | 5.2 | 851 | 700 | 0 / 0 |
| `@shipde/worker` | 3.6 | 0.8 | 6.4 | 1.5 | 470 | 299 | 0 / 0 |
| `@shipde/config` | 1.4 | 0.3 | 2.5 | 0.4 | 204 | 74 | 0 / 0 |
| `@shipde/contracts` | 1.5 | 0.3 | 2.3 | 0.3 | 230 | 70 | 0 / 0 |
| `@shipde/testkit` | 3.3 | 0.6 | 5.0 | 1.1 | 472 | 201 | 0 / 0 |
| `@shipde/ui` | 1.2 | 0.3 | 1.7 | 0.1 | 171 | 75 | 0 / 0 |
| Sum | 36.1 | 6.6 | 55.1 | 12.5 | 3,352 | 1,976 | |

Whole `pnpm typecheck` flow on tsgo (`typecheck:scripts` + forced `turbo typecheck --concurrency=2`, 12 tasks
including the four package builds): 20.8 s wall, exit 0.

## Diagnostic parity (AC1, AC2)

Before the config fixes, tsgo differed in three projects, and each difference was fixed at the source:

| Project | tsgo before fix | Cause (TypeScript 7 default change) | Fix (same strictness) |
| --- | --- | --- | --- |
| api, worker | TS5102 `baseUrl` removed; nothing checked | `baseUrl` no longer supported | `"rootDir": "./src"` replaces `"baseUrl": "./"` (no import used `baseUrl`; same output layout). Landed on main with TASK-AI-269, which made the identical edit, so this branch no longer carries it |
| config | 18 errors (TS2503/TS2591 `NodeJS`/`process`, TS7006) | `types` now defaults to `[]`, so `@types/node` was no longer auto-included | `"types": ["node"]` |
| api, worker | (preventive) | same | `"types": ["node"]`; tsc also passes with it, so no global type was silently relied on |

Injected-error probe (one real file per project, appended block, restored with `git checkout` afterwards):

| Project | File | tsc | tsgo | file+line+col+code | Message text |
| --- | --- | ---: | ---: | --- | --- |
| root | `scripts/verify-perf.ts` | 18 | 18 | identical | identical |
| api | `src/addresses/addresses.controller.ts` (incl. `@Post(42)` TS2345, property `@Req()` TS1240, contract response TS2739) | 14 | 14 | identical | 1 differs: union members printed in sorted order |
| web | `src/app/admin/page.tsx` (incl. `<Link hrefx>` TS2322, `className={1}`, `useRouter().replace(1)`) | 23 | 23 | identical | 1 differs: object-literal properties listed in source order |
| worker | `src/dispatcher/outbox.dispatcher.ts` (incl. `process.env` TS2322, `setTimeout('x','y')` TS2769) | 11 | 11 | identical | 1 differs: TS2769 elaborates only the last overload |
| config, contracts, testkit, ui | `telemetry.ts`, `imports.ts`, `auth/index.ts`, `index.ts` | 9 each | 9 each | identical | identical |

With generated Next.js route types present (`apps/web/.next/types`, copied from a recent build), web also reports 0/0.
On errors, tsc exits 2 and tsgo exits 1; every caller treats any non-zero exit as failure.

## Build output (AC3)

`tsc` and `tsgo` emitted into separate directories for api, worker, config, contracts, testkit and ui: the same file
set (1,002 files). Every `.js` file is identical after removing whitespace (tsgo keeps `__metadata` arrays on one
line). 72 `.d.ts` files differ only in quote style, union-member order and property order, which are type-equivalent;
api, worker and web type-check clean against the tsgo-built package declarations.

## TypeScript 5 kept for Next.js and tooling

- `next build` (web): Next.js runs its own type-check step through the `typescript` JavaScript API, which tsgo does
  not provide. That step cannot run on tsgo, so `typescript@^5` stays a web devDependency. The `next` tsconfig plugin
  is an editor language-service plugin; neither compiler reads it.
- `typescript@^5` also stays in the other workspaces and the root as the peer of Prisma, `openapi-typescript` and the
  root `@typescript-eslint/parser` (AST parser of `check-no-hardcode.mjs`), and for `tools/factory/style-money-guard.mjs`, which imports the TypeScript AST API. None of
  these runs a type-check.

## Notes

- Decision: `@typescript/native-preview` (binary `tsgo`), as the owner asked. TypeScript 7.0.2 GA ships the same
  compiler as `tsc` inside the `typescript` package, but installing it would replace the TypeScript 5 JavaScript API
  that Next.js, typescript-eslint and Prisma need. Follow-up: move to `typescript@7` when those support it.
- Decision: the root `scripts/` type-check becomes `pnpm typecheck:scripts`, used by `pnpm typecheck` and by the CI
  pull-request path, which previously skipped it. One command, local and CI.
- Decision: `build` scripts move to tsgo too (owner: replace everywhere), justified by the emit comparison.
- `turbo.json`, `lefthook.yml`, `scripts/ai/prepush-check.mjs` and `tools/factory/verify-catalog.json` need no edit:
  they call `pnpm typecheck` or the package scripts, and `tsconfig*.json` changes already force the full pre-push run.

## WHERE (key files)

- `package.json:18` `typecheck` and `package.json:19` `typecheck:scripts`.
- `apps/api/package.json:11`, `apps/web/package.json:14`, `apps/worker/package.json:11`, `packages/config/package.json:22`,
  `packages/contracts/package.json:20`, `packages/testkit/package.json:21`, `packages/ui/package.json:20` (`typecheck`;
  the `build` scripts and testkit `test` sit beside them).
- `apps/api/tsconfig.json:6` and `:14`, `apps/worker/tsconfig.json:6` and `:14`, `packages/config/tsconfig.json:9`.
- `.github/workflows/current-application.yml:107` pull-request path runs `pnpm typecheck:scripts`.

## Verification commands

```sh
pnpm install --frozen-lockfile
pnpm --filter @shipde/config --filter @shipde/contracts --filter @shipde/testkit --filter @shipde/ui run build
pnpm typecheck
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi TASK-AI-272 --file docs/product-spec/work-items/TASK-AI-272.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
git diff --check origin/main...HEAD
```

## Verify & RED

- RED: before the tsconfig fixes, tsgo failed api and worker with TS5102 and config with 18 errors that tsc did not
  report; after them, every project is 0/0 under both compilers.
- Injected-error probe: both compilers fail every project with the same diagnostic locations and codes (table above).
- GREEN: `pnpm typecheck` exits 0 (root `tsgo -p tsconfig.json --noEmit` plus 12 Turbo tasks on tsgo).
