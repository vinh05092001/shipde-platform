# FEAT-TRK-05 — Tracking poll throughput

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-TRK-05` |
| Feature ID | `FEAT-TRK-05` |
| Status | `READY_FOR_CODEX` |
| Delivery order | `427` |
| Assigned author | Codex, operator-assigned local implementation |
| Difficulty | L3 |
| Reuse Decision | IN_REPO — existing schedule lease, account circuit, configuration validation and structured logs |
| Branch | `feat/feat-trk-05-tracking-poll-throughput-0912` |
| Checkout | `.worktrees/1209-pool-found08` |
| Base | `4e464159e8dd2c403286187abd871d97f5f6b548` |
| Allowed paths | `apps/api/src/tracking-poll/`, `apps/api/src/carrier-isolation/carrier-isolation.service.ts`, `apps/api/test-manifest/740-tracking-poll.txt`, `packages/config/src/`, `prisma/schema.prisma`, `prisma/migrations/20261209120000_task_found_08_tracking_poll_permits/`, `.env.example`, `infra/prod/README.md`, this Work Item, the delivery register, feature catalog and traceability matrix |
| Reviewer | Independent cross-family review |

## Source requirements

The data storage scale review (§2 P0) identifies a ceiling of 1,500 shipments/hour. The operator's tracking throughput requirement is at least 10,000/hour at the two-minute interval. FEAT-TRK-02 D5, D6, D8–D10 and D15 govern claims, retries, ownership, carrier evidence and shop reconciliation.

## WHERE

At the base, `apps/api/src/tracking-poll/tracking-poller.ts:140` runs one claim per tick and `apps/api/src/tracking-poll/poll-policy.ts:23` caps it at 50.

## Decisions

- D1. Scheduled work uses bounded, independent carrier batch loops with one shared batch count and admission deadline. This supersedes the single scheduled batch in FEAT-TRK-02 D5. Shop reconciliation retains its documented single batch of 50.
- D2. Share carrier concurrency and call-start budgets across replicas through short PostgreSQL permit leases. Keep same-account calls sequential within a run, the account circuit, and the token-checked 15-minute shipment lease.
- D3. A 429 or explicit server-error response pauses new calls for its carrier in this run. Preserve the shipment's normal D6 schedule for attempted calls. Return unattempted work to the due queue without recording a poll or changing its failure history.
- D4. Emit claimed, actual call starts, deferrals and remaining due schedules in structured run logs. The reconciliation response retains its existing fields.

- D5. Admit a tracking call only while the remaining run budget covers the account isolation policy's full call timeout plus 1,000 ms for saving. An admitted call uses the full policy timeout. Yield a claim that misses this cutoff to the due queue with its poll history intact.

- D6. Recheck the carrier pause and admission cutoff after permit acquisition and at adapter dispatch. If either prevents the call, release the permit and yield the claim. Preserve the circuit's failure count and any half-open probe, and write no connector-health row.

## Acceptance matrix

| ID | Scenario | Evidence |
|---|---|---|
| AC-TRK-05-01 | A healthy backlog drains over several batches within time and batch limits | Fake clock and gateway unit spec, hourly sizing |
| AC-TRK-05-02 | Concurrent calls and starts per second respect carrier limits across batches | Unit and PostgreSQL permit checks |
| AC-TRK-05-03 | A slow carrier or a 429/5xx leaves other carriers able to advance | Independent-carrier unit scenarios |
| AC-TRK-05-04 | Two poller instances see the same due shipment | PostgreSQL integration spec, one call |
| AC-TRK-05-05 | Validated configuration and aggregate logs support operations | Configuration tests, run counters and production sizing instructions |
| AC-TRK-05-06 | A permit arrives with 1 ms left for a shipment with three prior failures | Zero calls, schedule writes and health rows. The claim returns to the due queue and the circuit stays closed. A call with exactly the timeout and save margin remaining can start. |
| AC-TRK-05-07 | A half-open account reaches the deadline during permit acquisition or before adapter dispatch | The claim returns to the queue, the half-open probe remains available with its prior failure count, and no health row is recorded. |

## Verify & RED

`bun test ./apps/api/src/tracking-poll/tracking-throughput.unit.spec.ts`

## Verification

| Check | Local evidence |
|---|---|
| Regression before implementation | The two-batch test claimed 50 of 51 due shipments at the base. |
| Tracking and isolation unit specs | `bun test` over all 10 unit spec files passed 46 tests, including 334 successful calls in one default run with 100 ms fake carrier latency. |
| AC-TRK-05-06 (D5) | RED on the review head: one `TIMEOUT` with 1 ms left. GREEN in `tracking-throughput.unit.spec.ts`: the late claim is yielded with zero schedule writes, health rows or circuit failures. The time-ceiling test admits the call exactly at the cutoff. |
| AC-TRK-05-07 (D6) | RED on the review head: a late permit closed the half-open circuit without a call. GREEN in `tracking-throughput.unit.spec.ts`: expiry during permit acquisition and expiry while the isolated callback is queued both preserve the half-open snapshot with one failure and zero calls in flight. |
| PostgreSQL 16 | `bunx prisma generate` and `bunx prisma migrate deploy` succeeded on an isolated loopback database. The seven tracking integration tests cover the live shipment lease, permit contention and cooldown. |
| API static checks | Both `bunx tsgo --noEmit -p tsconfig.json` and `bunx tsgo --noEmit -p tsconfig.spec.json` passed in apps/api. `bunx oxlint` exited 0 there. A separate run from the repository root exited 1 because Oxlint rejects `options.typeAware` in a nested API configuration. |
| Documentation | Strict Work Item handoff validation and `python docs/product-spec/scripts/validate_docs.py` passed for FEAT-TRK-05. |
