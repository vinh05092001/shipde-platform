# Mini AI Factory policy

Status: **approved by the operator on 2026-11-29 10:17 (+07)**, decisions D1–D12 as proposed in
the Master Plan (relayed by AGY 08; see `docs/ai-factory/Decision-Log.md`). The policy takes
effect on `main` when this file is merged. Until a capability below is verified, the factory
keeps it off.

## Standing Ship Dễ engineering authorization

Vinh authorized continuous engineering on 2026-12-01. Claude and Codex may
choose approved backlog items, decide routine implementation scope and merge
L1–L3 PRs under the checks below. For those tiers this replaces the prior
per-PR operator merge step. The existing author and reviewer tiers still
apply. L4 sign-off remains in the binding role rules pending a coordinated
update of those rules.

- Assign independent items to separate worktrees. Keep an exclusive claim
  for each item and each writer profile across runner instances. Serialize
  Docker and database gates on the 16 GB host. Parallel mode requires a
  reviewed and merged runner, proven account isolation, and gate recovery.
- Pin each attempt to one verified profile with confirmed account authorization.
  On `BLOCKED_QUOTA`, preserve the blocked attempt and record its writer family,
  actual model and provider-confirmed retry time when available. An idle eligible
  profile may take independent approved work. Once the blocked attempt is
  confirmed stopped, the controller may record a new attempt on another
  authorized route if it complies with provider limits. Preserve the prior
  receipt and record the new adapter, profile and actual model. Automatic
  selection and quota fallback stay off.
- Merge after a reviewer from a different model family gives PASS for the
  exact head and required CI succeeds for that head and applicable base.
  Use an exact-head condition when submitting the merge. A new head requires
  a new exact-head review and applicable CI. A cancelled, skipped or missing
  required check does not qualify.
- Resume the eligible backlog after recording the actual result. AGY 08
  reports progress. A blocked item leaves unrelated eligible items available.
- Windows AGY uses the existing Task Scheduler lane on Windows 10 with
  `--mode accept-edits` and without `--sandbox`. The accepted stop check is a
  matching worker receipt followed by Scheduler Ready, with gumac trusted.
  The worker can write the receipt. Use profiles verified on a
  provider-supported route.

Release to production, protected gate changes and product requirements
outside the approved backlog retain their existing ownership. Changes to
`.github/`, gate configs, scan allowlists or baselines require explicit scope
approval. A runner capability becomes available once its implementation is
verified.

## What the factory may do on its own

- Pick the next work item whose JSON validates (`tools/factory/schemas/work-item.schema.json`)
  and whose source is an approved spec in `docs/product-spec/`.
- Create a `factory/<id>` worktree from the item's base commit.
- Call a writer adapter marked `verified: true` in `tools/factory/adapters.json`.
- Repair at most `budget.repairRounds` times (never more than 2), then stop as `BLOCKED_REPAIR`.
- Record every round in `.factory/telemetry.jsonl`.

## What it may never do

- Change anything in `tools/factory/protected-paths.json` from a `factory/*` branch: holdout
  tests, `.github/`, lint and scan configs, hook config, dependency manifests, this policy,
  `AGENTS.md` or the factory itself.
- Read `.env` files or production credentials, or run destructive commands
  (`tools/factory/hooks/scope-guard.mjs` lists them).
- Approve its own work. A bot approval never counts toward a required approval.
- Proxy OAuth logins, or switch accounts or profiles to get around a provider limit.

## Decisions D1–D12

