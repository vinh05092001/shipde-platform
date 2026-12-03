# FEAT-TRK-02 — Tracking history arrives even when a carrier webhook never does

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-TRK-02` |
| Feature ID | `FEAT-TRK-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 65, S05, Tracking, recipient and exceptions |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged connector isolation (`FEAT-CAR-08`), connector health recording (`FEAT-CAR-07`), the timeline read and its event order (`FEAT-TRK-04` A1) and the foundation `shipments` and `shipment_events` tables. Does not depend on the open FEAT-TRK-01 (webhooks) or FEAT-TRK-03 (status mapping) branches. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-03, under the Operator's standing authorization) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A runaway poller hammers carriers or blocks healthy ones; a duplicate or malformed scan corrupts the timeline staff act on. No HTTP route, no money, no recipient data stored. |
| Allowed paths | `apps/api/src/tracking-poll/**`, one import in `apps/api/src/app.module.ts`, the `FINAL` export in `apps/api/src/tracking/tracking-view.ts`, `prisma/schema.prisma` (`TrackingPollState` and the `Shipment.poll_state` back-relation), one migration `prisma/migrations/20261203120000_feat_trk_02_tracking_poll_states`, `apps/api/test-manifest/740-tracking-poll.txt`, this Work Item, its register row and one TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-trk-02-a1` |
| Implementation checkout | `.worktrees/trk02` from main `5ef8dff3`. |
| Pull Request | Pending. Proposed title `[FEAT-TRK-02] Slice A1: poll carriers for missed tracking scans and backfill history, one account never blocking another`. |

## Business outcome

Webhooks get lost, arrive late or are not offered for an account. Ship Dễ therefore polls the carrier for every shipment still moving, stores the full scan history the first time (backfill) and any missed scan later, without storing a scan twice and without letting one carrier's outage slow down the others. Staff then see a complete, fresh timeline on the merged FEAT-TRK-04 read. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · PR-03 step 1 ("Receive webhook and/or poll carrier") in [end-to-end processes](../docs/02-business/END-TO-END-PROCESSES.md)

## Source references

| Authority | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-TRK-02 Polling/backfill: for missing webhooks and initial history. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-TRK-01 raw event ledger is append-only (inserts only); BR-TRK-02 a duplicate provider event creates no second transition; BR-TRK-03 unknown carrier status stays raw (D4). |
| [State machines](../docs/02-business/STATE-MACHINES.md) | Carrier raw states never directly replace canonical history; this slice appends events and changes no shipment state. |
| [Carrier adapter contract](../docs/05-api-integrations/CARRIER-ADAPTER.md) | `trackShipment`; adapters own status mapping and unknown-status preservation; normalized outcomes. |
| [Error, idempotency and retry](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | CARRIER_RATE_LIMITED scheduled retry; CARRIER_TIMEOUT reads may retry; CARRIER_UNAVAILABLE deferred retry. |
| [Capability matrix](../docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md) | Tracking polling per carrier (GHN and GHTK official, others partner). |
| [Backend architecture](../docs/06-architecture/BACKEND-ARCHITECTURE.md) | Background job "Tracking polling/backfill". |
| [Operations runbook](../docs/09-delivery/OPERATIONS-RUNBOOK.md) | Carrier outage: do not disable healthy carriers; webhook backlog: run tracking polling reconciliation. |

## Preconditions and dependencies

`shipments` and `shipment_events` exist on main; `shipment_events` has the unique key (`shipment_id`, `raw_status`, `occurred_at`) that makes inserts idempotent across channels. `CarrierIsolationService` (FEAT-CAR-08) and `CarrierCallRecorder` (FEAT-CAR-07) are merged and exported. No carrier tracking adapter exists on main; A1 defines the port and ships with a source that polls no carrier (D3).

## Decisions and clarification markers

All decisions were taken by the author (Claude) on 2026-12-03 under the Operator's standing authorization; the reviewer may challenge any of them. No `[NEEDS CLARIFICATION]` remains.

1. **D1 — Backfill is the first poll.** A pollable shipment without a schedule row is seeded due at once; its first poll stores the whole history the carrier returns. Later polls reconcile missed scans the same way.
2. **D2 — Pollable shipments.** Stored status PICKING, IN_TRANSIT, OUT_FOR_DELIVERY or RETURNING (DRAFT has no carrier waybill; the final statuses need no poll), carrier listed by the tracking source.
3. **D3 — Port, no adapter yet.** `TRACKING_SOURCE` (`TrackingSource.track`) is the CARRIER-ADAPTER `trackShipment` seam. A1 binds `NoTrackingSource` (polls no carrier), so production behaviour is unchanged until Slice A2 wires the GHN adapter with vault credentials. Tests bind a deterministic source.
4. **D4 — Idempotent ingestion; unknown statuses not stored.** Scans are inserted as `source = POLLING` with `skipDuplicates` on the existing unique key, so a scan stored by a webhook or an earlier poll is never stored again. The adapter maps statuses; a scan it cannot map is counted in `last_unmapped` and not stored, because `normalized_status` is mandatory and guessing is forbidden. The carrier keeps the history, so a later poll stores it once mapping exists (FEAT-TRK-03, Slice A3); polling therefore never ends while an unmapped scan remains (D6). No shipment state is changed.
5. **D5 — Isolation and concurrency.** Each API instance starts a run every 2 minutes; runs may overlap, and each claims only accounts no other run in the process is polling, so a slow account never suppresses a later tick for the others. One READ COMMITTED statement claims at most 50 due rows with `FOR UPDATE SKIP LOCKED`, a 15-minute lease and the run's token; these bounds are fixed, not caller options. Saving first locks the schedule row by run token (`FOR UPDATE`); a run whose lease was taken over writes nothing, not even events. Every call goes through `CarrierIsolationService` with capability `TRACKING_POLL`; accounts are polled concurrently and sequentially within an account, so a slow or open-circuit account never delays another. Started calls are recorded for connector health.
6. **D6 — Schedule.** Success: next poll in 60 minutes. NOT_FOUND, RATE_LIMITED, UNAVAILABLE, INVALID_RESPONSE, TIMEOUT: 5 minutes doubled per consecutive failure, at most 6 hours. REJECTED (credentials): 6 hours. Circuit open or bulkhead full (no call made): the circuit's retry-after, at least 1 minute, failures unchanged. When the newest-occurring stored event is final (the FEAT-TRK-04 set), the row becomes FINAL and is never claimed again, unless the last answer held an unmapped scan: then it is re-checked every 6 hours instead. Only an answer replaces the unmapped count, and a shipment whose stored status became final is skipped only when no unmapped scan waits.
7. **D7 — Untrusted adapter answers.** The adapter gets frozen plain data. Its answer is type-checked field by field and copied: raw status 1–128 code points without control characters or lone surrogates, a real `Date` not before 2000 and at most 10 minutes ahead, a canonical status other than DRAFT or null, at most 500 events. One malformed event makes the whole answer INVALID_RESPONSE and nothing is stored. Logs carry the error class only.
8. **D8 — Account ownership.** The shipment's foreign key checks the account id only. Seeding and claiming require the carrier account to belong to the shipment's shop and carrier, and the claimed rows are re-checked before dispatch, so another shop's account id never reaches an adapter.

## Author boundary and scope

In scope: the scheduled poller, the adapter port, the `tracking_poll_states` table, unit and PostgreSQL tests.

Out of scope: the GHN/GHTK tracking adapters and credential decryption (A2), an operator endpoint to trigger reconciliation for a shop (A2; `run({ merchantId })` exists for it), mapping unknown statuses and the mapping work queue (FEAT-TRK-03), webhook ingestion (FEAT-TRK-01), updating `shipments.current_status`, outbox events to exception detection, any screen.

## Business rules and edge cases

- The same scan from webhook and poll is stored once, whichever arrives first (BR-TRK-02).
- An older scan arriving late is stored; the FEAT-TRK-04 read already orders by occurrence.
- An outage of one account opens only that account's circuit; its shipments back off, others continue.
- A crashed run leaves leased rows that become due again after 15 minutes.
- Deleting a shipment or merchant deletes its schedule row (cascade).

## Constitution check

- [x] **Tenant scope**: system job; every event and schedule write is keyed by the claimed shipment, and the final-status read is pinned to the shipment's own merchant. The optional shop scope is a validated UUID.
- [x] **RBAC & permissions**: no route in A1.
- [x] **Audit & sensitive data**: no payload, credential or recipient data stored; `raw_payload` stays null; logs hold class names only.
- [x] **VND integer arithmetic**: no money.
- [x] **Carrier reconciliation**: tracking is a read; timeouts retry with backoff, no command is sent.
- [x] **Tests**: unit and PostgreSQL rows below; RED observed.

## API, event and data impact

New table `tracking_poll_states` (one row per polled shipment: due time, lease token, last outcome, failure and unmapped counts) with CHECKs on the outcome list, counts and schedule, FK to `shipments` on delete cascade. `shipment_events` gains rows with `source = POLLING`. No OpenAPI change, no outbox event.

## UI states

No UI in A1. The FEAT-TRK-04 timeline shows polled events with source POLLING.

## WHERE (key files)

- `apps/api/src/tracking-poll/tracking-poller.ts:121` — run: seed, claim, per-account concurrency.
- `apps/api/src/tracking-poll/poll-store.ts:57` — SKIP LOCKED claim with lease and run token; `poll-store.ts:26` — ownership and busy-account filter (D5, D8).
- `apps/api/src/tracking-poll/tracking-poller.ts:192` — one isolated call and its health outcome.
- `apps/api/src/tracking-poll/tracking-poller.ts:245` — idempotent insert, FINAL detection and leased schedule write.
- `apps/api/src/tracking-poll/poll-policy.ts:91` — untrusted answer checks (D7) and schedule (D6).
- `apps/api/src/tracking-poll/tracking-source.ts:29` — adapter port (D3).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-TRK-02-01 | A1. A moving shipment has no schedule and no events. | The first run seeds it and stores its carrier history as POLLING events; next poll in 60 minutes. DRAFT and other shops' shipments untouched by a shop-scoped run. | unit + integration, PostgreSQL |
| AC-TRK-02-02 | A1. A scan already stored by webhook or an earlier poll is returned again. | Not stored twice; only new scans are added. | unit + integration |
| AC-TRK-02-03 | A1. One account is down, slow or has an open circuit. | Its shipments back off (5 min doubling, cap 6 h) or defer without a call; other accounts are polled in the same run; health records only started calls. | unit + integration |
| AC-TRK-02-04 | A1. The adapter returns an unmapped status or a malformed answer. | Unmapped scans counted, not stored; any malformed event makes the answer INVALID_RESPONSE with nothing stored. | unit + integration |
| AC-TRK-02-05 | A1. The newest scan is DELIVERED; no source carrier is configured. | The row is FINAL and never claimed again (re-checked every 6 hours while an unmapped scan remains); with no carrier the run makes no query and no call. | unit + integration |
| AC-TRK-02-06 | A1. Two runs start together; a run loses its lease; a caller passes wider limits. | A due shipment is polled once; the run that lost the lease writes no event or schedule; batch 50 and lease 15 minutes always apply. | unit + integration |
| AC-TRK-02-07 | A1. A shipment references another shop's carrier account. | It is never scheduled or dispatched. | unit + integration |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Poll engine (this branch) | Scheduler, claim/lease, isolation, idempotent ingestion, schedule table, AC-01…07. About 600 production lines including the migration. |
| A2 — GHN adapter and reconciliation trigger | GHN `trackShipment` with vault credentials and capability check; an audited operator endpoint to reconcile one shop. |
| A3 — Unknown statuses | After FEAT-TRK-03 merges: map through versioned mappings and queue unknown raw statuses. |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write unit and PostgreSQL tests; observe RED on unit rows.
- [x] T03 — Implement the poller, port, policy and migration; unit rows GREEN.
- [ ] T04 — Run the PostgreSQL suite in the isolated gate.

## Verify & RED

Unit rows, from `apps/api`: `pnpm exec tsx --tsconfig tsconfig.json --test src/tracking-poll/tracking-poll.unit.spec.ts src/tracking-poll/tracking-poll-guards.unit.spec.ts`.

| AC | Test location | Observed evidence |
|---|---|---|
| AC-TRK-02-03 | `apps/api/src/tracking-poll/tracking-poll.unit.spec.ts` | RED with accounts polled one after another: the slow account's call timed out (`{ TIMEOUT: 1, SUCCEEDED: 1 }`). GREEN: both SUCCEEDED. |
| AC-TRK-02-02 | `apps/api/src/tracking-poll/tracking-poll.unit.spec.ts` | RED with `skipDuplicates: false`: the insert was not idempotent. GREEN: pass. |
| AC-TRK-02-05 | `apps/api/src/tracking-poll/tracking-poll.unit.spec.ts` | RED with the unmapped condition removed: a delivered shipment with an unmapped scan became FINAL (`{ FINAL: 1 }`). GREEN: SUCCEEDED with a 6-hour re-check. |
| AC-TRK-02-06 | `apps/api/src/tracking-poll/tracking-poll-guards.unit.spec.ts` | Review round 1: RED with the lease check removed: the stale run inserted its scan. GREEN: nothing written, counted as lost. |
| AC-TRK-02-07 | `apps/api/src/tracking-poll/tracking-poll-guards.unit.spec.ts` | Review round 1: RED with the ownership re-check removed: the adapter was called. GREEN: no call. |
| AC-TRK-02-05 | `apps/api/src/tracking-poll/tracking-poll-guards.unit.spec.ts` | Review round 1: RED with the skip ignoring unmapped scans (the shipment was skipped) and with a failed poll overwriting the unmapped count. GREEN: polled, count kept. |
| AC-TRK-02-03 | `apps/api/src/tracking-poll/tracking-poll-guards.unit.spec.ts` | Review round 1: RED with busy accounts not excluded from the next claim. GREEN: a tick during a slow account's run polls the other account at once. |
| AC-TRK-02-01…07 | `tracking-poll.unit.spec.ts` (7) and `tracking-poll-guards.unit.spec.ts` (5), shared doubles in `tracking-poll.support.spec.ts` | GREEN: 12 of 12 pass. |
| AC-TRK-02-01…07 | `apps/api/src/tracking-poll/tracking-poll.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/740-tracking-poll.txt` for the isolated gate. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-TRK-02 --file docs/product-spec/work-items/FEAT-TRK-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/tracking-poll/tracking-poll.unit.spec.ts src/tracking-poll/tracking-poll-guards.unit.spec.ts src/tracking-poll/tracking-poll.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the PostgreSQL suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

No carrier is polled in production until Slice A2 binds an adapter (D3). Unknown raw statuses are counted, not stored, until FEAT-TRK-03 (D4). The circuit is per process, as in FEAT-CAR-08. The PostgreSQL suite was not executed locally.
