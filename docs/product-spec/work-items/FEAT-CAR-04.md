# FEAT-CAR-04 — Test a connected carrier account and see what it grants

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-CAR-04` |
| Feature ID | `FEAT-CAR-04` |
| Status | `IN_PROGRESS` |
| Delivery order | 33, S02, EPIC-CAR |
| Dependencies | `TASK-FOUND-04` (MERGED). Consumes merged FEAT-CAR-02 Slice A1 (#709): GHN OBSERVE accounts, vault versions and `carrier_test_requests`. Independent of the open FEAT-CAR-03 branch. |
| Assigned author | `CLAUDE` (Plan + Slice A1, 2026-12-02; Slice A2 and Slice B, 2026-12-03; under the Operator's standing authorization) |
| Difficulty | `L4` |
| Reuse Decision | `IN_REPO` |
| Risk | `HIGH` — a stored carrier credential is decrypted and sent to the provider; a wrong outcome could activate an unusable account or invalidate a good one |
| Allowed paths | Listed under Author boundary. Planning: this Work Item, its register row (33) and its TRACEABILITY row. |
| Reviewer | Codex, fresh cross-family exact-head review |
| Branch | `feat/feat-car-04-a2-connect-queue-consumer` |
| Pull Request | A1 #726 merged. B #799 merged. A2 pending, proposed title `[FEAT-CAR-04] Slice A2: test connect-queued GHN accounts automatically and open connect`. |

Authored in `.worktrees/car04-a1` on base `7beca86cdd8c4f75fdd4d1c4a5a24a734391d875` (`origin/main`).

## Business outcome

After saving a carrier account, a shop owner can press "Kiểm tra kết nối" and learn whether the carrier accepts the stored credential and whether it reaches the declared carrier shop. A successful test makes the account ACTIVE. A rejected credential makes it INVALID with a reason the owner can act on. A carrier outage, timeout or rate limit is reported without blaming the account. The result is durable and audited, and only what the test exercised is recorded as granted. [FEAT-CAR-04](../docs/01-product/MASTER-FEATURE-CATALOG.md#3-carrier-accounts-and-configuration) · [PR-01 step 5](../docs/02-business/END-TO-END-PROCESSES.md)

## Source references

| Authority | Requirement used here |
|---|---|
| [Feature catalog §3](../docs/01-product/MASTER-FEATURE-CATALOG.md#3-carrier-accounts-and-configuration) | FEAT-CAR-04 authentication and granted capability discovery. CAR-05 owns rotation, CAR-06 capability evidence, CAR-07 health. |
| [Carrier account state](../docs/02-business/STATE-MACHINES.md#carrier-account) | TESTING → ACTIVE, TESTING → INVALID. No ACTIVE → TESTING or INVALID → TESTING edge; EXPIRED → TESTING only on rotate. |
| [Business rules BR-AVL-02](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Timeout, authentication error and provider outage are never UNSUPPORTED. Auth/permission error → account action required. |
| [Carrier adapter](../docs/05-api-integrations/CARRIER-ADAPTER.md) | `testConnection` and `getCapabilities` sit in the adapter; adapter classifies provider errors, never leaks payloads. |
| [GHN](../docs/05-api-integrations/GHN.md#required-implementation-rules), [capability matrix](../docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md#interpretation) | Store GHN shop_id and token reference. Public documentation proves interfaces, not account permission. |
| [Error, idempotency and retry](../docs/05-api-integrations/ERROR-IDEMPOTENCY-RETRY.md) | CARRIER_AUTH_REQUIRED, CARRIER_RATE_LIMITED, CARRIER_TIMEOUT, CARRIER_UNAVAILABLE, CARRIER_RESPONSE_INVALID; same key + same request replays, different request conflicts. |
| [OpenAPI](../contracts/openapi.yaml) | `testCarrierAccount`: POST `/carrier-accounts/{id}/test`, Id + Idempotency-Key, 202 CommandAccepted. |
| [SCR-CAR-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md#scr-car-01-carrier-accounts), [test mocks](../docs/08-testing/TEST-DATA-MOCKS.md) | Test action, verified capabilities and health columns. Mocks only in test; production fails closed if a mock is selected. |
| [FEAT-CAR-02](FEAT-CAR-02.md) D1, D6, D7 | The durable test request is the CAR-04 hand-off. INVALID is represented for CAR-04. Connect stays closed (503) until a consumer services queued requests. |

## Preconditions and dependencies

FEAT-CAR-02 A1 is merged on the base: `carrier_accounts` rows with environment, GHN shop ID and vault version reference, `carrier_credential_versions` and `carrier_test_requests` with a tenant-scoped key hash. The deployed connect route still answers 503 for every environment, so no production account reaches TESTING before A2. A1 is internal until then.

## Decisions

All decisions were taken by Claude on 2026-12-02 under the Operator's standing authorization. The Operator may override; dependent rows are then revised.

1. **D1 — Synchronous probe behind the published 202.** The contract publishes 202 CommandAccepted with an Idempotency-Key, and CommandResponse already allows SUCCEEDED and FAILED. A1 records a PENDING request, calls the provider outside any transaction with a 5 s bound, then records the outcome and answers 202 with the terminal status. The response adds a `result` object (additive, closed schema). Rationale: no worker infrastructure exists for carrier work, the probe is a read-only call, and the owner expects an immediate answer. A crash between the two commits leaves PENDING, which a replay reports honestly.
2. **D2 — Audience.** Whoever may connect in scope (`iam:connect_observe_token`, CAR-02 D2) may test, and only accounts inside their live account/warehouse grants. Foreign, missing and out-of-scope IDs return the same 404 and are audited in the caller's tenant without the requested ID.
3. **D3 — What "granted" means in A1.** Only capabilities the probe exercised are recorded: `AUTHENTICATE` and `SHOP_ACCESS` (the token reaches the declared GHN shop). No quote, create or other shipping capability is inferred. CAR-06 owns capability evidence. A token that authenticates but does not reach the declared shop is CARRIER_SHOP_NOT_GRANTED and makes the account INVALID. The probe pages the shop list (200 per page, at most 5 pages) and stops at the declared shop; if the bound is reached without it, the result is CARRIER_SHOP_UNVERIFIED with `AUTHENTICATE` only and the state unchanged, because an unread page proves nothing.
4. **D4 — GHN probe and configuration.** The adapter lists the token's shops (`POST {base}/v2/shop/all`, `Token` header) and compares IDs with `external_account_ref`. Base URLs come only from `GHN_SANDBOX_API_URL` and `GHN_PRODUCTION_API_URL`; an environment without a parseable https URL (valid host and port, no user info) answers 503 CARRIER_VERIFICATION_UNAVAILABLE and records nothing. The endpoint path follows GHN's public documentation but is **not yet verified against a live GHN sandbox**; the provider version must be pinned when the URLs are provisioned (GHN.md).
5. **D5 — State and rate limiting.** Only TESTING transitions, and only while the tested credential version is still current. ACTIVE accounts may be re-tested; the result is recorded but the state is unchanged (DEGRADED belongs to CAR-07). INVALID and other states return 409 CARRIER_ACCOUNT_STATE_CONFLICT (new credentials are CAR-05). One new test per account per 30 s returns 429 CARRIER_TEST_RATE_LIMITED with Retry-After, serialized by an account row lock. A replay is never limited.
6. **D6 — Storage.** Additive columns on `carrier_test_requests` (`operation`, `checked_at`, `latency_ms`, `error_code`, `capabilities`, `account_status`) and one index. `account_status` is the state recorded with the outcome, so a replay returns the original body even after the account later changes. Existing rows become `operation = CONNECT`. The key namespace is shared with connect, and the fingerprint binds operation and account, so a connect key reused for a test conflicts. The receipt holds operation and account, so a replay is matched on them without the vault: a completed result stays replayable when the vault key is unavailable. A concurrent insert that loses the key's unique constraint re-reads the receipt once and answers the replay or 409 IDEMPOTENCY_CONFLICT, never 503.
7. **D7 — Connect stays closed.** `CAN_SERVICE_TEST` is unchanged. Enabling connect and consuming the connect-queued requests automatically is A2.
8. **D8 — Slice B screen (2026-12-03, Claude).** Recorded under the Operator's standing authorization; rationale in each point.
   1. *Placement.* Each row of the SCR-CAR-01 accounts tab gets its own `ConnectionTestAction` (`apps/web/src/features/carriers/connection-test/`). The button shows only for GHN accounts in TESTING or ACTIVE, the states A1 can test (D5); other rows say why. The page edit is limited to wiring, so the parallel CAR-03/CAR-07 screens merge cleanly.
   2. *Audience.* The list and the test share one audience (D2: whoever may connect in scope), so a row the list returns may offer the test; the server decides. A 403 locks every row as soon as the status line arrives, before the body, bound to the token that received it.
   3. *Idempotency.* A 128-bit key (`crypto.getRandomValues`, usable outside a secure context) is frozen per attempt and bound to the token. A decoded 202 (SUCCEEDED, FAILED or PENDING), 400, 404 and 409 settle it; any other answer (network, timeout, 5xx, 429, malformed 202) keeps it, so "Thử lại" replays the recorded test instead of probing again. 409 IDEMPOTENCY_CONFLICT starts afresh with a new key.
   4. *No module memory.* The key and outcome live in the row only. A remount or another sign-in drops them; the worst case is a second read-only probe, which the 30 s server cooldown answers with 429. This avoids keeping state across tokens or merchants.
   5. *Decoding.* The 202 is decoded against the closed CarrierConnectionTestResponse: exact keys, `resource_id` equal to the tested account, SUCCEEDED without and FAILED with a known `error_code`, PENDING only with a null result, unique known capabilities, strict RFC 3339 `checked_at` and required `meta.correlation_id`. Anything else is "no answer" and keeps the key. Server error text is never shown; only the kind and the correlation ID.
   6. *Cooldown.* After a recorded test the button waits 30 s (D5); after 429 it waits `Retry-After` (1–3600 s, else 30). The countdown re-reads the clock each tick.
   7. *No confirmation dialog.* The probe is a read-only provider call that creates, cancels or charges nothing; it can only settle a TESTING account. DESIGN.md §2.4 confirmation is for destructive or chargeable carrier actions.
   8. *Refresh.* A recorded outcome, 404 or state conflict re-reads the list silently (rows stay mounted, a failed refresh keeps the old list) so the new account state appears next to the result.

## Author boundary

Claude authors Plan + A1; Codex reviews the exact head. Allowed paths for A1:

- API: `apps/api/src/carrier-accounts/{carrier-probe.ts,connection-test.controller.ts,connection-test.service.ts,connection-test-input.ts}`, wiring in `carrier-accounts.module.ts`, tests `connection-test.unit.spec.ts` and `connection-test.supertest.spec.ts`, registration in `apps/api/package.json`.
- Storage: `prisma/schema.prisma` (CarrierTestRequest only) and `prisma/migrations/20261202160000_feat_car_04_connection_test/`.
- Contracts: `docs/product-spec/contracts/openapi.yaml`, `packages/contracts/src/openapi.ts` (generated).
- Docs: this Work Item, register row 33, TRACEABILITY row.

Slice B (Claude authors, Codex reviews the exact head): `apps/web/src/features/carriers/connection-test/**`, wiring in `apps/web/src/app/settings/carriers/page.tsx`, `apps/web/src/tests/carrier-connection-test.test.ts` with its `apps/web/package.json` test entry, `apps/web/e2e/carrier-connection-test.interactions.spec.ts` with its `apps/web/playwright.interactions.config.ts` match, and the docs above. No API, contract or schema change.

The existing CAR-02 controller, service and input files are untouched so the open CAR-03 branch merges cleanly.

### Out of scope

Background consumer for connect-queued requests and enabling connect (A2). GHTK, Viettel Post and J&T probes. Rotation and re-entry after INVALID (CAR-05). Capability registry and evidence levels (CAR-06). Health polling, DEGRADED and last-successful-call display (CAR-07). Circuit breaking (CAR-08). The SCR-CAR-01 test button and result display are Slice B (D8).

## Business rules and edge cases

- Tenant, permission and grants are re-read under the actor lock on every request; the account query carries `merchant_id`, `carrier_code = GHN`, non-null environment and the grant filter together.
- The credential is decrypted only for the probe call. It never enters a response, request row, audit entry, error or log. Provider bodies are reduced to shop IDs; errors are classified without their message.
- Same key and account replays the recorded result without a provider call. Same key for another account or for a connect conflicts with 409. Missing or malformed ID and key return 400 listing field names only.
- Auth rejection → CARRIER_AUTH_REQUIRED, INVALID. Shop not reached → CARRIER_SHOP_NOT_GRANTED, INVALID. Timeout, rate limit, 5xx/network, shop list beyond the page bound and malformed response → FAILED with the matching code; state unchanged (BR-AVL-02).
- A shop entry without an ID makes the whole response CARRIER_RESPONSE_INVALID. Only unparseable JSON is a response error; a connection lost while reading the body is CARRIER_UNAVAILABLE (or CARRIER_TIMEOUT once aborted).
- A vault or provider-client fault after the PENDING commit is recorded as CARRIER_UNAVAILABLE. A failure to record the outcome returns 503 with retry guidance; the same key then reports PENDING.

## API, event and data impact

`POST /api/v1/carrier-accounts/{id}/test` with `Idempotency-Key` → 202 `{ data: { command_id, resource_id, status, result: { account_status, checked_at, latency_ms, error_code, capabilities } | null }, meta: { correlation_id } }`. Errors 400, 401, 403, 404, 409, 429, 503 use the canonical envelope with `meta.correlation_id`. Audit actions `carrier.test.completed` (masked outcome metadata) and `carrier.test.denied`. No event is published.

## WHERE (key files)

- `apps/api/src/carrier-accounts/connection-test.controller.ts:35` — separate controller on the same base path; SessionGuard, PermissionsGuard, canonical filter.
- `apps/api/src/carrier-accounts/connection-test.service.ts:55` — prepare (lock, grants, scoped account, replay, state, availability, cooldown, PENDING row), probe outside transactions, record outcome, transition and audit.
- `apps/api/src/carrier-accounts/carrier-probe.ts:41` — `classify`; `GhnProbe` at `:72`.
- `apps/api/src/carrier-accounts/connection-test-input.ts:45` — input validation and typed response view.
- `prisma/migrations/20261202160000_feat_car_04_connection_test/migration.sql` — additive columns and index.

## Acceptance matrix

IDs are local to this Work Item. Each row names one executable test. A1 covers AC-01–07.

| AC/Test ID | Scenario | Expected result | Evidence required |
|---|---|---|---|
| AC-CAR-04-01 | A1. Owner connects a sandbox GHN account, tests it, lists accounts, then replays the key | 202 SUCCEEDED with AUTHENTICATE and SHOP_ACCESS, latency and checked_at. Probe got the stored token. Account ACTIVE. Replay returns the same body without a second probe or row. | integration, HTTP + PostgreSQL |
| AC-CAR-04-02 | A1. Probe rejects the token, misses the shop, times out or is rate limited | FAILED with the matching code. Rejection and missing shop make the account INVALID and a retest 409 without a probe. Timeout and rate limit keep TESTING. | integration, table-driven HTTP |
| AC-CAR-04-03 | A1. Another shop's owner tests the account; no session; a role without connect permission; a platform admin | Foreign and missing IDs give the same 404, audited without the ID. 401 and 403 otherwise. No probe call, no test row, state unchanged. | integration, two tenants |
| AC-CAR-04-04 | A1. Inspect response, test rows, audit and captured logs after a test | Credential suffix absent everywhere. Vault version ID absent from the response. Audit holds only the allowlisted outcome keys. | integration, sinks |
| AC-CAR-04-05 | A1. Retest within cooldown, reuse a key for another account, send bad ID and no key, test an unconfigured environment | 429 with Retry-After, 409 IDEMPOTENCY_CONFLICT, 400 naming id and Idempotency-Key, 503 CARRIER_VERIFICATION_UNAVAILABLE. Only the first test wrote a row. | integration, table-driven HTTP |
| AC-CAR-04-06 | A1. Classify every probe outcome | Success activates; rejection and missing shop invalidate; transient failures keep state with their codes. | unit |
| AC-CAR-04-07 | A1. GHN probe against stubbed transport: 200, 401, 429, 502, 400, bad JSON, network error, abort, http or missing URL | Token sent only in the header to the configured https endpoint. Outcomes match the table and never echo the token. No request without an https URL. | unit, no network |
| AC-CAR-04-08 | A2. Connect is enabled for a configured environment and its queued request is consumed | The connect request is tested once per command identity; a lost worker leaves it recoverable. | integration, worker (`connect-consumer.supertest.spec.ts`) + unit (`connect-consumer.unit.spec.ts`) |
| AC-CAR-04-09 | B. Owner presses Kiểm tra kết nối on SCR-CAR-01 | Accessible pending, success, invalid and transient states with correlation ID; cooldown shown; no secret in the browser. | e2e, browser + live API |

## Slice plan and task breakdown

| Slice | Deliverable |
|---|---|
| A1 — Test one GHN account through HTTP | Route, probe adapter, classification, durable outcome, transition, audit and contract. AC-01–07. About 520 production lines including migration and schema. |
| A2 — Automatic consumer | Consume connect-queued requests with the same service, then open `CAN_SERVICE_TEST` per configured environment. AC-08. |
| B — Settings screen | Test button and result on SCR-CAR-01. AC-09. |

- [x] T01 Write the A1 unit tests and capture RED.
- [x] T02 Implement A1 and the contract; unit tests GREEN; supertests written for the isolated gate.
- [x] T03 A2 consumer and connect enablement (D9).
- [x] T04 B screen with stubbed-transport browser evidence (`apps/web/e2e/carrier-connection-test.interactions.spec.ts`, 7 passed) and decoder unit tests.

## Constitution check

- [x] Tenant, permission and account grants scoped server-side on every request; cross-tenant negative test.
- [x] Credential confined to the vault and the probe call; masked audit; no secret in logs or errors.
- [x] No VND amount, no external create/cancel/redelivery/claim. The probe is a read-only provider call.
- [x] RED then GREEN recorded for the unit rows; supertests run in the isolated gate.

## Verify & RED

From `apps/api`:

```text
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-accounts/connection-test.unit.spec.ts
```


- RED (2026-12-02): `classify` treating REJECTED as transient and `GhnProbe` without the 401/403 branch → pass 0, fail 2 (AC-06 INVALID expected, got null; AC-07 REJECTED expected, got INVALID_RESPONSE).
- GREEN: pass 2, fail 0. Existing CAR-02 unit specs: pass 4, fail 0.
- Supertests (`connection-test.supertest.spec.ts`, AC-01–05) are written but not run by the writer; the controller runs them against isolated PostgreSQL.

Slice B (AC-CAR-04-09), from `apps/web`:

```text
pnpm exec tsx src/tests/carrier-connection-test.test.ts
pnpm exec playwright test -c playwright.interactions.config.ts e2e/carrier-connection-test.interactions.spec.ts --workers=1
```

- RED (2026-12-03): `decodeAccepted` without the `resource_id` binding → pass 3, fail 1 ("any doubtful 202 is not a result"). GREEN: pass 4, fail 0.
- Interactions (stubbed transport, real component bundle): 7 passed, 0 failed, 0 skipped — pending and Enter lock, success with capabilities and cooldown, invalid versus transient failure, same-key retry after a lost answer and a malformed 202, new key after 409 IDEMPOTENCY_CONFLICT, 429 with Retry-After, 403 locking every row, 401 sign-in that clears the session, 404/state-conflict refresh and 503 not configured; axe clean.

## Verification commands

```text
python docs/product-spec/scripts/validate_docs.py
node tools/ai-brain/validate-work-item.js --wi FEAT-CAR-04 --file docs/product-spec/work-items/FEAT-CAR-04.md --register docs/product-spec/docs/10-ai-collaboration/FEATURE-DELIVERY-REGISTER.csv --strict
pnpm contract:generate
pnpm contract:check
pnpm --filter @shipde/api exec tsx --tsconfig tsconfig.json --test src/carrier-accounts/connection-test.unit.spec.ts src/carrier-accounts/connection-test.supertest.spec.ts
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test:specs
pnpm ai:check
git diff --check
```

## Author checklist, review and receipt

- [ ] Carry per-AC results, the isolated supertest run and the `pnpm ai:check` summary into the PR.
- [ ] Codex records an independent exact-head verdict. This plan carries no approval.
- [ ] Record READY-to-merge time, repair rounds, gate time and cleanup at merge.

## Slice A2 — automatic consumer (D9)

Decided by Claude on 2026-12-03 under the Operator's standing authorization; the Operator may override.

9. **D9 — Connect-queue consumer.**
   1. *Where it runs.* `ConnectQueueConsumer` (`apps/api/src/carrier-accounts/connect-consumer.ts`) runs in every API instance every 5 s, like the tracking poller. No new infrastructure. Rationale: the probe is a short read-only call and the API already holds the vault and probe.
   2. *Opening connect.* `CAN_SERVICE_TEST` now asks the consumer: an environment is open only when the vault key is configured and the probe has a valid https endpoint for it (D4). Elsewhere connect still answers 503 CARRIER_VERIFICATION_UNAVAILABLE and saves nothing (CAR-02 D1). The contract is unchanged.
   3. *Once per command identity.* One request per claim, oldest first: `FOR UPDATE SKIP LOCKED` in one READ COMMITTED statement stamps a claim token, a 60 s lease and an attempt count. The probe runs outside any transaction. The outcome is written only while the claim token still holds the PENDING row (account lock first, then the request, as A1 does), so a request gets exactly one outcome. A consumer that dies leaves the row PENDING with an expiring lease; the next run takes it over. Rationale: a lease survives a crash without holding a transaction open over a provider call.
   4. *Same rules as A1.* Same probe, timeout, classification and transitions (D3, D5): only TESTING moves, and only while the tested credential version is current. Transient failures are recorded as FAILED and keep TESTING; the owner can then test by hand (A1). No automatic retry of a recorded outcome. Capability evidence is written as in CAR-06 D8, only from a probe that ran.
   5. *Poison requests.* A request claimed more than 3 times without an outcome is closed as FAILED CARRIER_UNAVAILABLE without another probe. A missing account or credential version is closed the same way.
   6. *Audit.* `carrier.test.completed` with `operation: CONNECT`, actor `system:carrier-connect-consumer`, no user and no correlation ID; outcome keys only, never the credential.
   7. *Storage.* Additive `claim_token`, `lease_until` and `attempts` columns on `carrier_test_requests` with CHECKs (claim and lease set together, attempts not negative) and a queue index (`prisma/migrations/20261205090000_feat_car_04_connect_consumer/`).
   8. *Test isolation.* Supertests that stub the probe and drive TESTING accounts by hand (`connection-test.supertest.spec.ts`, `capability-a2.supertest.spec.ts`) replace the consumer with an inert value, so its timer cannot settle their accounts.

   9. *Evidence only from a probe that ran (round 1 repair).* `probeOnce` (`carrier-probe.ts`) opens the credential and probes once and reports `ran`; a credential this instance cannot open (another replica's vault key) or a probe that throws records FAILED CARRIER_UNAVAILABLE with `ran: false`. Both the consumer and the A1 manual test write capability evidence only when `ran` is true, the account is still in the probed environment and the tested credential version is still current; a rotated credential's evidence comes from its own test. Rationale: a local decryption failure says nothing about the carrier and must not overwrite verified evidence. Early returns audited: exhausted attempts and missing account or version already carry no version (no evidence); vault not configured never claims (`canService`) and a key mismatch is the decrypt path above.

A2 allowed paths: `apps/api/src/carrier-accounts/{connect-claim.ts,connect-consumer.ts,connect-consumer.unit.spec.ts,connect-consumer.supertest.spec.ts}`, `probeOnce` in `carrier-probe.ts` and its use in `connection-test.service.ts` with `connection-test.unit.spec.ts` (D9.9), wiring in `carrier-accounts.module.ts`, `CarrierVault.ready` in `carrier-vault.ts`, the factory-based assertion in `carrier-accounts.service.unit.spec.ts`, the consumer override in the two supertests above, `apps/api/test-manifest/1630-carrier-connect-consumer.txt`, `prisma/schema.prisma` (CarrierTestRequest only), the migration above and the docs rows.

A2 verification, from `apps/api`:

```text
pnpm exec tsx --tsconfig tsconfig.json --test src/carrier-accounts/connect-consumer.unit.spec.ts src/carrier-accounts/carrier-accounts.service.unit.spec.ts src/carrier-accounts/connection-test.unit.spec.ts
```

- RED (2026-12-03): consumer without the claim-holder check and without the attempt cap → pass 4, fail 2 (lost claim wrote the outcome; exhausted request probed again). GREEN: pass 12, fail 0 across the three files.
- Round 1 (Codex, 2026-12-03): CHANGES_REQUIRED — P1 a credential the consumer could not decrypt still wrote TEMPORARILY_UNAVAILABLE evidence over verified capabilities (D9.4). Fixed by D9.9. RED (sources at `cce211d4`, new specs): pass 8, fail 3 (consumer decrypt failure wrote evidence; consumer evidence for a rotated credential; A1 manual test decrypt failure and rotation wrote evidence). GREEN: pass 15, fail 0 across the three files. Round 2: pending.
- Supertests (`connect-consumer.supertest.spec.ts`: connect opens for sandbox and stays closed for production, one probe and one outcome per command, scoped run leaves another shop's request queued, expired lease recovered) are written and type-checked but not run by the writer; the isolated gate runs them.

## Residual limitations

The GHN endpoint path and response shape are taken from public documentation and have not been exercised against a live sandbox; nothing is reachable until the base URLs are provisioned. When a token reaches more than 1,000 shops and the declared shop is not among the first 1,000 listed, the result is CARRIER_SHOP_UNVERIFIED rather than a verdict; GHN's `offset` is assumed to be a row offset until the sandbox confirms it. Connect opens per environment only once the vault key and GHN base URL are provisioned (A2 D9). A connect whose first automatic test failed transiently stays TESTING until the owner tests it again. Latency includes vault decryption.
