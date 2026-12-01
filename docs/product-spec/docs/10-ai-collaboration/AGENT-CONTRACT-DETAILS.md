# Ship Dễ — Shared Agent Contract

`TASK-AI-161` preserves the original root `AGENTS.md` text from commit `c6e71fcb9354cd2b14d1f5dcaed794abff306991` verbatim below. The short operating card remains root `AGENTS.md`; no rule is rewritten, dropped or weakened. In the preserved text, "this file" still refers to root `AGENTS.md`, and paths remain relative to the repository root. Source-of-truth precedence is unchanged.

## Section map

| Former `AGENTS.md` section | Location in this file |
|---|---|
| Opening paragraph | [Opening paragraph](#opening-paragraph) |
| Source of truth | [Source of truth](#source-of-truth) |
| Repository baseline | [Repository baseline](#repository-baseline) |
| Semi-automatic workspaces | [Semi-automatic workspaces](#semi-automatic-workspaces) |
| Role separation | [Role separation](#role-separation) |
| Author routing | [Author routing](#author-routing) |
| Unit of delivery | [Unit of delivery](#unit-of-delivery) |
| Definition of a complete feature | [Definition of a complete feature](#definition-of-a-complete-feature) |
| UI quality rule | [UI quality rule](#ui-quality-rule) |
| 9Router request policy | [9Router request policy](#9router-request-policy) |
| Foundation verification commands | [Foundation verification commands](#foundation-verification-commands) |
| Pull Request evidence | [Pull Request evidence](#pull-request-evidence) |
| Code review rules | [Code review rules](#code-review-rules) |
| Code review rules / Business completeness | [Business completeness](#business-completeness) |
| Code review rules / Carrier integrations | [Carrier integrations](#carrier-integrations) |
| Code review rules / Money and reconciliation | [Money and reconciliation](#money-and-reconciliation) |
| Code review rules / Security and tenancy | [Security and tenancy](#security-and-tenancy) |
| Code review rules / User experience | [User experience](#user-experience) |
| Code review rules / Verification | [Verification](#verification) |
| Required handoff documents | [Required handoff documents](#required-handoff-documents) |
| Closing hardcode line | [Closing hardcode line](#closing-hardcode-line) |

## Opening paragraph

This is the operating contract for every AI and human working in the Ship Dễ repository. Delivery is human-gated and semi-automatic: GitHub is the durable handoff channel, the versioned controller derives the next safe stage, implementation authors work in isolated worktrees, CI verifies every Pull Request, and a fresh Codex task independently reviews each Work Item before the human merges it.

## Source of truth

Read these sources before changing code, in this precedence order:

1. `docs/product-spec/docs/00-control/BASELINE-AND-DECISIONS.md`
2. `docs/product-spec/docs/01-product/PRODUCT-VISION-SCOPE.md`
3. `docs/product-spec/docs/01-product/MASTER-FEATURE-CATALOG.md`
4. Business rules, state machines, API/data contracts and screen specifications under `docs/product-spec/docs/`
5. The current Work Item and its acceptance matrix
6. Existing code

Existing code is implementation evidence, not business authority. If code and specification conflict, stop and record the conflict; do not silently choose one.

## Repository baseline

The current root application is a Next.js/React/Prisma prototype. A visible screen, mock array, hard-coded quote, simulated carrier action or in-memory mutation is not proof that a feature is complete. The target architecture is defined in `docs/product-spec/docs/07-ai-build/TECH-STACK-REPOSITORY.md` and must be reached through reviewed foundation Work Items without discarding useful UI behavior.

Before the foundation migration, validate with the commands present in the current root `package.json`. After migration, the root commands in the target stack document become authoritative. Any command change must update this file and CI in the same Pull Request.

## Semi-automatic workspaces

- `shipde-platform` / `main`: integration baseline; implementation agents must not edit it directly.
- `shipde-claude`: Claude analysis and host-authenticated Claude Code CLI author/repair workspace.
- `shipde-dsh`: low-risk author using DSH/OpenCode through 9Router.
- `shipde-gemini`: primary implementation author.
- `shipde-codex`: independent planning, documentation and review workspace.

Never assume chat history is shared. The Work Item, branch, commits, Pull Request, CI evidence and review comments are the complete handoff package. `scripts/ai/control.ps1` may route these artifacts, but it may not invent product meaning, bypass a dirty worktree, approve a failed gate or merge.

## Role separation

- **Claude — analyst, secondary author and reviewer fallback:** authenticated natively on the host machine via Claude Code CLI (`~/.claude/.credentials.json`, never third-party API quotas). Authorized to provide independent code review fallback when cloud reviewers hit rate limits, and authorized to act as code repair / assistant author for addressing review findings or authoring assigned Work Items.
- **Codex — planner/document owner:** selects the next dependency-ready item, prepares its complete Work Item from approved sources, chooses `GEMINI`, `CLAUDE`, or `9ROUTER` as author, and changes the register to `READY_FOR_AUTHOR`. It does not implement production code during planning.
- **9Router worker — constrained author:** handles only explicitly assigned, low-risk, deterministic work such as fixtures, mocks, types, small CRUD, focused tests, lint or mechanical changes. It must stop when scope reaches architecture, authentication, authorization, tenant isolation, money, carrier side effects, database ownership or product UX decisions.
- **Gemini — primary author:** plans and implements complete foundation or vertical product Work Items, adds evidence and opens/updates the Pull Request.
- **Codex — independent reviewer:** uses a fresh review-only task, checks the full Pull Request against the Work Item and source specifications, and returns `PASS`, `CHANGES_REQUIRED` or `BLOCKED`. It reviews without editing the author's branch.
- **Human — product owner:** resolves product decisions, accepts residual risk outside the standing authorization and owns production release.
- **Claude and Codex — delegated merge operators:** for L1–L4, require independent cross-family PASS on the exact head, green required CI and an exact-head merge condition. For L4 use the strongest cross-family author and reviewer pair. Vinh's standing sign-off covers the merge. Changes to protected gates, `.github/`, scan allowlists or baselines require separate approval.
- **Deterministic controller:** Under decision `HUMAN-DECISION-ORCHESTRATOR-CORE-PRIORITY-2026-09-08` and Work Item `TASK-AI-13`, the deterministic controller is authorized to execute an exact-HEAD auto-merge after `READY_FOR_HUMAN_MERGE` only when strict preflight passes (exact 40-character commit OID, required GitHub Actions `SUCCESS` checks, trusted `chatgpt-codex-connector[bot]` `PASS` verdict, zero unresolved review threads, and `expectedHeadOid` squash mutation). Human merge remains authoritative for the bootstrap of TASK-AI-13 itself and whenever any preflight signal fails.

The author never approves its own work. A feature is not complete because an author says it is complete.

## Author routing

Assign `9ROUTER` only when all of the following are true:

- behavior is already fully specified;
- allowed files and expected output are bounded;
- deterministic tests can prove completion;
- no high-risk domain listed above is touched;
- failure can be safely escalated to Gemini without partial external effects.

Assign `GEMINI` for all foundation migrations, complete product features, cross-layer work, UI composition and any task that does not satisfy every 9Router condition. Two failed 9Router attempts require escalation; do not keep retrying to save credits.

## Unit of delivery

- One branch and one Pull Request contain exactly one `FEAT-*`, `TASK-FOUND-*`, `TASK-AI-*` or Controller goal item `GOAL-<GOAL>-<n>` Work Item.
- Branch: `feat/<lowercase-work-item-id>-<short-slug>` or `fix/<lowercase-work-item-id>-<short-slug>`.
- Pull Request title: `[<WORK_ITEM_ID>] <business outcome>`.
- Do not combine unrelated cleanup, refactoring or another feature.
- Keep each PR under ~400 changed lines as an advisory target excluding lockfiles and generated files. Keep API-before-UI as implementation ordering inside one vertical Work Item; do not require separate API/UI Pull Requests.
- Keep one active implementation Work Item until the workflow is proven stable.

Required status flow:

`BACKLOG -> BLOCKED_BY_FOUNDATION/BLOCKED_DEPENDENCY -> READY_FOR_AUTHOR -> IN_PROGRESS -> READY_FOR_CODEX -> CHANGES_REQUIRED -> READY_FOR_CODEX -> CODEX_PASS -> MERGED`

`BLOCKED` may be entered from any active state with a written reason and evidence.

## Definition of a complete feature

A feature is vertical, not UI-only. Where applicable it includes:

- user-visible flow and loading, empty, validation, error, forbidden, partial, success and recovery states;
- API/application behavior and canonical errors;
- persistence, migrations and seed/test fixtures;
- tenant scope, authorization, audit and sensitive-data handling;
- external adapter behavior, timeout, idempotency, reconciliation and manual fallback;
- unit, integration and end-to-end acceptance evidence;
- OpenAPI/schema, traceability and operational documentation updates.

No fake primary action, production hardcode, hidden TODO or success toast without a real committed outcome is allowed.

## UI quality rule

Do not use Ponytail or another global minimalism/taste prompt as product or UX authority. Reuse existing components only when they satisfy the approved screen specification and full state coverage. User-facing work must follow `DESIGN.md` once approved and, until then, `docs/product-spec/docs/03-ux/DESIGN-SYSTEM-UX-RULES.md` plus the relevant screen specification. Generic AI dashboards, disconnected controls and missing recovery paths must be rejected.

## 9Router request policy

The 9Router endpoint used by DSH must keep Ponytail, Caveman, Headroom and request logging disabled. RTK may compress tool output only for assigned low-risk work and must be disabled while investigating failed tests, full logs or evidence-sensitive diffs. No router optimization may alter the Work Item, business rules, acceptance evidence or UI state coverage.

## Foundation verification commands

Following `TASK-FOUND-02` monorepo migration, use the authoritative workspace root commands:

- `pnpm install --prod --frozen-lockfile` (production-install regression gate; run from a clean checkout)
- `pnpm install --frozen-lockfile`
- `pnpm db:generate`
- `pnpm lint`
- `pnpm format:check`
- `pnpm typecheck`
- `pnpm test`
- `pnpm test:e2e`
- `pnpm test:baseline`
- `pnpm test:brain`
- `pnpm security:secrets`
- `pnpm build`

## Pull Request evidence

The contract gate (`docs/product-spec/scripts/validate_pr_contract.py`) takes the route from the Git diff and the policy at the protected base, never from the title or labels.

- A maintenance Pull Request has every changed path inside the base policy's maintenance scope. It needs a `chore:`, `docs:` or `refactor:` title, `## Goal`, `## Scope` and `## Verification` sections and `Review status: READY_FOR_CODEX`. It needs no Work Item file or register row. Deleting a Work Item is maintenance only when its base register row is `MERGED` or `SUPERSEDED` and the PR clears exactly that row's `work_item_path`, leaving every other field unchanged.
- Any other Pull Request follows the Work Item route below, including any PR with an unknown, protected or mixed path.

A Work Item Pull Request must contain:

- exactly one Work Item ID and Feature ID;
- assigned implementation author and reviewed commit;
- source document links and business outcome;
- acceptance matrix with pass/fail evidence;
- files, migrations, API routes, jobs and screens changed;
- commands run and exact results;
- screenshots for changed user-facing states;
- external API evidence level and fallback behavior;
- security, tenancy, idempotency and regression notes;
- known limitations; an empty section must explicitly say `None`.

## Code review rules

### Business completeness

- Reject an implementation that covers only the happy path or only the screen while the Work Item requires backend, persistence, permission, state or tests.
- Reject behavior that contradicts the feature's rule, state machine, actor or acceptance scenario even if the code is clean.
- Reject completion claims based on simulation, hard-coded production behavior or client-only state.
- Hardcoded model/score/provider data or attempt caps are rejected; data must come from live sources.

### Carrier integrations

- Never infer carrier capability. Unsupported, unavailable, unverified and timed-out are distinct outcomes.
- A timed-out create, cancel, redelivery or claim command must reconcile remote state before retry; blind retries that can duplicate an external effect are prohibited.
- Carrier quote, approved contract rate and final settlement deduction remain separate evidence layers.

### Money and reconciliation

- VND must not use floating-point arithmetic.
- Processing status and financial findings are separate dimensions.
- Suspected, verified, carrier-accepted and bank-received amounts must not be collapsed.
- Bank receipt is required before money is called received.

### Security and tenancy

- Every tenant-owned read and write is scoped server-side; never trust client-supplied ownership.
- Secrets and unnecessary PII must not appear in logs, snapshots, errors or fixtures.
- High-risk actions require the approval and audit behavior defined in the specifications.

### User experience

- Reject disconnected buttons, placeholder data presented as live, inaccessible controls or mobile layouts that block the primary task.
- When no carrier can serve an address, explain known reasons and offer edit, retry, draft or documented manual fallback; API failure must not be shown as route unsupported.

### Verification

- New behavior requires tests at the lowest useful level plus the Work Item acceptance path.
- A changed contract requires consumer, schema and compatibility checks.
- Formatting and lint belong to CI; review focuses on consequential correctness, security and specification gaps.

## Required handoff documents

- Workflow: `docs/product-spec/docs/10-ai-collaboration/SEMI-MANUAL-AI-WORKFLOW.md`
- Queue: `docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv`
- Work Item template: `docs/product-spec/docs/10-ai-collaboration/WORK-ITEM-TEMPLATE.md`
- Codex planning prompt: `docs/product-spec/docs/10-ai-collaboration/CODEX-PLANNING-PROMPT.md`
- Gemini prompt: `docs/product-spec/docs/10-ai-collaboration/GEMINI-START-PROMPT.md`
- 9Router prompt: `docs/product-spec/docs/10-ai-collaboration/NINEROUTER-START-PROMPT.md`
- Codex review prompt: `docs/product-spec/docs/10-ai-collaboration/CODEX-REVIEW-PROMPT.md`
- Toolchain decisions: `docs/product-spec/docs/10-ai-collaboration/AI-TOOLCHAIN-DECISIONS.md`
- Repository and CLI manifest: `docs/product-spec/docs/10-ai-collaboration/REPOSITORY-CLI-MANIFEST.md`
- Windows setup runbook: `docs/product-spec/docs/10-ai-collaboration/WINDOWS-SETUP-RUNBOOK.md`
- Safe control scripts: `scripts/ai/README.md`

## Closing hardcode line

No production hardcode: scripts/ai/check-no-hardcode.mjs must pass
