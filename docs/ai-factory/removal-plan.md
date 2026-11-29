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
