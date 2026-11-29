# Removing the old harness (`tools/ai-brain`, `scripts/ai/control.ps1`)

Status: **not removed yet.** A caller scan at `093302ce` found live code, gates and CI that
still load these files. Deleting them now would break the items below, so removal follows the
"new path replaces old path" rule: each caller moves first, a check proves zero live callers,
then one commit deletes the old code.

## Live callers found

| Caller | What it uses | Effect of deleting now |
| --- | --- | --- |
| `tools/ai-dashboard/capacity-adapter.js:20-28`, `rotation.js:16-17,799` | `fitness`, `offerings`, `agy-identity`, `quota-store`, `limits`, `accounts`, `ceiling` | Dashboard fails to load. Out of scope for this branch. |
| `tools/controller-eval/render.js:5` | `prompt-compiler` | Controller eval breaks. Listed as a CI/security gate script in `AGENTS.md`. |
| `scripts/ai/check-no-hardcode.mjs:12,154-166,497-512` | scans `tools/ai-brain` | Hardcode guard (Definition of Done) would scan nothing. Must be retargeted to `tools/factory`. Gate change. |
| `.github/workflows/ai-brain-tests.yml` and `package.json` `test:brain` | runs `tools/ai-brain/test/*.test.js` | CI job fails. Replace with `test:factory`. `.github` change. |
| `docs/product-spec/scripts/pr_contract_policy.json:7` | `tools/ai-brain/test/**` as a maintenance path | Contract policy points at a missing folder. Policy change. |
| `AGENTS.md` (Operating OS) | `resume-status.js`, `validate-work-item.js`, `hygiene-check.js` | Instructions point at missing files. |
| 99 files under `docs/product-spec/` | references in contracts and workflow docs | Docs describe tools that no longer exist. |
| Scripts in `scripts/ai/` (`goal-resume.ps1`, `start-work-item.ps1`, `schedule-task.ps1`, isolation scripts, templates) | Controller entry points | Current Controller work stops. |

Real work still runs through the Controller until the operator approves the switch.

## Order

1. Pilot the factory on a closed work item with a verified adapter (see `POLICY.md`).
2. Move `resume-status.js` and `validate-work-item.js` behaviour the factory still needs into
   `tools/factory`, and point `AGENTS.md` at it.
3. Retarget `check-no-hardcode.mjs` to `tools/factory`; replace `ai-brain-tests.yml` with a
   `test:factory` job; update `pr_contract_policy.json`. These are gate and `.github` changes and
   need the operator's explicit approval.
4. Decide the dashboard and controller-eval: port the few modules they use, or retire them.
5. Add a check that fails while any file outside `tools/ai-brain` still references it.
6. Delete `tools/ai-brain/` and `scripts/ai/control.ps1` in one commit, with the docs update.

## Caller inventory at `fa72b09f` (G4.1)

Produced by `node tools/factory/old-harness-callers.mjs` (`--json` for every line number,
`--host` adds Windows scheduled tasks, `--check` exits 1 while any runtime caller or
scheduled task remains). It scans tracked files outside the old roots (`tools/ai-brain/`,
`scripts/ai/control.ps1`, and `tools/ai-dashboard/` and `tools/controller-eval/`, which retire
with it under D7) for those paths, relative `../ai-brain` requires, and the `test:brain` and
`test:prompts` scripts. Result: 26 runtime files, 113 docs files, 1 scheduled task.

| Group | Runtime callers | Planned step |
| --- | --- | --- |
| CI and gates | `.github/workflows/ai-brain-tests.yml:31` (`test:brain`), `.github/workflows/current-application.yml:119` (`test:prompts`, i.e. controller-eval), `.github/workflows/feature-contract-gate.yml:48` (`control.ps1 -Action Test`), `package.json:28,44`, `scripts/ai/check-no-hardcode.mjs`, `scripts/ai/hardcode-allowlist.json`, `scripts/ai/hardcode-baseline.json`, `.gitleaks.toml:23,42`, `docs/product-spec/scripts/pr_contract_policy.json:7,42,46`, `docs/product-spec/scripts/validate_pr_contract.py:139` (reads `tools/ai-brain/data/tool-manifest.json`), `docs/product-spec/scripts/validate_docs.py:18` | Add `test:factory` beside `test:brain` first; retarget the hardcode guard; move or drop the tool-manifest read; remove `control.ps1` from the contract gate and `test:prompts` from the application check. Gate and `.github` changes. |
| Controller entry scripts | `scripts/ai/goal-resume.ps1:76,78`, `hermes-chat.ps1:11`, `install-control-shortcut.ps1:9`, `schedule-task.ps1:71`, `start-work-item.ps1:28` | Retire with the Controller, or point at `tools/factory`. |
| Isolation scripts | `scripts/ai/isolation/New-WorkerUser.ps1:17,32`, `Remove-WorkerIsolation.ps1:25` | Comments name an ai-brain test as the extraction contract; move that test or drop the coupling. |
| Dashboard launchers (D7) | `DASHBOARD.html:115`, `open-dashboard.bat:25`, `scripts/ai/start-ai-dashboard.ps1:50` | Retire with the dashboard. |
| Context pack | `tools/repomix/proof.js:8,19,30`, `tools/repomix/run.sh:3` | Port `context-pack` or retire the proof. |
| Manifests and ignores | `tools/ecosystem-manifest.json:288,647,656,803,824`, `.gitignore`, `.prettierignore` | Remove the entries in the deletion commit. |
| Scheduled task (host, not repo) | `ShipDeShipDe-AA-Snapshot` (Ready) runs `tools/ai-brain/aa-snapshot.js` from `.worktrees/p-run-main` | Disable or delete it before the folder goes; the operator owns host tasks. |

`tools/ai-brain/jev.js` and `combo-jev-select.js` have no callers outside the old harness;
inside it they are loaded by `orchestrate.js`, `routing.js`, `combo-jev-select.js` and 15 tests,
so they go with the folder. No step deletes anything until `--check --host` reports 0 and CI is
green.
