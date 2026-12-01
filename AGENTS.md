# Ship Dễ operating card

## Source of truth

Use [baseline and decisions](docs/product-spec/docs/00-control/BASELINE-AND-DECISIONS.md) → [vision and scope](docs/product-spec/docs/01-product/PRODUCT-VISION-SCOPE.md) → [feature catalog](docs/product-spec/docs/01-product/MASTER-FEATURE-CATALOG.md) → domain rules, states and API/data/UI contracts → Work Item and acceptance criteria → code. Code is implementation evidence. Record contradictions and stop.

Read the applicable sections of the [binding operating rules](docs/product-spec/docs/10-ai-collaboration/AGENT-OPERATING-RULES.md) and [shared contract](docs/product-spec/docs/10-ai-collaboration/AGENT-CONTRACT-DETAILS.md) before acting. This card is the entry point to those rules.

## Start and hand off

- Identify the Work Item, allowed paths, acceptance criteria, base SHA, checkout, owner and authority. Use the [Work Item template](docs/product-spec/docs/10-ai-collaboration/WORK-ITEM-TEMPLATE.md) and validate handoffs with `node tools/ai-brain/validate-work-item.js --wi <ID> --file <PATH> --register <REG> --strict`.
- After compaction or a handoff on active work, run `node tools/ai-brain/resume-status.js --wi <ID> --checkpoint <PATH> --checkout <PATH>`.
- The [protected-base policy](docs/product-spec/scripts/pr_contract_policy.json) and actual diff determine the PR route. Required CI and independent exact-head review apply to every route.
  - Tier A maintenance uses Goal, Scope and Verification.
  - Tier G governance adds Preservation and `READY_FOR_CODEX`. Check the protected-path exceptions first.
  - Tier B covers product, gate/security and mixed or unknown changes. One Work Item per branch/PR. Branch `feat/<wi>-<slug>` or `fix/<wi>-<slug>`. Title `[<WORK_ITEM_ID>] <business outcome>`.
  - Tier A and G carry no Work Item or register row. Follow the binding rules for title prefixes and closed Work Item cleanup.

## Build and verify

1. **Think before coding.** Trace callers and evidence. State assumptions and resolve conflicts.
2. **Keep it small.** Reuse repository logic first, approved dependencies second, and license-compliant OSS with recorded source, pin and SPDX third.
3. **Stay in scope.** One verifiable vertical slice. Preserve behavior outside the Work Item.
4. **Prove the outcome.** Use causal RED/GREEN for changed behavior. Run focused checks and record the command, result and unverified limits.

Before review run `git diff --check`, secret scan, the focused tests and the [applicable verification commands](docs/product-spec/docs/10-ai-collaboration/AGENT-CONTRACT-DETAILS.md#foundation-verification-commands). Use the [vertical definition of done and command list](docs/product-spec/docs/10-ai-collaboration/AGENT-OPERATING-RULES.md#definition-of-done) and the [PR evidence contract](docs/product-spec/docs/10-ai-collaboration/AGENT-CONTRACT-DETAILS.md#pull-request-evidence). Changed contracts require consumer, schema and compatibility checks. Apply the four engineering rules to delegated work.

## Hard limits and ownership

- Keep secrets and unnecessary PII out of logs, snapshots, errors and fixtures. Scope every tenant-owned read and write server-side. Use integer VND.
- Reconcile timed-out external create, cancel, redelivery and claim operations before retry. Primary actions and success states require real outcomes.
- Gate configs, allowlists, baselines, semgrep and `.github/` require explicit approval. Writers never approve their own work.
- Follow [role separation and routing](docs/product-spec/docs/10-ai-collaboration/AGENT-OPERATING-RULES.md#role-separation). L1/L2 require standard author and cross-family review. L3 requires high-tier author and high-tier cross-family review. L4 requires the strongest cross-family pair. The operator provides standing L4 merge sign-off under the binding contract. Protected changes and production retain separate approval.
- Keep one account for the Work Item when quota permits. Fix environment failures at the source. Route quota recovery through Controller/JEV under applicable provider rules. Escalate after at most two logic-repair rounds.
- Record real READY-to-merge time, repairs, gate time and cleanup in the PR receipt. Report tokens from receipts. Preview cleanup with `hygiene-check.js --dry-run`. Remove a worktree after verified ownership, merge, clean checkout, stopped session and link-safe removal. Record `CLEANED` from the cleanup receipt.

[Workflow](docs/product-spec/docs/10-ai-collaboration/SEMI-MANUAL-AI-WORKFLOW.md) · [Register](docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv) · [Control scripts](scripts/ai/README.md).
