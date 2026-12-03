# TASK-AI-275 — Branch list e2e asserts page requests before the last reload is sent

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-275` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 402 |
| Base | `bf429217` |
| Difficulty | L1 |
| Risk | Tier C test-only fix: one Playwright spec waits for the recorded request count before asserting the request list. No production, contract, schema or config change. |
| Reuse Decision | IN_REPO: `expect.poll(() => h.lists.length)`, the wait the same spec already uses in its retry test. |
| Assigned author | Claude |
| Reviewer | Codex or Claude, independent, exact head |
| Branch | `fix/web-branch-list-e2e-flake` |
| Allowed paths | `apps/web/e2e/branch-list.interactions.spec.ts`, this Work Item and its register row |

## Outcome

`apps/web/e2e/branch-list.interactions.spec.ts` (FEAT-COM-02 B3, #773) checked the recorded list of page requests
(`h.lists`) right after a UI signal that appears before the next list request is sent: the success banner after
activate, or a page status that reads the same before and after a reload. On CI the final request was sometimes not yet
recorded (expected 10 entries, got 9), failing `current-application` on unrelated PRs. Each such assertion now first
waits until the expected number of requests has been recorded; the asserted values are unchanged.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | "create, edit, default and status changes ..." waits for 10 recorded list requests before asserting their pages. | e2e: `apps/web/e2e/branch-list.interactions.spec.ts` |
| AC2 | "pages through server rows ..." waits for 5 requests (the refresh leaves the status text unchanged) and "status tabs, sort and page size ..." waits for 7 (the active and all tabs show the same status) before asserting. | e2e: `apps/web/e2e/branch-list.interactions.spec.ts` |
| AC3 | Every asserted request value and order is unchanged. | Diff review: only `expect.poll` lines and comments are added |

## Notes

- Decision: wait on the count instead of on a UI signal, because the screen shows no distinct signal once the reload
  request is sent. The poll fails with the same assertion if a request never arrives, so nothing is weakened.
- The other `h.lists` assertions already follow a signal that needs the last request answered (a new status, an error
  or forbidden state, or `held.count()`, which is recorded after `h.lists`), so they are unchanged.

## WHERE (key files and lines)

- `apps/web/e2e/branch-list.interactions.spec.ts:36` paging test waits for 5 requests.
- `apps/web/e2e/branch-list.interactions.spec.ts:61` status/sort/page-size test waits for 7 requests.
- `apps/web/e2e/branch-list.interactions.spec.ts:223` write-reload test waits for 10 requests.

## Verification commands

```sh
pnpm --filter @shipde/web exec playwright test -c playwright.interactions.config.ts e2e/branch-list.interactions.spec.ts --repeat-each=5
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi TASK-AI-275 --file docs/product-spec/work-items/TASK-AI-275.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
pnpm --filter @shipde/web exec playwright test -c playwright.interactions.config.ts e2e/branch-list.interactions.spec.ts --repeat-each=5
```

| Step | Evidence |
| --- | --- |
| RED (origin/main `bf429217`, CI) | `current-application` fails intermittently at the final `h.lists` assertion: 9 entries, missing the last `'1'`. |
| GREEN | Local `--repeat-each=5`: 40/40 pass (8 tests x 5), 20.2s. |

## Review history

| Round | Head | Verdict | Findings and fixes |
| --- | --- | --- | --- |
| 1 | pending | pending | |