| ID  | Decision                                                                                                                                                                                                                                                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | `feat/mini-ai-factory-v1` may be pushed and its PR opened, though it changes `.github/`, ESLint config and `pnpm-lock.yaml`. It merges only with GitHub CI fully green; `Factory protected paths` becomes a required check on `main`; bot approvals do not count.                                                                                                                          |
| D2  | `scripts/ai/prepush-check.mjs` keeps `stdio: 'ignore'` so gate output cannot leak credentials. Diagnosis uses structured, redacted receipts.                                                                                                                                                                                                                                               |
| D3  | Work queue: GitHub Issues labelled `factory:ready`. Morning report: one standing issue "Factory Report", plus a short note through AGY 08.                                                                                                                                                                                                                                                 |
| D4  | Pin one profile per attempt (agy01–agy07, agy09, agy10, codex-1–codex-5, or verified Claude). agy08 only coordinates. Record `BLOCKED_QUOTA` and retry time (`UNKNOWN` unless the provider states it). New attempts follow the standing authorization. No OAuth proxy, limit evasion or automatic selection and fallback. Confirm the Google-supported scripted route before an AGY pilot. |
| D5  | Merge L1–L3 under the standing authorization after exact-head cross-family PASS and required green CI. L4 and production retain their explicit sign-off rules. Changes to `.github/`, gate configs, scan allowlists or baselines retain their scope approval requirements.                                                                                                                 |
| D6  | L3 and L4 use the highest model tier available. A vision model's judgement of UI is advisory and is never a gate.                                                                                                                                                                                                                                                                          |
| D7  | `tools/ai-dashboard` and `tools/controller-eval` retire with `tools/ai-brain` in Goal 4. A new view reads `.factory/telemetry.jsonl` directly.                                                                                                                                                                                                                                             |
| D8  | `pg_amcheck` may run on the dev database (report first if an extension is missing; no DDL without asking), and a backup/restore drill runs on a disposable instance.                                                                                                                                                                                                                       |
| D9  | One-time permission to register a background Task Scheduler task for a low-privilege user, in the logon mode that is verified to run while the machine is locked.                                                                                                                                                                                                                          |
| D10 | Close the 35 candidate PRs by the verified ID+SHA manifest. Keep `#670` and the 11 PRs awaiting the operator. No bulk deletion of the 134 refs.                                                                                                                                                                                                                                            |
| D11 | At least 80% of runs and time go to product work, at most 20% to AI infrastructure.                                                                                                                                                                                                                                                                                                        |
| D12 | JEV leaves the main path: it does not block or choose models. It may run in shadow for an A/B comparison in Goal 2, before removal in Goal 4.                                                                                                                                                                                                                                              |

## Model choice and identity

Status: today the runner only enforces the chosen writer adapter. Reviewer pinning and the
cross-family rule are policy without enforcement yet (the work item's `reviewer` field is
optional and the runner does not run reviews). The tier check and the `upstreamModel` field
are built in G2.1.

- Each attempt pins the resolved writer and the review records its reviewer (adapter and profile). The reviewer is from a
  different model family than the writer.
- `tools/factory/model-tiers.json` sets the model and effort each risk level asks for, passed to the CLI on every round and by the adapter contract check. There is no automatic escalation.
- Codex profiles live in `~/.codex-pool/codex-1` to `codex-5`. Each profile directory grants only the operator and SYSTEM. The pool root may also grant Codex's sandbox group `CodexSandboxUsers` ReadAndExecute with no inheritance, and nothing more (operator, 2026-11-30 15:05). The Codex adapter runs with `-c windows.sandbox=elevated`.
- Each adapter in `tools/factory/adapters.json` declares its tier. The runner refuses an L3/L4
  item whose adapter is below the top tier.
- Every round records the model that actually answered (`upstreamModel`) when the CLI reports
  it, otherwise `UNKNOWN`. A review whose upstream model cannot be shown to differ from the
  writer's is not counted as independent.

## Where a person decides

| Change                                        | Who signs off                                                                                 |
| --------------------------------------------- | --------------------------------------------------------------------------------------------- |
| L1                                            | Required CI and independent cross-family PASS for the exact head under D5.                    |
| L2                                            | Required CI and independent cross-family PASS for the exact head under D5.                    |
| L3 (migration, webhook, job, multi-table)     | High-tier author and high-tier exact-head cross-family PASS, then required green CI under D5. |
| L4 (money, auth, RBAC, tenant, gate/security) | As L3 with the strongest cross-family pair and explicit human sign-off (`AGENTS.md`).         |
| Release to production                         | The operator.                                                                                 |
| Product decision not in the spec              | The operator. The item stops as `BLOCKED_DECISION`.                                           |

## Reporting

Each morning the operator gets one list grouped as MERGED, VERIFIED_PR and BLOCKED, each with a
link to its evidence (commit, gate log, review verdict), in the issue named in D3.
