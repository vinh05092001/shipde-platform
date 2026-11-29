# Mini AI Factory freeze

Frozen on 2026-11-29 at `main` `786fc139`. From 2026-11-30, work goes to product code (`#670`
and the roadmap) through the normal repository workflow. Nothing here blocks that workflow. This
note records what works, what is missing and what must not be removed, so the factory can be
resumed without rediscovering it.

## Do not remove yet

Required CI on every product pull request still calls the old harness. Deleting any of these
breaks every product PR:

- `.github/workflows/feature-contract-gate.yml` (required check `contract`) runs
  `scripts/ai/control.ps1 -Action Test`.
- `docs/product-spec/scripts/validate_pr_contract.py` reads
  `tools/ai-brain/data/tool-manifest.json`. `validate_docs.py` lists `scripts/ai/control.ps1`.
- `.github/workflows/current-application.yml` runs `pnpm test:prompts`, which is
  `bash tools/controller-eval/run.sh`.
- `.github/workflows/ai-brain-tests.yml` runs `pnpm test:brain`.

`node tools/factory/old-harness-callers.mjs --host` lists every caller: 27 runtime files,
24 instruction files and the scheduled task `\ShipDe\ShipDe-AA-Snapshot`, which the operator
must disable before `tools/ai-brain` goes. `AGENTS.md` still points authors to
`tools/ai-brain/validate-work-item.js` and `resume-status.js`. Follow
`docs/ai-factory/removal-plan.md` and delete only when the `--check` guard reports zero.

## What works

| Area | State | Evidence |
| --- | --- | --- |
| Runner safety | Claims, one writer slot per machine, private-directory proof, wall-time limit with Job Object kill and stop proof, post-round gate (allowed paths, protected paths, verify steps with structured counts), usage `UNKNOWN` without a receipt | `pnpm test:factory` 119/119 at `f4576d37` |
| Git Bash start | The private-directory proof reads the SID from the Windows identity API | `#681` |
| Model and effort | One model and effort per adapter and risk level from `tools/factory/model-tiers.json`; L3 and L4 use the top step; the runner and the live contract check build argv the same way; no escalation | `#682` |
| Old-harness inventory | `old-harness-callers.mjs --check` fails while live callers remain | `#678` |
| Windows CI | Hosted Windows job for `pnpm test:factory`, `runner.mjs validate` and `status`, ACL fixes for hosted runners | `#680` (open at freeze time) |
| Codex profiles | `codex-1` to `codex-5` are logged in (`codex-profiles.mjs status`; login only, not quota) | checked 2026-11-29 |
| Real runs | Two isolated Codex replays of FEAT-CAR-01; the second reached `VERIFIED_LOCAL` first time, Playwright 17/17, not published | `TASK-AI-240.md`, `TASK-AI-241.md` |

## What is missing before an unattended run

1. **Adapter verification.** `claude` and `codex` are `verified: false` in
   `tools/factory/adapters.json`, so the runner refuses them. Needs
   `node tools/factory/adapters/contract.mjs <name> --live --risk L1` plus a pilot, then the
   operator's sign-off.
2. **Reviewer in the loop.** `reviewer.mjs` and `staged-publication.mjs` are used only by tests.
   There is no trusted reviewer transport that reports the real upstream model.
3. **Publication.** The runner never pushes or opens a pull request (v1 by design, POLICY D5).
   Letting it do so is an operator decision.
4. **Tests per risk.** `tools/factory/verify-catalog.json` requires only lint, typecheck and
   format for every risk level, L4 included, and has two product test steps. Each product area
   needs catalog steps, and L3/L4 should require tests.
5. **Queue and scheduler.** D3 (issues labelled `factory:ready`) and D9 (Task Scheduler) exist
   only as decisions.
6. **CI coverage.** `pnpm lint:style-money` is not in any workflow. `pnpm test:factory` is in CI
   only once `#680` merges.
7. **Product decisions.** POLICY names `BLOCKED_DECISION`, but the runner has no such status.
8. **Holdout tests.** `tests/holdout/` holds only a README.

Rough size: three to five working days with review, plus the operator decisions in items 1
and 3.

## AGY pool directories

On 2026-11-29 at 21:37 the operator created `C:\ProgramData\ShipDeFactoryPilot\agy01` to
`agy07`. Read back with `Get-Acl` the same evening: every directory is owned by `gumac`, does not
inherit, and grants `SYSTEM` and `Administrators` full control, `gumac` full control, and only
its own `agyNN` user Modify. `Authenticated Users` has no entry.

There is no AGY adapter yet; `tools/factory/adapters/agy-pool.mjs` is the missing piece. It
needs its own directory rule: `makePrivateDir` in `tools/factory/logs.mjs` accepts only the
current user and `SYSTEM`, so it rejects these directories (the `Administrators` and second-user
entries count as foreign). POLICY D4 also requires checking that AGY is used through a route
Google supports for scripted use before any pilot.

## Kept aside

- **Spreading Codex items across profiles** is not applied. The OpenAI Terms of Use forbid
  circumventing rate limits (Decision-Log, 2026-11-29 18:39). The code sits on the unpushed local
  branch `wip/task-ai-247-profile-pool`.
- **In-turn cut-offs** (token, loop and diff-size limits) wait for telemetry from real runs. The
  limits proposed so far would have stopped both real Codex runs.
- **Headless Claude without MCP** (`--strict-mcp-config`) needs an argv test and a real CLI
  preflight.

## Resuming

Start with an L1 pilot on the FEAT-CAR-01 replay: run the live contract check for one adapter,
run the item to `VERIFIED_LOCAL` and read the real `.factory/telemetry.jsonl`. Then decide items
1 to 4 above from those numbers.
