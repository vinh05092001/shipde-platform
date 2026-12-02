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
| Reuse Decision | IN_REPO: the existing coverage check and pnpm filter fallback in `scripts/ai/prepush-check.mjs`; pnpm's changed-files-ignore-pattern option |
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
| AC2 | Docs plus a workspace change narrow to that workspace and run both `test` and `test:audit` (`turbo run test test:audit --affected`, each task checked for coverage). pnpm gets the same ignore patterns; if Turbo still selects extra workspaces, the verified pnpm filter runs, unless a selected workspace has `test:audit`. A selected `apps/web`, `packages/ui` or `packages/contracts` (read by the root a11y, visual, perf and contract:check steps) forces full. | `task-ai-263` test; dry runs below |
| AC3 | A read-by-code doc, root config, lockfile, `prisma/`, `scripts/`, untracked file or failed probe, including a failed or throwing Turbo probe, still forces full `pnpm test`. | `task-ai-263` and `task-ai-162` tests |
| AC4 | `SHIPDE_AI_CHECK_FULL=1` (exact value) forces full `pnpm test`. | `task-ai-263` test |

## Notes

- Intended behaviour change: a failed or throwing Turbo probe used to run the pnpm workspace filter (TASK-AI-162). It now
  runs full `pnpm test`. The TASK-AI-162 tests that encoded the old fallback were updated.
- `docs/product-spec/docs/00-control/TRACEABILITY.md` and the register are read by
  `docs/product-spec/scripts/validate_docs.py`, which runs in CI, not in `pnpm test`. Ignoring them locally is acceptable.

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

RED: this test against the base `prepush-check.mjs` fails 5 of 9 tests; after the review fixes, against `7e3c66f0` it fails 4 of 12. GREEN: all 39 tests in this file and
`task-ai-162-prepush-check.test.js` pass.
