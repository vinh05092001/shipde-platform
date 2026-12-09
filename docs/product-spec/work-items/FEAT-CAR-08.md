# FEAT-CAR-08 — One carrier account's failure does not block another

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CAR-08` |
| Feature ID | `FEAT-CAR-08` |
| Status | `IN_PROGRESS` |
| Delivery order | 37, S02, Carrier accounts and configuration |
| Dependencies | Registered prerequisite `TASK-FOUND-04` (MERGED). Reuses merged `FEAT-CAR-02` scope helpers read-only. Does not depend on unmerged `FEAT-CAR-07` (carrier health) or `FEAT-CAR-09` (fallback). |
| Assigned author | `CLAUDE` (Slice A1); `GEMINI` (Slice B, 2026-12-05; under the Operator's standing authorization) |
| Difficulty | `L3` |
| Reuse Decision | `IN_REPO` |
| Risk | MEDIUM. A shared failure state would let one shop's or one account's outage refuse every other carrier call; a leaky read would expose another tenant's accounts. |
| Allowed paths | B: `apps/web/src/app/settings/carriers/isolation/page.tsx`, `apps/web/src/features/carrier-isolation/carrier-isolation-api.ts`, `apps/web/src/features/carrier-isolation/CarrierIsolationPanel.tsx`, `apps/web/src/tests/carrier-isolation.test.ts`, `apps/web/e2e/carrier-isolation.interactions.spec.ts`, this Work Item, its register row and its traceability row. A1: `apps/api/src/carrier-isolation/**`, one import line and one module entry in `apps/api/src/app.module.ts`, test registration in `apps/api/package.json`, `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts`, `packages/contracts/src/index.ts`, this Work Item, its register row and its traceability row. |
| Reviewer | Self-review P0/P1 at exact pushed SHA (Operator standing waiver, 2026-12-05) |
| Branch | `feat/feat-car-08-b-isolation-ui` |
| Pull Request | A1: merged on main. B: pending, proposed title `[FEAT-CAR-08] Slice B: carrier account circuit-breaker isolation status UI`. |

## Business outcome

When one carrier account times out, errors or is overloaded, calls for every other account, carrier, capability and shop proceed normally. The failing account fails fast with a clear, retry-safe outcome instead of tying up shared capacity. An owner can see which of their accounts currently has an open circuit. [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) · [Circuit breaker](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md#circuit-breaker)

## Source references

| Authority in precedence order | Applies here |
|---|---|
| [Feature catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | FEAT-CAR-08 Failure isolation: one carrier/account does not block another. |
| [Error, idempotency and retry](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md#circuit-breaker) | Circuit per carrier account and capability: closed, open (fail fast), half-open (bounded probe). An account auth failure does not open the carrier globally. CARRIER_UNAVAILABLE for circuit open, CARRIER_TIMEOUT for no timely response; commands reconcile before retry. |
| [Carrier adapter](../docs/05-api-integrations/CARRIER-ADAPTER.md#normalized-command-outcomes) | TEMPORARILY_UNAVAILABLE means outage/circuit open. OUTCOME_UNKNOWN means the request may have reached the provider. |
| [System architecture, availability](../docs/06-architecture/SYSTEM-ARCHITECTURE.md#availability-strategy) and [runbook](../docs/09-delivery/OPERATIONS-RUNBOOK.md#carrier-outage) | An outage degrades only the affected capability/account; do not disable healthy carriers; reprobe in half-open mode. Circuit state is observable. |
| [Security, NFR and observability](../docs/06-architecture/SECURITY-NFR-OBSERVABILITY.md) | Carrier circuit by capability/account is a metric. Tenant filtering at the query boundary. |
| [Business rules](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | BR-AVL-02: timeout and provider outage produce UNKNOWN_ERROR, never UNSUPPORTED. |
| [Register](../docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv) and [traceability](../docs/00-control/TRACEABILITY.md) | Order 37, S02. Traceability row added with this slice. |

## Preconditions and dependencies

`FEAT-CAR-02` is merged and provides `loadGrants`, `accountScope`, `CONNECT_PERMISSION` and `pageInput`; they are imported read-only. No carrier adapter is merged yet, so A1 ships the primitive and its read model; adapters adopt `CarrierIsolationService.run` as they land. `FEAT-CAR-07` (call health events) and `FEAT-CAR-09` (fallback) are open on other branches and are not depended on.

## Decisions and clarification markers

1. **D1 — State lives in process memory, not Redis. DECIDED by the author.** The isolation layer must not itself become a shared failure point: a Redis outage would otherwise refuse or stall every carrier call for every shop. A bulkhead limits concurrent sockets of one process, so it is inherently per process. A per-process breaker still opens within `failureThreshold` failures on each instance, which is enough to stop one account from exhausting shared capacity. Cross-instance sharing of open state is a later slice if fleet-wide fail-fast is required; it would keep memory as the fallback.
2. **D2 — Key is (merchant, carrier account, capability).** Per the retry contract the circuit is per account and capability; adding the merchant makes it impossible for a forged or reused account ID in another tenant to open or read a shop's circuit. Account IDs are lower-cased. Idle closed keys are pruned so memory tracks only troubled or busy accounts.
3. **D3 — Initial policy.** 5 consecutive counted failures open the circuit for 30 s; one half-open probe at a time; at most 4 concurrent calls per key, refused rather than queued; 10 s call budget. The values are injectable (`ISOLATION_POLICY`) and tunable later without code changes to callers.
4. **D4 — Timeout semantics.** On timeout the call's `AbortSignal` fires and the caller receives `CARRIER_TIMEOUT` with outcome `OUTCOME_UNKNOWN` and `callStarted: true`, so create/cancel callers reconcile before any retry. The bulkhead slot stays held until the provider call actually settles, so an adapter that ignores the signal cannot exceed the limit. Circuit open and bulkhead full report `CARRIER_UNAVAILABLE` / `TEMPORARILY_UNAVAILABLE` and never start the call.
5. **D5 — What counts as a failure, and who may read.** Every error counts unless the caller's `isFailure` says the provider answered (validation or business rejection); such an answer counts as success. The read endpoint uses the FEAT-CAR-02 list audience (`iam:connect_observe_token`, live grants, `accountScope`) and the same rows, so it never shows an account the list would hide.
6. **D6 — Error envelope.** The route has its own catch-all filter: canonical `error` plus `meta.correlation_id` on every error; anything that is not an HttpException becomes 500 `INTERNAL_ERROR` without detail, and only its class name is logged with the correlation ID. An HttpException body passes through only when its `error` has a string `code`, a string `message` and a boolean `retryable`; any other body is mapped by status.
7. **D7 — Epoch-guarded outcomes and a held probe slot.** Each key carries an epoch bumped on every open, reopen and close. A call's outcome changes the circuit only if the epoch is unchanged since the call started, so a call admitted while closed that settles after the circuit opened can neither close it early nor extend its cooldown; in half-open only the single probe is current. The probe slot, like the bulkhead slot (D4), is released only when the provider call itself settles, so an adapter that ignores the abort can never overlap a second probe. The cost is that a provider call that never settles keeps that key open; that is the fail-safe direction.
8. **D8 — The circuit read is not cacheable.** It is live per-process state, so the route sends `Cache-Control: private, no-store`, writes the body without Express `send()` (no ETag) and therefore never answers 304; the contract declares no 304. Paging is declared inline as `page` 1–100000 and `page_size` 1–200, matching `pageInput`, and `meta` declares `page` and `page_size`.
9. **D9 — Test database.** The HTTP + PostgreSQL spec uses the injected `DATABASE_URL`; only when `GITHUB_ACTIONS` is `true` (CI copies `.env.example`, does not export `DATABASE_URL` and starts its own PostgreSQL on localhost:5433) does it fall back to that runner URL. Anywhere else, `CI=1` included, it fails fast with `[FAIL_CLOSED]` when the URL is missing or unparseable, so it never writes fixtures to a developer database.

## Author boundary and scope

In scope: the injectable isolation service (circuit breaker, bulkhead, timeout), the read-only `GET /api/v1/carrier-isolation/circuits`, its filter, module registration, OpenAPI and generated contract type, unit and HTTP tests.

Out of scope: wiring any concrete adapter (none merged), persisting call events (FEAT-CAR-07), fallback routing (FEAT-CAR-09), screens, metrics export, cross-instance shared state, manual open/close controls.

## Business rules and edge cases

- One key's open circuit or full bulkhead never refuses another account, capability or shop.
- A failed half-open probe reopens immediately; a second caller during the probe is refused.
- A timeout is never reported as "not sent"; a refusal is never reported as "sent".
- The read endpoint scopes rows by session merchant and grants; circuits are filtered again by merchant and the returned account IDs; idle closed circuits are omitted; empty scope returns an empty list.

## API, event and data impact

`GET /api/v1/carrier-isolation/circuits?page=&page_size=` returns `data[]` of `{ carrier_account_id, carrier_code, state, circuits[] }` and `meta.correlation_id`, `page`, `page_size`. Each circuit has `capability`, `state`, `consecutive_failures`, `in_flight`, `retry_after_seconds`. No database schema change, no event, no migration.

## WHERE (key files)

- `apps/api/src/carrier-isolation/carrier-isolation.service.ts:51` — `run()`: circuit check, bulkhead, timeout, slot release.
- `apps/api/src/carrier-isolation/carrier-isolation.service.ts:143` — failure counting, open and half-open reopen.
- `apps/api/src/carrier-isolation/carrier-isolation.service.ts:183` — per merchant/account/capability key.
- `apps/api/src/carrier-isolation/isolation-policy.ts:39` — refusal codes and outcomes.
- `apps/api/src/carrier-isolation/circuit-read.service.ts:29` — scoped read reusing FEAT-CAR-02 grants.
- `apps/api/src/carrier-isolation/carrier-isolation-error.filter.ts:45` — catch-all canonical envelope.
- `docs/product-spec/contracts/openapi.yaml:2576` — route and schemas.

## Acceptance matrix

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CAR-08-01 | A1. Account A of a shop fails until its circuit opens; calls follow for A, account B, the same account ID in another shop and another capability. | A fails fast with CARRIER_UNAVAILABLE without calling the provider. B, the other shop and the other capability succeed. Only A's circuit is reported, only to its shop. | unit |
| AC-CAR-08-02 | A1. Account A holds its maximum concurrent calls; a further call arrives for A and for B. | A's extra call is refused BULKHEAD_FULL without starting. B succeeds. After A's calls settle, A accepts calls again and no state remains. | unit |
| AC-CAR-08-03 | A1. A call exceeds the time budget. | The call's signal is aborted, the caller gets CARRIER_TIMEOUT with OUTCOME_UNKNOWN and callStarted true, and the failure counts toward A's circuit only. | unit |
| AC-CAR-08-04 | A1. Business rejections, then failures until open, then the open period elapses with failing and succeeding probes. | Rejections do not open it. Half-open admits one probe and refuses concurrent callers. A failed probe reopens; a successful probe closes and clears state. | unit |
| AC-CAR-08-05 | A1. Owner reads circuits after one of two accounts was tripped. | 200 shows that account OPEN with its circuit and the other CLOSED with no circuits; meta.correlation_id equals the response header; the closed account still accepts calls. | integration, HTTP + PostgreSQL |
| AC-CAR-08-06 | A1. Another shop's owner, no session, a role without the grant, bad paging; the other shop trips a circuit using A's account ID. | Other shop sees only its accounts, all CLOSED; A's view is unaffected. 401, 403 and 400 return the canonical error with correlation and no data. | integration, HTTP + PostgreSQL |
| AC-CAR-08-07 | A1. A non-HTTP error with sensitive text reaches the route filter. | 500 INTERNAL_ERROR with meta.correlation_id and no exception detail. | unit |
| AC-CAR-08-08 | B. Strict decoder for circuit state pages (`CLOSED`/`HALF_OPEN`/`OPEN`), open-account invariant, counters, paging and extra keys. | Valid pages decode; OPEN accounts with empty circuits, negative counters or mismatched pages return null. | unit |
| AC-CAR-08-09 | B. Real Chromium isolation screen shows tripped account isolated from healthy account, passes axe a11y, handles empty scope, invalid payload retry, 403 and 401. | Summary counts and per-capability metrics render cleanly; 0 axe violations; 403 hides data without raw text; 401 ends session cleanly. | interaction, Chromium |

## Slice plan and task breakdown

| Slice | Deliverable and completion evidence |
|---|---|
| A1 — Isolation primitive and read model (merged) | AC-01 to AC-07. About 420 production lines. |
| A2 — First adapter adoption | When the first carrier adapter merges, wrap its calls in `run()` with an `isFailure` classifier mapping rejections, and map refusals to the normalized outcomes. Owned with the adapter Work Item. |
| A3 — Optional fleet-wide state | Only if operations need cross-instance fail-fast: publish open state through Redis with memory fallback (D1). |
| B — Isolation status screen (this branch) | `/settings/carriers/isolation` read-only circuit breaker monitor with strict decoder, unit tests and Chromium interaction specs. AC-08 to AC-09. |

- [x] T01 — Record D1–D8.
- [x] T02 — Write unit tests AC-01–04, 07 and HTTP tests AC-05–06.
- [x] T03 — Implement service, read route, filter, contract; unit GREEN.
- [ ] T04 — Controller runs the HTTP suite in the isolated gate.

## Constitution check

- [x] Tenant-scoped read through session merchant and live grants; circuits filtered by merchant; empty scope returns nothing.
- [x] No secrets or PII in errors; internal errors carry no detail.
- [x] Timeout reported as an unknown outcome so commands reconcile before retry; no money handling.
- [x] Causal RED then GREEN recorded below.

## Verify & RED

From the repository root: `pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-isolation/carrier-isolation.unit.spec.ts` (run locally through the package's `tsx` binary).

| AC | Test location | Observed evidence |
|---|---|---|
| AC-CAR-08-01–03 | `apps/api/src/carrier-isolation/carrier-isolation.unit.spec.ts:30` | RED with the key reduced to capability only (one shared circuit): AC-01, 02, 03 failed (`CIRCUIT_OPEN` / `BULKHEAD_FULL` refused account B). GREEN with the per merchant/account/capability key: pass. |
| AC-CAR-08-04, 07 | `apps/api/src/carrier-isolation/carrier-isolation.unit.spec.ts:79` | GREEN: 5 pass, 0 fail. |
| AC-CAR-08-05–06 | `apps/api/src/carrier-isolation/carrier-isolation.supertest.spec.ts:121` | Written, not run locally (no private database); `tsx --tsconfig tsconfig.json --test src/carrier-isolation/carrier-isolation.supertest.spec.ts` runs in the isolated gate. |
| AC-CAR-08-08 | `apps/web/src/tests/carrier-isolation.test.ts` | B GREEN (2026-12-05): `bun src/tests/carrier-isolation.test.ts` passed all circuit list decoder and negative invariant checks. |
| AC-CAR-08-09 | `apps/web/e2e/carrier-isolation.interactions.spec.ts` | B GREEN (2026-12-05): 5/5 serial Chromium tests passed (tripped vs healthy isolation + 0 axe violations, empty scope, invalid payload retry, 403 forbidden, 401 signed-out). |

## Verification commands

```sh
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-CAR-08 --file docs/product-spec/work-items/FEAT-CAR-08.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm lint
pnpm format:check
pnpm typecheck
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-isolation/carrier-isolation.unit.spec.ts src/carrier-isolation/carrier-isolation.supertest.spec.ts
pnpm ai:check
git diff --check
```

## Author checklist, review record and receipt

- [ ] Attach AC-to-test mapping, the isolated HTTP run and `pnpm ai:check` summary.
- [ ] Codex records an independent exact-head verdict. This document carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup in the PR receipt.

## Residual limitations

State is per API process (D1): each instance opens its own circuit. No adapter calls `run()` yet, so in production the read shows all accounts CLOSED until the first adapter adopts it (A2). Circuit state resets on restart, which is acceptable because it fails toward retrying the provider once.

## Page size in the address

The isolation screen keeps its page and "Mỗi trang" page size in the page address (`page`, `page_size`). Reload and a shared link reopen the same view with one scoped request, Back and Forward restore the previous size, and unknown values fall back to page 1 and 50 accounts while unrelated parameters stay. A visible "Xóa bộ lọc" returns to the default size. Chromium reproduced the lost size on the base (2 new cases failed) and passed all 7 isolation cases after the fix; typecheck, targeted lint and format passed.
