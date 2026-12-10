# FEAT-TRK-02 — Tracking history arrives even when a carrier webhook never does

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-TRK-02` |
| Feature ID | `FEAT-TRK-02` |
| Status | `IN_PROGRESS` |
| Delivery order | 65, S05, Tracking, recipient and exceptions |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Uses merged connector isolation (`FEAT-CAR-08`), connector health recording (`FEAT-CAR-07`), the timeline read and its event order (`FEAT-TRK-04` A1) and the foundation `shipments` and `shipment_events` tables. Slice A3 uses the merged FEAT-TRK-03 A1 (#759, versioned mapping store and pure mapper) and A2 (#897, golden GHN/GHTK crosswalk). Does not depend on the open FEAT-TRK-01 (webhooks) branch. |
| Assigned author | `MIMI` (Slice B UI, 2026-12-06; Slices A1, A2, A2b, A3 by `CLAUDE`) |
| Difficulty | `L2` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A runaway poller hammers carriers or blocks healthy ones; a duplicate or malformed scan corrupts the timeline staff act on. A2b adds one platform-operator route that polls one shop now. A3 changes which polled scans are stored: a wrong stored status misleads exceptions and late-delivery reads. No money, no recipient data stored. |
| Allowed paths | `apps/api/src/tracking-poll/**`, one import in `apps/api/src/app.module.ts`, the `FINAL` export in `apps/api/src/tracking/tracking-view.ts`, `prisma/schema.prisma` (`TrackingPollState` and the `Shipment.poll_state` back-relation), one migration `prisma/migrations/20261203120000_feat_trk_02_tracking_poll_states`, `apps/api/test-manifest/740-tracking-poll.txt`, this Work Item, its register row and one TRACEABILITY row. Slice A2 adds `apps/api/src/tracking-poll/ghn-tracking-*.ts` and `rfc3339*.ts`, the `prepare` step in `tracking-source.ts`, `tracking-poller.ts` and `tracking-poll.module.ts`, the vault readiness getter (`ready`, shared with FEAT-CAR-04 A2) in `apps/api/src/carrier-accounts/carrier-vault.ts` and `apps/api/test-manifest/1620-tracking-ghn-adapter.txt`. Slice A2b adds `apps/api/src/tracking-poll/reconcile*.ts`, the `expediteShop` step in `poll-store.ts`, the `polling` getter in `tracking-poller.ts`, the controller in `tracking-poll.module.ts`, one registration and one doc-comment sentence in `apps/api/src/body-parsers.ts`, the path and schemas in `docs/product-spec/contracts/openapi.yaml`, the regenerated `packages/contracts/src/openapi.ts`, two type exports in `packages/contracts/src/index.ts` and `apps/api/test-manifest/1645-tracking-reconcile.txt`. Slice A3 adds `apps/api/src/tracking-poll/version-mapping*.ts` and `unmapped-queue*.ts`, edits `tracking-source.ts` (port without `status`), `poll-policy.ts`, `tracking-poller.ts`, `ghn-tracking-answer.ts` (D11 table removed) and the existing tracking-poll specs, adds the `TrackingUnmappedStatus` model to `prisma/schema.prisma`, one migration `prisma/migrations/20261206140000_feat_trk_02_a3_unmapped_status_queue` and `apps/api/test-manifest/1648-tracking-version-mapping.txt`. Slice B adds `apps/web/src/features/tracking-reconciliation/**`, `apps/web/src/app/admin/tracking-reconciliation/page.tsx`, `apps/web/src/tests/tracking-reconciliation.test.ts`, and `apps/web/e2e/tracking-reconciliation.interactions.spec.ts`. Field-error slice (09/12): `apps/web/src/features/tracking-reconciliation/TrackingReconciliationPanel.tsx`, `apps/web/e2e/tracking-reconciliation.interactions.spec.ts`, this Work Item. |
| Reviewer | Codex, fresh cross-family review of the exact implementation head |
| Branch | `feat/feat-trk-02-b-tracking-reconciliation-ui` |
| Implementation checkout | `.worktrees/20261206-mimi-delivery` from origin/main. |
| Pull Request | A1 #778, A2 #835, A2b #896, A3 merged. Slice B pending (`[FEAT-TRK-02] Slice B: admin shop tracking-reconciliation runner UI (/admin/tracking-reconciliation)`). |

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
4. **D4 — Idempotent ingestion; unknown statuses not stored.** Scans are inserted as `source = POLLING` with `skipDuplicates` on the existing unique key, so a scan stored by a webhook or an earlier poll is never stored again. The adapter maps statuses; a scan it cannot map is counted in `last_unmapped` and not stored, because `normalized_status` is mandatory and guessing is forbidden. The carrier keeps the history, so a later poll stores it once mapping exists (FEAT-TRK-03, Slice A3); polling therefore never ends while an unmapped scan remains (D6). No shipment state is changed. Slice A3 D18-D22 supersede the mapping owner and the re-check: the FEAT-TRK-03 version maps, and an unmapped scan is queued (D20) and no longer keeps polling alive (D22).
5. **D5 — Isolation and concurrency.** Each API instance starts a run every 2 minutes; runs may overlap, and each claims only accounts no other run in the process is polling, so a slow account never suppresses a later tick for the others. One READ COMMITTED statement claims at most 50 due rows with `FOR UPDATE SKIP LOCKED`, a 15-minute lease and the run's token; these bounds are fixed, not caller options. Saving first locks the schedule row by run token (`FOR UPDATE`); a run whose lease was taken over writes nothing, not even events. Every call goes through `CarrierIsolationService` with capability `TRACKING_POLL`; accounts are polled concurrently and sequentially within an account, so a slow or open-circuit account never delays another. Started calls are recorded for connector health.
6. **D6 — Schedule.** Success: next poll in 60 minutes. NOT_FOUND, RATE_LIMITED, UNAVAILABLE, INVALID_RESPONSE, TIMEOUT: 5 minutes doubled per consecutive failure, at most 6 hours. REJECTED (credentials): 6 hours. Circuit open or bulkhead full (no call made): the circuit's retry-after, at least 1 minute, failures unchanged. When the newest-occurring stored event is final (the FEAT-TRK-04 set), the row becomes FINAL and is never claimed again, unless the last answer held an unmapped scan: then it is re-checked every 6 hours instead. Only an answer replaces the unmapped count, and a shipment whose stored status became final is skipped only when no unmapped scan waits. Slice A3 D22 supersedes the 6-hour re-check and the unmapped exception to the skip.
7. **D7 — Untrusted adapter answers.** The adapter gets frozen plain data. Its answer is type-checked field by field and copied: raw status 1–128 code points without control characters or lone surrogates, a real `Date` not before 2000 and at most 10 minutes ahead, a canonical status other than DRAFT or null, at most 500 events. One malformed event makes the whole answer INVALID_RESPONSE and nothing is stored. Logs carry the error class only.
8. **D8 — Account ownership.** The shipment's foreign key checks the account id only. Seeding and claiming require the carrier account to belong to the shipment's shop and carrier, and the claimed rows are re-checked before dispatch, so another shop's account id never reaches an adapter.

Slice A2 decisions (Claude, 2026-12-03):

9. **D9 — Checks before any call, outside the circuit.** The port gains an optional `prepare` step that runs before the isolated call and makes no network call. The GHN source reads, in one RepeatableRead transaction, the shipment's own account (same shop, carrier GHN, status ACTIVE, environment sandbox or production), the FEAT-CAR-06 `TRACKING_POLL` capability decision and the account's current credential version, then opens the token from the vault. A missing or foreign account, a refused capability, a missing credential (including an empty or non-UUID credential pointer, checked before any lookup so PostgreSQL never rejects it), a shop or account id that is not a UUID, a credential the vault cannot open or a tracking code that is not a 1-64 character GHN order code means no call: the shipment is DEFERRED for 6 hours, the circuit is untouched and no health row is written, because no call started. A database error is logged by class and the lease retries it (A1).
10. **D10 — GHN order detail.** `POST {base}/v2/shipping-order/detail` with the `Token` header and `{order_code}`; redirects are never followed (`redirect: 'manual'`) and any 3xx or opaque redirect is INVALID_RESPONSE, not an outage. 401/403 REJECTED, 400/404 NOT_FOUND (GHN answers an unknown order code with 400), 429 RATE_LIMITED, 5xx or a transport error UNAVAILABLE, any other status INVALID_RESPONSE. A 200 body is read up to 1 MiB as strict UTF-8 and must be `code: 200` for the requested order code; each `log` entry becomes one scan (raw status and an RFC 3339 §5.6 `date-time`, parsed by `rfc3339.ts` to the exact grammar: `full-date "T" full-time` with `T` and `Z` case-insensitive as the §5.6 NOTE allows (`t`/`z` accepted); `date-fullyear` exactly 4 ASCII digits 0000-9999, kept exactly (built with `setUTCFullYear`, so 0000-0099 never become 1900-1999 and the D7 year-2000 cutoff applies to the true instant); `date-month` 01-12; `date-mday` checked against the real month length and Gregorian leap year; `time-hour` 00-23, `time-minute` 00-59; `time-secfrac` `"." 1*DIGIT`, any length, truncated to milliseconds; `time-offset` `Z`/`z` or `time-numoffset` `("+"/"-") HH ":" MM` with HH 00-23 and MM 00-59 (`-00:00` read as UTC, §4.3). `time-second` 00-59: a `:60` leap second is refused everywhere, INVALID_RESPONSE (review round 4 decision). RFC 3339 §5.7 lets an application restrict leap seconds; validating one needs the IERS leap-second table, no UTC leap second has been inserted since 2016-12-31, and GHN scans are post-2000 operational events, so a `:60` scan time is treated as malformed. This also rejects the historical `2016-12-31T23:59:60Z` by design. The space separator the §5.6 NOTE permits applications to choose is not accepted (GHN sends `T`), nor ISO 8601 forms outside §5.6 (comma fractions, basic format, offsets without a colon, expanded years). One malformed entry makes the whole answer INVALID_RESPONSE. The current status without a log entry has no scan time and is not stored. The token, request and response body never leave the adapter or reach a log.
11. **D11 — GHN status mapping.** Only raw statuses with exactly one canonical status are mapped (`ready_to_pick`, `picking`, `money_collect_picking` PICKING; `storing`, `sorting`, `transporting` IN_TRANSIT; `delivering`, `money_collect_delivering` OUT_FOR_DELIVERY; `delivered`; `waiting_to_return`, `return` RETURNING; `returned`; `cancel`; `lost`; `damage`). Everything else, such as `picked` or `delivery_fail`, is reported unmapped and handled by D4 until Slice A3. Superseded by Slice A3 D18: the adapter maps nothing and this table is removed.
12. **D12 — Binding.** The GHN source is bound only when `CARRIER_VAULT_KEY` is valid and at least one of `GHN_SANDBOX_API_URL` / `GHN_PRODUCTION_API_URL` is an https URL without user info (the FEAT-CAR-04 probe variables); otherwise `NoTrackingSource` stays bound and nothing is polled. An account whose environment has no endpoint is deferred (D9).
13. **D13 — Size split.** The audited operator endpoint that reconciles one shop moves to Slice A2b, so A2 stays one cohesive adapter change.

Slice A2b decisions (Claude, 2026-12-04):

14. **D14 — Who and where.** `POST /api/v1/admin/shops/{merchant_id}/tracking-reconciliation`, the runbook step "run tracking polling reconciliation" for one affected shop. Only an active `PLATFORM_ADMIN` without a shop, checked with the FEAT-ADM-02 `authorizePlatformAdmin` (session re-read in the transaction, user row held `FOR SHARE` until commit). The route reads no body: a route-scoped guard drains any body before the global JSON parser and turns an undecodable shop id into a fixed unknown id, so every answer keeps the canonical envelope. The shop id is validated only after authorization; a non-UUID or unknown shop is 404 `SHOP_NOT_FOUND`.
15. **D15 — Expedite, then run.** A reconciliation makes the shop's waiting shipments due now and then runs the A1 engine with `run({ merchantId })`, so batch size (50), lease, ownership (D8), per-account isolation (D5) and the GHN pre-call checks (D9) all apply unchanged. Only rows whose last outcome was SUCCEEDED (or that were never polled), with no lease held and not polled in the last 5 minutes, are pulled forward. Rows backing off after a failure, deferred by the circuit or by D9, FINAL or SKIPPED keep their schedule, so a reconciliation never bypasses a carrier's backoff or hammers it; repeating the command within 5 minutes pulls nothing forward again. Rows beyond the first batch are due now and the scheduled runs take them within minutes.
16. **D16 — Audit.** One `audit_logs` row per accepted command, in the transaction that pulls rows forward, before any carrier call: shop-scoped (`merchant_id` = the shop), `action` `TRACKING_RECONCILIATION_REQUESTED`, `entity_type` `Merchant`, the operator as user and actor, `new_value` `{ expedited }`, `reason` the UUID correlation id only. No tracking code, scan or carrier answer is stored.
17. **D17 — Truthful answer.** The answer is the run's own outcome (`run_id`, `expedited`, `seeded`, `claimed`, `stored`, `unmapped`, `lost`, counts per outcome). With no tracking source bound (D12) the command is 409 `TRACKING_POLL_UNAVAILABLE` after authorization and the shop check, with no audit row and no write, instead of an empty success. A database failure is a retryable 503 with the error class logged only.

Out of scope for A2b: a shop-staff trigger, a per-shipment trigger, an asynchronous job record, any screen.

Slice A3 decisions (Claude, 2026-12-04, under the Operator's standing authorization):

18. **D18 — The version decides, at the scan's instant.** The poller maps each polled scan through the FEAT-TRK-03 version of the shipment's carrier in force at the scan's `occurred_at` (latest start at or before it, exact key, FEAT-TRK-03 `mapTrackingStatus` and `effectiveVersion`). This is the rule FEAT-EXC-02 D13 uses to count failed attempts from stored raw statuses. The adapter no longer maps: `PolledEvent.status` is removed from the port, the GHN D11 table is deleted and GHN reports raw status and time only; any extra field an adapter sends is ignored. The mapping is read inside the save transaction, after the lease row lock: one read of the carrier's versions starting at or before the newest scan instant, and one read of their entries restricted to the answer's distinct raw statuses (never the whole table). A raw status longer than 100 code points can never be a key (FEAT-TRK-03 column bound) and is unmapped without a lookup.
19. **D19 — Stored status.** `shipment_events.normalized_status` is the coarser `ShipmentStatusEnum`. A mapped canonical status is stored through one exhaustive, compile-time-complete table: READY_TO_PICK to PICKING; PICKED to IN_TRANSIT (the carrier holds the parcel; FEAT-CAR late-delivery reads the first IN_TRANSIT as the pickup time); DELIVERY_FAILED to IN_TRANSIT (the state machine returns a failed attempt to transit for redelivery or return; never OUT_FOR_DELIVERY, which late-delivery counts as attempts); every other canonical status is stored as itself. The raw status is stored byte-for-byte, so the precise canonical status stays derivable from (raw status, version in force), as FEAT-EXC-02 reads it.
20. **D20 — Unknown raw statuses are queued, not stored.** A scan the version in force does not map (`NO_EFFECTIVE_VERSION` or `RAW_STATUS_NOT_MAPPED`) is still not stored in `shipment_events` (`normalized_status` is mandatory; D4 stays). It is counted in `last_unmapped` and recorded in the new platform table `tracking_unmapped_statuses`: one row per (`carrier_code`, `raw_status`) with `first_seen_at`, `last_seen_at`, `seen_count` (+1 per successful poll answer that held it unmapped, whatever the number of its scans in that answer) and `last_reason` (the reason of its newest-occurring scan in the answer). Carrier vocabulary only: no `merchant_id`, shipment id, tracking code, scan time or payload, so the row is the same for every shop (like FEAT-TRK-03 D1).
21. **D21 — Queue write safety.** The queue upsert runs in the transaction that stores the events and the schedule, after the lease check, only for a SUCCEEDED answer: a run that lost its lease or got a malformed answer queues nothing. One `INSERT ... ON CONFLICT (carrier_code, raw_status) DO UPDATE` statement per answer, rows in raw-status order (stable lock order between concurrent accounts), `seen_count` held at 2147483647 instead of overflowing, `last_seen_at` the later of the stored value and the transaction's `now()` (an older transaction committing later never moves it back before `first_seen_at`).
22. **D22 — Polling ends at a final status even with unmapped scans.** Versions are forward-only (FEAT-TRK-03 D11): a version published later never starts before a scan already received, so re-polling can never map an old unmapped scan (re-deriving history is FEAT-TRK-03 A4). The D6 re-check every 6 hours is therefore superseded: when the newest stored event is final the row becomes FINAL and `last_unmapped` keeps the count for the record. The A1 skip rule loses its unmapped exception for the same reason: a shipment whose stored status is final is SKIPPED whatever its unmapped count (rows left on the re-check by A1/A2 stop at their next claim), and the count is kept.
23. **D23 — Size.** One migration (new table only), no API, no OpenAPI change, no screen. The queue's read and screen are FEAT-TRK-03 A3/B; webhook ingestion feeding the same queue is FEAT-TRK-01. FEAT-TRK-03.md is not edited.

## Author boundary and scope

In scope: the scheduled poller, the adapter port, the `tracking_poll_states` table, unit and PostgreSQL tests.

Slice A2 scope: the GHN tracking adapter, its pre-call checks (D9-D12) and its unit tests.

Slice A2b scope: the audited platform-operator reconciliation command for one shop (D14-D17) and its unit tests.

Slice A3 scope: polled scans mapped through the FEAT-TRK-03 versions (D18, D19), the unmapped raw-status queue table and its write (D20, D21), the FINAL rule (D22), unit tests and one PostgreSQL case.

Out of scope: the GHTK tracking adapter, the read and screen of the unmapped work queue and re-deriving history under a new version (FEAT-TRK-03 A3, A4, B), webhook ingestion (FEAT-TRK-01), updating `shipments.current_status`, outbox events to exception detection, any screen.

## Business rules and edge cases

- The same scan from webhook and poll is stored once, whichever arrives first (BR-TRK-02).
- An older scan arriving late is stored; the FEAT-TRK-04 read already orders by occurrence.
- An outage of one account opens only that account's circuit; its shipments back off, others continue.
- A crashed run leaves leased rows that become due again after 15 minutes.
- Deleting a shipment or merchant deletes its schedule row (cascade).

## Constitution check

- [x] **Tenant scope**: system job; every event and schedule write is keyed by the claimed shipment, and the final-status read is pinned to the shipment's own merchant. The optional shop scope is a validated UUID.
- [x] **RBAC & permissions**: no route in A1. A2b: platform operators only (D14), shop id validated after authorization.
- [x] **Audit & sensitive data**: no payload, credential or recipient data stored; `raw_payload` stays null; logs hold class names only.
- [x] **VND integer arithmetic**: no money.
- [x] **Carrier reconciliation**: tracking is a read; timeouts retry with backoff, no command is sent.
- [x] **Tests**: unit and PostgreSQL rows below; RED observed.

## API, event and data impact

A2b adds one OpenAPI operation, `reconcileShopTracking`, with `TrackingReconciliationResponse`, and one audit action. New table `tracking_poll_states` (one row per polled shipment: due time, lease token, last outcome, failure and unmapped counts) with CHECKs on the outcome list, counts and schedule, FK to `shipments` on delete cascade. `shipment_events` gains rows with `source = POLLING`. No outbox event. A3 adds the platform table `tracking_unmapped_statuses` (`carrier_code`, `raw_status` unique together, `first_seen_at`, `last_seen_at`, `seen_count`, `last_reason`) with CHECKs on length, order of times, count and reason; no API change.

## UI states

No UI in A1. The FEAT-TRK-04 timeline shows polled events with source POLLING.

## WHERE (key files)

- `apps/api/src/tracking-poll/tracking-poller.ts:121` — run: seed, claim, per-account concurrency.
- `apps/api/src/tracking-poll/poll-store.ts:57` — SKIP LOCKED claim with lease and run token; `poll-store.ts:26` — ownership and busy-account filter (D5, D8).
- `apps/api/src/tracking-poll/tracking-poller.ts:192` — one isolated call and its health outcome.
- `apps/api/src/tracking-poll/tracking-poller.ts:245` — idempotent insert, FINAL detection and leased schedule write.
- `apps/api/src/tracking-poll/poll-policy.ts:91` — untrusted answer checks (D7) and schedule (D6).
- `apps/api/src/tracking-poll/tracking-source.ts:29` — adapter port (D3).
- `apps/api/src/tracking-poll/reconcile.service.ts` — A2b: authorize, shop check, pull-forward and audit in one transaction, then `run({ merchantId })` (D14-D17).
- `apps/api/src/tracking-poll/poll-store.ts` `expediteShop` — which waiting rows a reconciliation makes due (D15).
- `apps/api/src/tracking-poll/reconcile-http.ts` — body-free route guard and undecodable shop id rewrite (D14).
- `apps/api/src/tracking-poll/version-mapping.ts` — A3: version and entry reads, mapping at each scan's instant, D19 stored-status table (D18, D19).
- `apps/api/src/tracking-poll/unmapped-queue.ts` — A3: one ordered upsert per answer into `tracking_unmapped_statuses` (D20, D21).

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-TRK-02-01 | A1. A moving shipment has no schedule and no events. | The first run seeds it and stores its carrier history as POLLING events; next poll in 60 minutes. DRAFT and other shops' shipments untouched by a shop-scoped run. | unit + integration, PostgreSQL |
| AC-TRK-02-02 | A1. A scan already stored by webhook or an earlier poll is returned again. | Not stored twice; only new scans are added. | unit + integration |
| AC-TRK-02-03 | A1. One account is down, slow or has an open circuit. | Its shipments back off (5 min doubling, cap 6 h) or defer without a call; other accounts are polled in the same run; health records only started calls. | unit + integration |
| AC-TRK-02-04 | A1. The adapter returns an unmapped status or a malformed answer. | Unmapped scans counted, not stored; any malformed event makes the answer INVALID_RESPONSE with nothing stored. | unit + integration |
| AC-TRK-02-05 | A1. The newest scan is DELIVERED; no source carrier is configured. | The row is FINAL and never claimed again (re-checked every 6 hours while an unmapped scan remains; re-check superseded by A3 D22); with no carrier the run makes no query and no call. | unit + integration |
| AC-TRK-02-06 | A1. Two runs start together; a run loses its lease; a caller passes wider limits. | A due shipment is polled once; the run that lost the lease writes no event or schedule; batch 50 and lease 15 minutes always apply. | unit + integration |
| AC-TRK-02-07 | A1. A shipment references another shop's carrier account. | It is never scheduled or dispatched. | unit + integration |
| AC-TRK-02-08 | A2. A GHN shipment is polled. | The order detail log becomes scans with strict times; mapped statuses are canonical, other raw statuses unmapped; the request carries the vault token and the order code and refuses redirects. | unit |
| AC-TRK-02-09 | A2. The account is foreign, inactive or not allowed TRACKING_POLL, or its credential cannot be opened. | No carrier call; the shipment is deferred 6 hours with no circuit failure and no health record. | unit |
| AC-TRK-02-10 | A2. GHN refuses, fails, or answers malformed or for another order. | REJECTED, NOT_FOUND, RATE_LIMITED, UNAVAILABLE or INVALID_RESPONSE as in D10; nothing stored from a malformed answer. | unit |
| AC-TRK-02-11 | A2b. A platform operator reconciles a shop. | The shop's waiting SUCCEEDED rows become due, one audit row is written before the run, `run({ merchantId })` polls only that shop and the answer is its outcome. | unit |
| AC-TRK-02-12 | A2b. A shop user, an inactive operator or an expired session calls it; the shop id is malformed or unknown. | 403 / 401 with no write and no poll; 404 `SHOP_NOT_FOUND` only after authorization. | unit |
| AC-TRK-02-13 | A2b. A shipment is backing off, leased, FINAL or polled less than 5 minutes ago; no tracking source is bound. | Its schedule is unchanged; with no source the answer is 409 `TRACKING_POLL_UNAVAILABLE`, no audit row, no run. | unit |
| AC-TRK-02-14 | A3. GHN returns `picked`, `delivery_fail`, `delivered` scans; a carrier has two versions and scans on both sides of the later start. | Each scan is stored as POLLING with the D19 stored status and the raw status kept; each scan uses the version in force at its own `occurred_at`; the adapter's own opinion is not read. | unit |
| AC-TRK-02-15 | A3. An answer holds a raw status no version maps, and a carrier with no version at all, seen in two polls of two shipments. | Not stored; one queue row per carrier and raw status with first and last seen, `seen_count` 2 and the reason; no shop, shipment or tracking data in the row. | unit + integration, PostgreSQL |
| AC-TRK-02-16 | A3. The run lost its lease, or the answer is malformed. | No queue row, no event, no schedule write. | unit |
| AC-TRK-02-17 | A3. The newest stored scan is DELIVERED and the answer also held an unmapped scan. | The row is FINAL (D22), `last_unmapped` holds the count; never claimed again. | unit |
| AC-TRK-02-18 | B. A platform operator triggers body-free tracking reconciliation for a shop on `/admin/tracking-reconciliation`; non-admin 403, 404, 409 unavailable and 401 are handled safely. | Body-free POST (`Content-Type` and `body` omitted) renders run counts and per-outcome breakdown, passes AxeBuilder; 403/401 never echo raw server text. | unit + Chromium interaction + AxeBuilder |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Poll engine (merged) | Scheduler, claim/lease, isolation, idempotent ingestion, schedule table, AC-01…07. About 600 production lines including the migration. |
| A2 — GHN adapter (merged) | GHN `trackShipment` with vault credentials and capability check, AC-08…10 (D9-D12). About 300 production lines. |
| A2b — Reconciliation trigger (merged) | An audited platform-operator command that reconciles one shop through `run({ merchantId })`, AC-11…13 (D14-D17). About 250 production lines. |
| A3 — Versioned mapping and unmapped queue (merged) | Polled scans mapped through the FEAT-TRK-03 version in force at each scan, unknown raw statuses queued per carrier, FINAL at a final status (D18-D23), AC-14…17. Measured: 226 production lines added and 89 removed (`version-mapping.ts` 118, `unmapped-queue.ts` 30, a 25-line migration, 15 schema lines; the GHN D11 table and the adapter-status checks removed); `tracking-poller.ts` 302 lines. |
| B — Admin reconciliation runner UI (this branch) | `/admin/tracking-reconciliation` body-free POST runner, strict closed-schema decoder, unit + Chromium/AxeBuilder specs (AC-TRK-02-18). |

- [x] T01 — Record D1–D8 and the A1 matrix.
- [x] T02 — Write unit and PostgreSQL tests; observe RED on unit rows.
- [x] T03 — Implement the poller, port, policy and migration; unit rows GREEN.
- [ ] T04 — Run the PostgreSQL suite in the isolated gate.
- [x] T05 — A2: record D9-D13 and AC-08…10; write the GHN adapter unit spec, implement the adapter, observe RED by mutation.
- [x] T06 — A2b: record D14-D17 and AC-11…13; write the reconcile unit spec, implement the command, observe RED by mutation.
- [x] T07 — A3: record D18-D23 and AC-14…17; write the version-mapping and queue unit specs, implement, observe RED by mutation.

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
| AC-TRK-02-09 | `apps/api/src/tracking-poll/ghn-tracking-source.unit.spec.ts` | RED with the capability refusal ignored: the adapter called GHN. RED with `prepare` ignored by the poller: the refused shipment was tracked. GREEN: no call, DEFERRED, no health record. |
| AC-TRK-02-10 | `apps/api/src/tracking-poll/ghn-tracking-source.unit.spec.ts` | RED with the order-code check removed: another order's answer was accepted. GREEN: INVALID_RESPONSE. |
| AC-TRK-02-10 | `apps/api/src/tracking-poll/ghn-tracking-source.unit.spec.ts` | Review round 1: RED with `redirect: 'error'`: a real `fetch` against a local 127.0.0.1 server answering 302 gave UNAVAILABLE (a circuit failure). GREEN: `redirect: 'manual'`, INVALID_RESPONSE, the redirect target never requested. |
| AC-TRK-02-09 | `apps/api/src/tracking-poll/ghn-tracking-source.unit.spec.ts` | Review round 1: RED with `encrypted_credentials = ''`: the UUID lookup threw (the double rejects non-UUID text as PostgreSQL does) and the run logged a save failure (lease retry, no outcome). GREEN: DEFERRED for 6 hours, no call, no health record; empty, null, non-UUID or padded pointers and non-UUID shop/account ids never reach a query. |
| AC-TRK-02-10 | `apps/api/src/tracking-poll/ghn-tracking-answer.unit.spec.ts` | Review round 1: RED with `2026-12-01T01:02:03.1234567890Z` (10 fractional digits): null, so the answer was INVALID_RESPONSE. GREEN: `2026-12-01T01:02:03.123Z`; 22 digits truncate to 999 ms; `.Z` still refused. |
| AC-TRK-02-10 | `apps/api/src/tracking-poll/ghn-tracking-answer.unit.spec.ts` | Review round 2: RED with `Date.UTC`: `0099-12-31T23:30:00.1234567890-01:00` became `2000-01-01T00:30:00.123Z` and the poller stored it (`{ SUCCEEDED: 1 }`); `0000-02-29` was refused as if 1900. GREEN: `0100-01-01T00:30:00.123Z`, INVALID_RESPONSE and no insert; `1999-12-31T23:59:59Z` and `2000-01-01T00:00:00+01:00` refused, `2000-01-01T00:00:00Z` stored. |
| AC-TRK-02-10 | `apps/api/src/tracking-poll/ghn-tracking-answer.unit.spec.ts`, `rfc3339.unit.spec.ts` | Review round 3: RED with the uppercase-only pattern: the repro `2026-12-01t01:02:03z` on a `delivered` scan made `ghnAnswer` INVALID_RESPONSE and the poller stored nothing; `2026-12-01t01:02:03Z` parsed to null. GREEN: the §5.6 parser in `rfc3339.ts`; the repro is one DELIVERED scan at `2026-12-01T01:02:03.000Z`, the poller reports `{ SUCCEEDED: 1 }` with one insert. The table covers every §5.6 branch: 32 valid forms (case of T/Z, each offset form incl. ±23:59 and -00:00, 1-22 fraction digits, hour/minute/second bounds, leap second at 23:59:60 UTC directly and via -08:00, month lengths, leap days incl. 0000-02-29, years 0000-9999) and 55 invalid ones (separators, offset forms, empty or comma fractions, out-of-range or short fields, `:60` not at 23:59 UTC, impossible dates, 5-digit or signed years, non-ASCII digits, surrounding whitespace). RED by mutation: the leap-second 23:59 UTC check removed accepted `2026-12-01T00:00:60Z`. |
| AC-TRK-02-10 | `apps/api/src/tracking-poll/rfc3339.unit.spec.ts` | Review round 4: RED with the 23:59:60 UTC clamp: the repro `2026-12-01T23:59:60Z` (no leap second that day) parsed to `2026-12-01T23:59:59.999Z` instead of null, so the scan could be stored. GREEN: `time-second` capped at 59, the clamp removed; every `:60` form is null (12 rows: 23:59:60 UTC directly, via -08:00 and with a fraction on 2026-12-01, 1990-12-31 and 2016-12-31 incl. the real 2016 leap second, plus `:60` at other times); the table is now 28 valid and 64 invalid forms. |
| AC-TRK-02-08…10 | `ghn-tracking-source.unit.spec.ts` (6), `ghn-tracking-answer.unit.spec.ts` (3) and `rfc3339.unit.spec.ts` (2) | GREEN: 11 of 11 pass; all three listed in `apps/api/test-manifest/1620-tracking-ghn-adapter.txt`. The A1 unit specs still pass (12 of 12). |
| AC-TRK-02-13 | `apps/api/src/tracking-poll/reconcile.unit.spec.ts` | A2b: RED with the `last_outcome` condition removed from `expediteShop` (a backing-off row would be pulled forward) and with the `polling` check removed (no 409, a write with no source). GREEN: pass. |
| AC-TRK-02-12 | `apps/api/src/tracking-poll/reconcile.unit.spec.ts`, `reconcile-http.unit.spec.ts` | A2b: RED with the shop id checked before `authorizePlatformAdmin` (a shop user learned 404 instead of 403) and with the path rewrite removed (`%FF` reached Express). GREEN: pass. |
| AC-TRK-02-11…13 | `reconcile.unit.spec.ts` (3) and `reconcile-http.unit.spec.ts` (2) | GREEN: 5 of 5 pass with `bun test`; listed in `apps/api/test-manifest/1645-tracking-reconcile.txt`. The A1 and A2 unit specs still pass (23 of 23). |
| AC-TRK-02-01…07 | `apps/api/src/tracking-poll/tracking-poll.supertest.spec.ts` | Written and type-checked, not run locally (no database by rule). Listed in `apps/api/test-manifest/740-tracking-poll.txt` for the isolated gate. |
| AC-TRK-02-14 | `apps/api/src/tracking-poll/version-mapping.unit.spec.ts` | A3 (2026-12-04, Claude): RED with the mapping instant mutated to the poll time (`at: new Date()`): the `picked` scan before the later version's start was stored as PICKING instead of IN_TRANSIT. GREEN: pass. |
| AC-TRK-02-16 | `apps/api/src/tracking-poll/version-mapping.unit.spec.ts` | A3: RED with the mapping and queue upsert moved before the lease check: the lost-lease run read the mapping and queued its raw status (all four A3 tests failed). GREEN: pass. |
| AC-TRK-02-17 | `apps/api/src/tracking-poll/version-mapping.unit.spec.ts` | A3: RED with the A1 condition restored (FINAL only when no scan is unmapped): the delivered shipment stayed SUCCEEDED. GREEN: FINAL, `last_unmapped` 1. |
| AC-TRK-02-14…17 | `version-mapping.unit.spec.ts` (4); converted A1/A2 rows in `tracking-poll.unit.spec.ts`, `tracking-poll-guards.unit.spec.ts`, `ghn-tracking-answer.unit.spec.ts`, `ghn-tracking-source.unit.spec.ts` | GREEN with `bun test`: 39 of 39 tracking-poll and FEAT-TRK-03 mapper unit tests pass; listed in `apps/api/test-manifest/1648-tracking-version-mapping.txt`. |
| AC-TRK-02-15 | `apps/api/src/tracking-poll/tracking-poll.supertest.spec.ts` | A3: one PostgreSQL case (queue row, `seen_count` 2 after two answers, no tenant column, never an event). Written and type-checked, not run locally. |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-TRK-02 --file docs/product-spec/work-items/FEAT-TRK-02.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/tracking-poll/tracking-poll.unit.spec.ts src/tracking-poll/tracking-poll-guards.unit.spec.ts src/tracking-poll/tracking-poll.supertest.spec.ts
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/tracking-poll/ghn-tracking-source.unit.spec.ts
(cd apps/api && bun test ./src/tracking-poll/reconcile.unit.spec.ts ./src/tracking-poll/reconcile-http.unit.spec.ts)
(cd apps/api && bun test ./src/tracking-poll/version-mapping.unit.spec.ts ./src/tracking-poll/tracking-poll.unit.spec.ts ./src/tracking-poll/tracking-poll-guards.unit.spec.ts)
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated gate result for the PostgreSQL suite and the `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.
- A2 review round 1 (Codex, `e3c6cb9a`): CHANGES_REQUIRED, three P1 findings, all fixed: a GHN 302 rejected by `redirect: 'error'` became UNAVAILABLE (now `manual`, INVALID_RESPONSE); an empty credential pointer reached a UUID lookup and retried on the lease (now validated first, 6-hour DEFERRED; shop and account ids too); RFC 3339 fractions capped at 9 digits (now any length, truncated).
- A2 review round 2 (Codex, `045dfd24`): CHANGES_REQUIRED, one P1 finding, fixed: `Date.UTC` mapped years 0-99 to 1900-1999, so a `0099-12-31T23:30:00…-01:00` scan became 2000-01-01T00:30Z and passed the D7 cutoff (now built with `setUTCFullYear`, exact for every year, also for the days-in-month check).
- A2 review round 3 (Codex, `27506425`): CHANGES_REQUIRED, one P1 finding, fixed: the scan-time pattern required uppercase `T` and `Z`, so a valid `2026-12-01t01:02:03z` scan made the whole GHN answer INVALID_RESPONSE. The hand-rolled pattern is replaced by `rfc3339.ts`, which implements the full RFC 3339 §5.6 `date-time` grammar (case-insensitive T/Z, leap-second rule per §5.7, D10) with a table-driven spec over every branch.
- A2 review round 4 (Codex, `b00b4bac`): CHANGES_REQUIRED, one P1 finding, fixed: `rfc3339.ts` accepted `23:59:60` UTC on dates without a real leap second (`2026-12-01T23:59:60Z` was clamped and could be stored). Decision recorded in D10: every `:60` is refused (INVALID_RESPONSE); the clamp is removed.
- A2 review round 5: PASS; merged as #835.
- A2b review round 1: PASS; merged as #896.
- A3 review round 1: pending (independent Claude subagent review).

## Residual limitations

GHN is polled only where the GHN endpoint and vault key are configured (D12) and the account may track (D9); GHTK has no adapter yet. The A2 adapter is verified against GHN answer shapes in unit tests, not a live GHN account. The A2b reconcile command runs synchronously; a shop with many accounts or slow carriers holds the request up to the isolation timeouts of its calls (accounts run in parallel). Unknown raw statuses are counted and queued, not stored (D4, D20); a scan received unmapped stays out of the timeline until FEAT-TRK-03 A4 re-derives history, and the queue has no read or screen yet (FEAT-TRK-03 A3/B). The circuit is per process, as in FEAT-CAR-08. The PostgreSQL suite was not executed locally.

## Field error verification

On `/admin/tracking-reconciliation`, a missing or invalid shop id now marks the "Mã cửa hàng (merchant_id UUID)" field `aria-invalid`, ties it to the `role="alert"` message through `aria-describedby` and moves focus to it. Editing the field clears the mark. Nothing is sent. `apps/web/e2e/tracking-reconciliation.interactions.spec.ts` covers an empty submit. It failed on the original build and passes after the fix (Chromium 4/4). Typecheck and targeted lint and format passed.

### Follow-up — tracking reconciliation design
Redesigned `/admin/tracking-reconciliation` with the shared header, form, metrics, status badges and responsive results, retaining the body-free request and session handling.
Verification: tracking-reconciliation unit and Chromium interaction specs cover field validation, private references and safe failure states; the results layout was also checked at 390 px and 1440 px.
