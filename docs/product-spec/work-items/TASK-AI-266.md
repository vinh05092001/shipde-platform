# TASK-AI-266 — Keep the API test list in one manifest file per feature

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-266` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 386 |
| Base | `5065caba` |
| Difficulty | L2 |
| Risk | Tier B tooling: changes how `pnpm --filter @shipde/api test` lists its commands. The commands, their order and the shell they run in are unchanged. `turbo.json`, `scripts/ai/prepush-check.mjs`, `.github/` and `tools/factory/` are unchanged and do not read the script's content. |
| Reuse Decision | IN_REPO: the existing command list in `apps/api/package.json`; Node's `child_process.spawnSync` with `shell: true`, which uses the same shells as pnpm scripts. No new dependency. |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `feat/task-ai-266-api-test-manifest` |
| Allowed paths | `apps/api/scripts/run-test-manifest.mjs`, `apps/api/test-manifest/*.txt`, the `test` script in `apps/api/package.json`, this Work Item and its register row |

## Outcome

`apps/api/package.json` held the whole API test list as one `scripts.test` string of 65 commands joined with `&&`.
Every feature branch appended to that line, so nearly every merge of main conflicted on it (18 of 22 open branches
conflicted only there). The list now lives in `apps/api/test-manifest/`, one file per feature or area, and
`scripts.test` is `node scripts/run-test-manifest.mjs`. A feature adds its own file and never edits a shared line.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | The flattened manifest equals main's old `scripts.test` split on ` && `: same 65 commands, same order, same text. | Equivalence check below: `old 65 manifest 65 identical true` |
| AC2 | The runner runs files in sorted filename order and lines in order through the platform shell (cmd.exe on Windows, sh elsewhere) in `apps/api`, skips blank and `#` lines, stops at the first failing command and exits with its exit code, naming the file and line. | Temp manifest run directly and via `pnpm test`: exit 3, `020-fail.txt:2`, later lines not run |
| AC3 | It fails closed with exit 1 when the directory is missing or empty, an entry is not `NNN-slug.txt`, a file cannot be read, or a file lists no command. | Temp manifest cases below |

## Convention for new API tests

- Add `apps/api/test-manifest/NNN-<feature-slug>.txt`, one command per line, written exactly as it would have been
  appended to the old `&&` chain. Pick a free three-digit prefix: files run in sorted order and the existing ones leave
  gaps of 10. New features normally take the next free number after the highest one (after `260`).
- Do not edit another feature's file unless the change is about that feature's tests.
- `node apps/api/scripts/run-test-manifest.mjs --list` prints the flattened list.

## Notes

- Decision: plain text files instead of JSON or a JS list, so two branches adding tests touch different files and
  a line reads exactly like the old script segment.
- Decision: strict file names and fail-closed checks, so a misnamed or empty file cannot silently drop tests.
- Decision: the runner prints `> [file:line] command` before each command so a failure in CI points at its file.
- The first split follows the old order exactly; area files group consecutive commands only.
- Branch prefix is `feat/` because the binding rules allow only `feat/` or `fix/` for Work Item branches.

## WHERE (key files and lines)

- `apps/api/scripts/run-test-manifest.mjs:24-51` reads and validates the manifest; `:59-70` runs each command and
  stops at the first failure.
- `apps/api/package.json:12` script `test`.
- `apps/api/test-manifest/010-foundation.txt` to `260-carrier-connection-test.txt`.

## Verification commands

```sh
node apps/api/scripts/run-test-manifest.mjs --list
pnpm --filter @shipde/api lint
pnpm --filter @shipde/api typecheck
pnpm format:check
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi TASK-AI-266 --file docs/product-spec/work-items/TASK-AI-266.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
node apps/api/scripts/run-test-manifest.mjs --list
```

RED: on the base there is no manifest and every branch that adds an API test edits the same `scripts.test` line.
GREEN: `--list` prints the same 65 commands as main's old script, and a feature adds only its own manifest file.
The full API suite needs the isolated database gate and runs there and in CI.
