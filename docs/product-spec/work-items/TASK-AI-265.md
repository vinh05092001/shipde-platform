# TASK-AI-265 — Make the live OutboxDispatcher worker test deterministic

## Control

| Field | Value |
| --- | --- |
| Work Item ID | `TASK-AI-265` |
| Status | `READY_FOR_CODEX` |
| Delivery order | 384 |
| Base | `8ac82829` |
| Difficulty | L2 |
| Risk | Tier B test-only: changes section 6 of `apps/worker/src/worker.test.ts`. Production code, `.github/`, `turbo.json` and `scripts/ai/prepush-check.mjs` are unchanged; every existing assertion is kept. |
| Reuse Decision | IN_REPO: the existing `OutboxDispatcher` and its `dispatchPending` / `recoverStaleProcessing` calls in the test |
| Assigned author | Claude |
| Reviewer | Codex, independent, exact head |
| Branch | `fix/task-ai-265-worker-outbox-flake` |
| Allowed paths | `apps/worker/src/worker.test.ts`, this Work Item and its register row |

## Outcome

In the isolated native gate on Windows, `@shipde/worker` test failed at section 6.1 with "Expected outbox event to be
PROCESSING, got PENDING", twice in a row on the same commit. The gate log of the rerun shows that `dispatchPending(10)`
dispatched only a row left over from the first, failed run (correlation id about 11 s older) and skipped the row the
test had just created, although the batch had room. A row is skipped only when `scheduled_at <= now` is false, so the new
row's `scheduled_at` was later than the dispatcher's `now`:

- `scheduled_at` comes from the column default `@default(now())` (`prisma/schema.prisma`, `DEFAULT CURRENT_TIMESTAMP`
  in the init migration), not from Node's clock. `dispatchPending` compares it with `new Date()` taken a few
  milliseconds after the insert (`apps/worker/src/dispatcher/outbox.dispatcher.ts`, `dispatchPending`). On Windows the
  two clocks can disagree by more than that gap, so a row written just before the call is not yet due.
- 6.1 never deleted its row when it failed, so the next run's `dispatchPending` found it, which is the dispatch seen in
  the rerun log.
- `dispatcher.onModuleInit()` also starts the 1 s background poll, which runs `dispatchPending` and
  `recoverStaleProcessing` on the same rows while the test calls them directly and asserts on their counts.

The test now stops the background poll right after `onModuleInit` (the queues stay open), creates the 6.1 row with
`scheduled_at: new Date(0)` so it is due on any clock and first in the `scheduled_at` order, and deletes that row in the
section's `finally`. Production code is not wrong: a row written a moment early is dispatched on the next 1 s poll.

## Acceptance

| ID | Criterion | Evidence |
| --- | --- | --- |
| AC1 | 6.1 still asserts that `dispatchPending` dispatches at least one event, that this row is `PROCESSING`, and that its BullMQ job carries the correlation id; the row is due whatever the database clock says. | Diff review of `worker.test.ts` section 6.1 |
| AC2 | No background poll tick runs during section 6, so the direct `dispatchPending` and `recoverStaleProcessing` calls are the only ones touching its rows. | Diff review; the section never waits for the poll |
| AC3 | A failed run leaves no 6.1 row behind for the next run. | `finally` deletes it with `deleteMany` |
| AC4 | Type-check, lint and Prettier pass for the worker package. | Verification commands below; CI on the PR |

## Notes

- Decision: test-only fix. Comparing against database time in `dispatchPending` would move every claim to a database
  clock for a delay of at most one poll, which is not a defect.
- Decision: the poll is stopped by clearing the private interval from the test, as other sections already reach into
  instances with casts; `onModuleDestroy` accepts a cleared interval.
- The car04 branch (`feat/feat-car-04-*`, head `55cfccac`) changes only `apps/api` carrier-account files, contracts,
  OpenAPI, the Prisma schema (a carrier-account change) and docs; nothing in `apps/worker` or the outbox. Its 2/2 failures
  are this test race, not that branch.

## WHERE (key files and lines)

- `apps/worker/src/worker.test.ts:905-910` stops the background poll after `onModuleInit`.
- `apps/worker/src/worker.test.ts:923-926` sets `scheduled_at: new Date(0)` on the 6.1 row.
- `apps/worker/src/worker.test.ts:1645-1646` deletes the 6.1 row in the section's `finally`.

## Verification commands

```sh
pnpm --filter @shipde/worker exec tsc --noEmit
pnpm --filter @shipde/worker exec eslint src/worker.test.ts
pnpm exec prettier --check apps/worker/src/worker.test.ts
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi TASK-AI-265 --file docs/product-spec/work-items/TASK-AI-265.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
```

## Verify & RED

```sh
pnpm --filter @shipde/worker test
```

Run it only against an isolated PostgreSQL and Redis (the native gate), never the shared services.

RED (gate log, not re-run): at `55cfccac` the isolated gate failed `worker.test.ts:931` in both the first run and the
rerun of `pnpm test`, with the rerun dispatching only the previous run's leftover row. GREEN: on this branch the 6.1 row
is due at `new Date(0)`, no poll tick competes, and no row is left behind, so the same sequence dispatches it.
