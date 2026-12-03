# TASK-AI-273 — Accept 4-digit API test manifest prefixes and run them in numeric order

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-273` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 400 |
| Base | `a068d407` |
| Difficulty | L1 |
| Risk | Tier B tooling: changes which file names `apps/api/scripts/run-test-manifest.mjs` accepts and the order it runs them in. Every existing 3-digit file keeps its position (the `--list` output on main is byte-identical before and after). `turbo.json`, `scripts/ai/prepush-check.mjs`, `.github/` and `tools/factory/` are unchanged. |
| Reuse Decision | IN_REPO: the TASK-AI-266 runner; `node:test` for its test. No new dependency. |
| Assigned author | Claude |
| Reviewer | Codex or Claude, independent, exact head |
| Branch | `task/manifest-4digit` |
| Allowed paths | `apps/api/scripts/run-test-manifest.mjs`, `apps/api/scripts/run-test-manifest.test.mjs`, `apps/api/test-manifest/1995-test-manifest-runner.txt`, this Work Item and its register row |

## Outcome

Main's manifest reached `985-audit-correlation.txt`, and feature branches now add `1010-` to `1240-` files. The runner
accepted only `NNN-slug.txt` and sorted names as text, so a `1010-` file failed the whole API test run with
"unexpected entries" (and as text it would sort before `985-`). The runner now accepts a 3- or 4-digit prefix and runs
files by numeric prefix, then by file name.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | `NNN-slug.txt` and `NNNN-slug.txt` are accepted; files run in ascending numeric prefix order, ties broken by file name, so `1010-x` runs after `985-y`. | `run-test-manifest.test.mjs` ordering test: RED on the old runner, GREEN now |
| AC2 | Names with a 2- or 5-digit prefix, a non-hyphen separator or upper-case letters still fail closed with exit 1. | `run-test-manifest.test.mjs` rejection tests |
| AC3 | Main's flattened list is unchanged. | Old and new `--list` output on main compared byte for byte: identical, 101 commands |

## Notes

- Decision: a 4-digit cap, not unbounded, so a typo such as `12345-` still fails closed.
- Decision: `0990-x` and `990-y` share prefix 990 and are ordered by file name; no rule forbids padding.
- Decision: the test copies the runner into a temp directory with its own `test-manifest/`, so it exercises the real
  script without changing how it finds its manifest. Its own manifest file uses a 4-digit prefix (`1995-`), so CI runs
  the new path too.

## WHERE (key files and lines)

- `apps/api/scripts/run-test-manifest.mjs:17-24` file-name rule and numeric comparator; `:35-47` validation and sort.
- `apps/api/scripts/run-test-manifest.test.mjs` ordering and rejection tests.
- `apps/api/test-manifest/1995-test-manifest-runner.txt` wires the test into `pnpm --filter @shipde/api test`.

## Verification commands

```sh
node --test apps/api/scripts/run-test-manifest.test.mjs
node apps/api/scripts/run-test-manifest.mjs --list
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi TASK-AI-273 --file docs/product-spec/work-items/TASK-AI-273.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
node --test apps/api/scripts/run-test-manifest.test.mjs
```

RED: with main's runner the ordering test fails (`1010-quote-snapshot.txt` is an unexpected entry). GREEN: 5/5 pass.
