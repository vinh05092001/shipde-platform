# TASK-AI-263 — Let ai:check skip the full test run when only documentation changed

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-263` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 381 |
| Base | `7beca86c` |
| Difficulty | L4 |
| Risk | Gate change (`AGENT-OPERATING-RULES.md` L4: gate/security): changes the local pre-push gate. CI stays authoritative and unchanged; any doubt still runs the full suite. Strongest cross-family pair and standing operator merge sign-off under D5. |
| Reuse Decision | IN_REPO: the existing coverage check in `scripts/ai/prepush-check.mjs`; pnpm's changed-files-ignore-pattern option; Turbo's named `--filter` |
| Assigned author | Claude |
| Reviewer | Codex, strongest tier, independent, exact head; operator merge sign-off (D5) |
| Branch | `feat/task-ai-263-prepush-docs-narrowing` |
| Allowed paths | `scripts/ai/prepush-check.mjs`, `tools/ai-brain/test/task-ai-263-prepush-docs-narrowing.test.js`, the expectations in `tools/ai-brain/test/task-ai-162-prepush-check.test.js` that encode the old Turbo fallback, the ai:check paragraphs of `docs/product-spec/docs/10-ai-collaboration/AI-TOOLCHAIN-DECISIONS.md`, this Work Item and its register row |

## Outcome

`pnpm ai:check` narrowed tests only when every changed file lay inside a workspace. Every feature PR also changes its
Work Item and register row, so it always ran the full suite (about 11 minutes and 4 GB). Documentation that nothing in
`pnpm test` reads no longer counts: root `*.md`, `docs/**/*.md` and the delivery register. Docs that code or tests read
still force the full run: `docs/product-spec/contracts/**` (contract:check, the RBAC spec), `docs/product-spec/scripts/**`
(validators, PR policy), the catalog and evidence files `scripts/verify-inventory.ts` reads, and every non-Markdown file.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | Only ignorable docs changed: the test gate prints `PASS pnpm test (docs only)`; format, lint, typecheck, secrets and diff-check still run. | `task-ai-263` test; dry run on a docs-only scratch commit chose `[]` |
| AC2 | Docs plus a workspace change narrow to `turbo run test test:audit --filter=<name>...` over the pnpm-selected workspaces (with the docs ignored) plus `@shipde/config` and `@shipde/testkit`. The dry run must show a runnable `test` for each selected workspace and testkit, and `test:audit` where the script exists. There is no pnpm-filter fallback. A selected `apps/web`, `packages/ui` or `packages/contracts` (read by the root a11y, visual, perf and contract:check steps) forces full. | `task-ai-263` test; dry runs below |
| AC3 | A read-by-code doc, any manifest or shared config (`package.json` anywhere, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.npmrc`, `turbo.json`, `tsconfig*.json`, ESLint/Prettier config, `prisma/**`, `*.prisma`), `scripts/`, an untracked file or a failed probe, including a failed or throwing Turbo probe, forces full `pnpm test`. | `task-ai-263` and `task-ai-162` tests |
| AC4 | `SHIPDE_AI_CHECK_FULL=1` (exact value) forces full `pnpm test`. | `task-ai-263` test |

## Notes

- Intended behaviour change: a failed or throwing Turbo probe used to run the pnpm workspace filter (TASK-AI-162). It now
  runs full `pnpm test`. The TASK-AI-162 tests that encoded the old fallback were updated.
- `docs/product-spec/docs/00-control/TRACEABILITY.md` and the register are read by
  `docs/product-spec/scripts/validate_docs.py`, which runs in CI, not in `pnpm test`. Ignoring them locally is acceptable.

- Review 2 decisions (Codex FAIL on `e93e5c8e`):
  - The pnpm-filter fallback is removed. It ran workspace `test` scripts without Turbo's `build` dependency, so a
    broken build could pass. Anything Turbo cannot verify now runs full `pnpm test`.
  - Turbo runs named workspaces (`--filter=<name>`) instead of `--affected`, so Turbo's own change detection cannot
    widen or shrink the verified pnpm selection when docs changed. Named filters keep the build graph: a Turbo 2.10.12
    dry run on `@shipde/api` lists `@shipde/api#build` and its dependency builds before `@shipde/api#test`.
  - `@shipde/testkit` and `@shipde/config` always join a narrowed run. `packages/testkit/src/database.test.ts`
    asserts the API readiness diagnostic, which is not visible in the dependency graph. `@shipde/config` has no `test`
    script today, so only testkit's `test` must be runnable.
  - Manifest and config changes force full tests, because only the full run has the clean-install audit
    (`apps/web/src/tests/regression-audit.test.ts`).

## WHERE (key files and lines)

- `scripts/ai/prepush-check.mjs` `isIgnorableDoc()` and `affectedTestArgs()`.
- `docs/product-spec/docs/10-ai-collaboration/AI-TOOLCHAIN-DECISIONS.md:9`.

## Verification commands

```sh
node --test tools/ai-brain/test/task-ai-162-prepush-check.test.js tools/ai-brain/test/task-ai-263-prepush-docs-narrowing.test.js
pnpm format:check && pnpm lint
node tools/ai-brain/validate-work-item.js --wi TASK-AI-263 --file docs/product-spec/work-items/TASK-AI-263.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
node --test tools/ai-brain/test/task-ai-263-prepush-docs-narrowing.test.js
```

Dry runs of `affectedTestArgs` with real git, pnpm and Turbo on a detached `origin/main` (`ecdd137a`), using tracked
working-tree edits that were restored afterwards: `README.md` plus a Work Item gave `[]`; adding an `apps/api` source
edit gave `exec turbo run test test:audit --filter=@shipde/api --filter=@shipde/config --filter=@shipde/testkit`; the
same with a failing Turbo probe gave `["test"]`; adding an `apps/worker/package.json` edit gave `["test"]`.

RED: this test against the base `prepush-check.mjs` fails 5 of 9 tests; after the review fixes, against `7e3c66f0` it
fails 4 of 12; after review 2, against `e93e5c8e` it fails 4 of 12. GREEN: all 39 tests in this file and
`task-ai-162-prepush-check.test.js` pass.
