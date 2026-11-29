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

## Factory-native handoff and CI

- Run `node tools/factory/runner.mjs validate <work-item.json>` to check the JSON item, spec
  source, adapter and verify catalog before dispatch. This command leaves profile and host
  isolation checks to dispatch and does not claim a slot or run a model.
- Run `node tools/factory/runner.mjs status <ID>` from the owning checkout to read a Factory
  checkpoint. A missing checkpoint returns exit 1. Existing Controller checkpoints and Markdown
  Work Items still use their original commands.
- The Windows CI job runs `pnpm test:factory` alongside `pnpm test:brain` before either legacy
  entry point is removed. Its first hosted run is part of the cutover evidence.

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

## Caller inventory at `aca59b05` (G4.1)

Produced by `node tools/factory/old-harness-callers.mjs` (`--json` for every line number). It
greps tracked files, case-insensitively and NUL-separated, for any spelling of the old roots
(`tools/ai-brain/`, `scripts/ai/control.ps1`, and `tools/ai-dashboard/` and
`tools/controller-eval/`, which retire with it under D7) and for the `test:brain` and
`test:prompts` scripts. Results fall into three groups:

- **runtime** (code, config, workflows): 27 files;
- **instructions** (`AGENTS.md`, `CLAUDE.md`, Markdown under `10-ai-collaboration/`, READMEs, at any depth): 24
  files, because an agent reading them would be sent to a missing file;
- **archive** (history, audits, evidence, data files such as the delivery register): 91 files, not
  blocking.

`--host` adds Windows scheduled tasks; only the task path and state are printed, never action
arguments, and a failed query is an error, not "none". One task matches:
`ShipDeShipDe-AA-Snapshot` (Ready), which runs `tools/ai-brain/aa-snapshot.js` from
`.worktrees/p-run-main`.

`--check` exits 1 while any runtime or instructions reference, matching task or failed host
query remains. The file scan cannot see the host: without `--host` it says so, and the deletion
needs a clean `--check --host` on the factory machine as well as green CI. The scan always covers
the whole repository, whichever subdirectory it starts from, and an explicit `--host` that cannot
run (not Windows, no `SystemRoot`, query error) fails the check; CI on Linux uses repo-only
`--check`.

| Group | Runtime callers | Planned step |
| --- | --- | --- |
| CI and gates | `.github/workflows/ai-brain-tests.yml` (`test:brain`), `current-application.yml` (`test:prompts`, i.e. controller-eval), `feature-contract-gate.yml` (`control.ps1 -Action Test`), `package.json`, `scripts/ai/check-no-hardcode.mjs` and its allowlist and baseline, `.gitleaks.toml`, `docs/product-spec/scripts/pr_contract_policy.json`, `validate_pr_contract.py` (reads `tools/ai-brain/data/tool-manifest.json`), `validate_docs.py`, `tools/ai-guard/test/verify-trivy.test.js` | `test:factory` runs beside `test:brain` first (Codex slice). Retarget the hardcode guard, move the tool-manifest read, remove `control.ps1` and `test:prompts` from the gates. |
| Controller entry scripts | `scripts/ai/goal-resume.ps1`, `hermes-chat.ps1`, `install-control-shortcut.ps1`, `schedule-task.ps1`, `start-work-item.ps1` | Retire with the Controller, or point at `tools/factory`. |
| Isolation scripts | `scripts/ai/isolation/New-WorkerUser.ps1`, `Remove-WorkerIsolation.ps1` | Comments name an ai-brain test as the extraction contract; move that test or drop the coupling. |
| Dashboard launchers (D7) | `DASHBOARD.html`, `open-dashboard.bat`, `scripts/ai/start-ai-dashboard.ps1` | Retire with the dashboard. |
| Context pack | `tools/repomix/proof.js`, `tools/repomix/run.sh` | Port `context-pack` or retire the proof. |
| Manifests and ignores | `tools/ecosystem-manifest.json`, `.gitignore`, `.prettierignore` | Remove the entries in the deletion commit. |
| Instructions | `AGENTS.md`, `docs/product-spec/AGENTS.md`, `scripts/ai/README.md`, `scripts/ai/agy-pool/README.md`, `docs/product-spec/README.md`, and 19 Markdown files under `10-ai-collaboration/` | Point at `tools/factory` or mark the passage historical. |
| Scheduled task (host) | `ShipDeShipDe-AA-Snapshot` | Disable or delete before the folder goes; the operator owns host tasks. |

`tools/ai-brain/jev.js` and `combo-jev-select.js` have no callers outside the retired set. Inside
it they are loaded by `cli/commands.js:324`, `orchestrate.js:56`,
`orchestrate/candidate-select.js:11,15`, `routing.js:29` and tests, so they go with the folder.
