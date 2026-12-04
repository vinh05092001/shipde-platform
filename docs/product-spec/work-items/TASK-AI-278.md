# TASK-AI-278 — CI cancels superseded runs and keeps AI Brain off feature PRs

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-278` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 405 |
| Base | `69a06880` |
| Difficulty | L2 |
| Risk | Tier B gate change (`.github/workflows/`), approved by the operator on 2026-12-04. Job names and required checks (`application-gate`, `contract`) are unchanged; no product, contract or schema change. |
| Reuse Decision | IN_REPO: the GitHub Actions `concurrency` key and the existing `paths` filters and their coverage test (`tools/ai-brain/test/ai-brain-path-filter-coverage.test.js`, TASK-AI-270). |
| Assigned author | Claude |
| Reviewer | Codex or Claude, independent, exact head |
| Branch | `task/ci-concurrency-ai-brain-filter` |
| Allowed paths | `.github/workflows/*.yml`, `tools/ai-brain/test/ai-brain-path-filter-coverage.test.js`, this Work Item and its register row |

## Outcome

The GitHub Free plan runs at most 20 jobs at once. No workflow had a `concurrency` block, so every superseded PR head
and every push to main kept running (8 AI Brain runs of about 50 minutes on main at once, plus a 45-minute Windows job
each). The AI Brain `pull_request` filter also watched the delivery register, the OpenAPI contract, the Prisma schema
and app sources, so nearly every feature PR queued AI Brain ahead of the required checks.

Every workflow now has its own `concurrency` group per PR. On pull requests a newer head cancels the older run. In the
required and security workflows every push and merge-queue run gets its own group (`github.run_id`), so main runs are
never held behind or cancelled by another run. AI Brain keeps one run per PR or branch and always cancels the older one. Its `pull_request` filter watches only tooling and gate
paths; the feature files the suites read stay in the push-to-main filter, so a feature change that breaks a suite is
caught on main.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | `ai-brain-tests.yml` has `concurrency: { group: ai-brain-${{ github.event.pull_request.number \|\| github.ref }}, cancel-in-progress: true }`. | test: `tools/ai-brain/test/ai-brain-path-filter-coverage.test.js` "one AI Brain run per pull request or branch" |
| AC2 | The AI Brain `pull_request` filter is the push filter minus the `MAIN_ONLY` feature paths, and excludes the delivery register with a negated pattern; the push filter has no exclusions. | test: `ai-brain-path-filter-coverage.test.js` "pull_request watches the push filter minus MAIN_ONLY and the register" |
| AC3 | Every repository file the AI Brain suites read triggers the run on a push to main; on PRs only `MAIN_ONLY` files and the register may go unwatched. | test: `ai-brain-path-filter-coverage.test.js` "TASK-AI-270 mq2" |
| AC4 | `current-application`, `feature-contract-gate`, `hardcode-guard`, `product-spec-validation`, `security-baseline`, `pr-agent` and `factory-protected-paths` each have a distinct concurrency group, `<workflow>-${{ github.event.pull_request.number \|\| github.run_id }}`, that cancels only on PR events (`pull_request`, or `pull_request_target` for factory-protected-paths); push and merge-queue runs each get their own group. Job names are unchanged. | js-yaml parse of every workflow: `concurrency` and job keys listed in the PR body |
| AC5 | `application-gate` runs with `if: ${{ !cancelled() }}`, so a superseded PR run reports cancelled instead of a red gate, and still fails when scope detection or the application checks fail or are skipped. | Diff review: `.github/workflows/current-application.yml` `application-gate` step exits 1 unless detection succeeded and, when applicable, the application checks succeeded |

## Notes

- Decision: dependency changes still run AI Brain on PRs through `bun.lock`; script-only `package.json` changes in apps
  and packages run it on main only.
- Decision: AI Brain cancels in progress on main too (one run per branch is enough; the newest main head is the one that
  matters).
- Decision: the other workflows group push and `merge_group` runs by `github.run_id`, not `github.ref`. A shared
  `refs/heads/main` group would serialise main runs, and GitHub cancels a pending run in a group even with
  `cancel-in-progress: false` (review round 1, P1-1).
- Decision: `application-gate` uses `!cancelled()` instead of `always()` (review round 1, N1). `feature-contract-gate`'s
  `contract` job has no `needs` or `if`, so it is unchanged.

## WHERE (key files and lines)

- `.github/workflows/ai-brain-tests.yml:10` pull_request filter (tooling paths, register excluded).
- `.github/workflows/ai-brain-tests.yml:57` push filter (full list).
- `.github/workflows/ai-brain-tests.yml:111` concurrency block.
- `tools/ai-brain/test/ai-brain-path-filter-coverage.test.js:61` `MAIN_ONLY` and `PR_EXCLUDED`.

## Verification commands

```sh
bun test tools/ai-brain/test/ai-brain-path-filter-coverage.test.js
bun test tools/ai-brain/test/repo-integration-groups.test.js tools/ai-brain/test/manifest-audit.test.js
python docs/product-spec/scripts/validate_docs.py
bun tools/ai-brain/validate-work-item.js --wi TASK-AI-278 --file docs/product-spec/work-items/TASK-AI-278.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
bun test tools/ai-brain/test/ai-brain-path-filter-coverage.test.js
```

| Step | Evidence |
| --- | --- |
| RED | Removing `prisma/schema.prisma` from the push filter fails 2 of 3 tests; removing `infra/docker/wait.ts` from the PR filter fails the PR-coverage assertion. |
| GREEN | 3/3 pass; repo-integration-groups and manifest-audit 44/44 pass; tools/factory/protected-paths.test.mjs passes. |

## Review history

| Round | Head | Verdict | Findings and fixes |
| --- | --- | --- | --- |
| 1 | `89ad9e9d9` | FAIL | P1-1: push groups by ref serialised main runs; now `github.run_id`. N1: `application-gate` `always()` reported red on cancelled runs; now `!cancelled()`. |
| 2 | pending | pending | |
