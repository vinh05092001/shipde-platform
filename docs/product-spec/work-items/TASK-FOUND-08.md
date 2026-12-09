# TASK-FOUND-08 — Tracking poll throughput

## Control

| Field | Value |
|---|---|
| Work Item ID | `TASK-FOUND-08` |
| Feature ID | `N/A` |
| Status | `READY_FOR_CODEX` |
| Delivery order | `427` |
| Assigned author | Codex, operator-assigned local implementation |
| Difficulty | L3 |
| Reuse Decision | IN_REPO — existing schedule lease, account circuit, configuration validation and structured logs |
| Branch | `task/task-found-08-tracking-poll-throughput-0912` |
| Checkout | `.worktrees/1209-pool-found08` |
| Base | `4e464159e8dd2c403286187abd871d97f5f6b548` |
| Allowed paths | `apps/api/src/tracking-poll/`, `apps/api/src/carrier-isolation/carrier-isolation.service.ts`, `apps/api/test-manifest/740-tracking-poll.txt`, `packages/config/src/`, `prisma/schema.prisma`, `prisma/migrations/20261209120000_task_found_08_tracking_poll_permits/`, `.env.example`, `infra/prod/README.md`, this Work Item, the delivery register, feature catalog and traceability matrix |
| Reviewer | Independent cross-family review |

## Source requirements

The data storage scale review (§2 P0) identifies a ceiling of 1,500 shipments/hour. The operator's Foundation S00 assignment requires capacity for at least 10,000/hour at the two-minute interval. FEAT-TRK-02 D5, D6, D8–D10 and D15 govern claims, retries, ownership, carrier evidence and shop reconciliation.

## WHERE

At the base, `apps/api/src/tracking-poll/tracking-poller.ts:140` runs one claim per tick and `apps/api/src/tracking-poll/poll-policy.ts:23` caps it at 50.

## Decisions

- D1. Scheduled work uses bounded, independent carrier batch loops with one shared batch count and admission deadline. This supersedes the single scheduled batch in FEAT-TRK-02 D5. Shop reconciliation retains its documented single batch of 50.
- D2. Share carrier concurrency and call-start budgets across replicas through short PostgreSQL permit leases. Keep same-account calls sequential within a run, the account circuit, and the token-checked 15-minute shipment lease.
- D3. A 429 or explicit server-error response pauses new calls for its carrier in this run. Preserve the shipment's normal D6 schedule for attempted calls. Return unattempted work to the due queue without recording a poll or changing its failure history.
- D4. Emit claimed, actual call starts, deferrals and remaining due schedules in structured run logs. The reconciliation response retains its existing fields.

## Acceptance matrix

| ID | Scenario | Evidence |
|---|---|---|
| AC-FOUND-08-01 | A healthy backlog drains over several batches within time and batch limits | Fake clock and gateway unit spec, hourly sizing |
| AC-FOUND-08-02 | Concurrent calls and starts per second respect carrier limits across batches | Unit and PostgreSQL permit checks |
| AC-FOUND-08-03 | A slow carrier or a 429/5xx leaves other carriers able to advance | Independent-carrier unit scenarios |
| AC-FOUND-08-04 | Two poller instances see the same due shipment | PostgreSQL integration spec, one call |
| AC-FOUND-08-05 | Validated configuration and aggregate logs support operations | Configuration tests, run counters and production sizing instructions |

## Verify & RED

`bun test ./apps/api/src/tracking-poll/tracking-throughput.unit.spec.ts`

## Verification

| Check | Local evidence |
|---|---|
| Regression before implementation | The two-batch test claimed 50 of 51 due shipments at the base. |
| Tracking and isolation unit specs | `bun test` over all 10 unit spec files passed 43 tests, including 334 successful calls in one default run with 100 ms fake carrier latency. |
| PostgreSQL 16 | `bunx prisma generate` and `bunx prisma migrate deploy` succeeded on an isolated loopback database. The seven tracking integration tests cover the live shipment lease, permit contention and cooldown. |
| API static checks | Both `bunx tsgo --noEmit -p tsconfig.json` and `bunx tsgo --noEmit -p tsconfig.spec.json` passed in apps/api. `bunx oxlint` exited 0. |
| Documentation | Strict Work Item handoff validation passed. `python docs/product-spec/scripts/validate_docs.py` reports `foundation-register-mismatch` because its explicit expected set ends at TASK-FOUND-06. |
