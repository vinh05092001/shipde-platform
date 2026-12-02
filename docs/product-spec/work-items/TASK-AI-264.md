# TASK-AI-264 — Run pnpm test:specs with Git for Windows bash instead of WSL bash

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-264` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 382 |
| Base | `123bd691` |
| Difficulty | L2 |
| Risk | Tier B tooling: changes how the root `test:specs` script starts `tools/openspec-check/run.sh`. CI (Linux) still runs plain `bash` on the same script; `.github/`, `turbo.json` and `scripts/ai/prepush-check.mjs` are unchanged. |
| Reuse Decision | IN_REPO: the existing `tools/openspec-check/run.sh`; Node's `child_process.spawnSync`; `git --exec-path` to locate Git for Windows |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `fix/task-ai-264-test-specs-git-bash` |
| Allowed paths | `tools/openspec-check/run-sh.mjs`, the `test:specs` script in `package.json`, the `pnpm test:specs` trigger line in `docs/product-spec/docs/10-ai-collaboration/repo-integration/GROUP-2-WORKFLOW.md`, this Work Item and its register row |

## Outcome

`pnpm test:specs` ran `bash tools/openspec-check/run.sh`. On Windows pnpm runs scripts through cmd.exe, where `bash`
resolves to `C:\Windows\System32\bash.exe` (WSL). That booted the WSL VM (vmmem, about 1.2 GB) and, now that the WSL
distro is removed, fails outright. The script now runs `node tools/openspec-check/run-sh.mjs`, which starts `run.sh`
with Git for Windows bash on Windows and plain `bash` elsewhere, forwarding stdio, environment and exit code.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | On Windows, `pnpm test:specs` runs `run.sh` with Git for Windows `bin/bash.exe`, found from `git --exec-path` or else `Program Files\Git\bin\bash.exe`, and does not start the WSL VM. | `pnpm.cmd test:specs` from PowerShell; no vmmem afterwards |
| AC2 | If no Git for Windows bash is found, the launcher exits 1 with a clear message and never falls back to System32 bash. | Code review of `run-sh.mjs` |
| AC3 | On other platforms the launcher runs plain `bash`, so CI (`pnpm test:specs` in `.github/workflows/current-application.yml`) is unchanged, and the exit code of `run.sh` is passed through. | CI on the PR; local exit code check |

## Notes

- Decision: a Node launcher rather than a cross-platform shell trick, because pnpm on Windows always uses cmd.exe and
  only Node is guaranteed on both sides. No new dependency.
- Decision: `tools/ecosystem-manifest.json` says CI runs `pnpm test:specs` via `tools/openspec-check/run.sh`, which is
  still true, so it is unchanged. The TASK-AI-232 test fixtures use the old command as sample data and are left alone.
- `docs/ai-audit/tool-usage-20261107.md` and `FEAT-CAR-02.md` are dated records and stay as written.

## WHERE (key files and lines)

- `tools/openspec-check/run-sh.mjs:11-27` finds Git for Windows bash, asking `git --exec-path` with `GIT_EXEC_PATH`
  removed so a custom value cannot redirect it; `:29-46` refuses a missing bash and passes the exit code through,
  re-raising the child's signal when it was killed by one.
- `package.json:45` script `test:specs`.

## Verification commands

```sh
pnpm.cmd test:specs
tasklist | grep -i vmmem
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi TASK-AI-264 --file docs/product-spec/work-items/TASK-AI-264.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
pnpm test:specs
```

On Windows run it as `pnpm.cmd test:specs` from PowerShell or cmd, then `tasklist | grep -i vmmem` must print nothing.

RED (operator report, not re-run so WSL is not started): on the base, `pnpm.cmd test:specs` resolves `bash` to WSL and
fails because no WSL distro is installed. GREEN: on this branch it runs `run.sh` with Git for Windows bash and exits 0.
