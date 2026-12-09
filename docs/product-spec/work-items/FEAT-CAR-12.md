# FEAT-CAR-12 — Viettel Post live connector

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-CAR-12 |
| Feature ID | FEAT-CAR-12 |
| Status | READY_FOR_CODEX |
| Delivery order | 423 |
| Dependencies | FEAT-CAR-10, FEAT-CAR-04, FEAT-TRK-01 |
| Assigned author | Codex, operator-assigned local implementation |
| Difficulty | L4 |
| Reuse Decision | IN_REPO |
| Base SHA | a7098784f4416a0378c26308150b30c7d5ad5f1a |
| Branch | feat/feat-car-12-viettelpost-live-connector-0912 |
| Allowed paths | apps/api/src/{viettel-post,ghn,shipment-create,shipment-waybill-link,carrier-accounts,carrier-webhooks,tracking-poll}, apps/api/test-manifest, packages/config/src, packages/contracts/src, prisma, .env.example, infra/prod/README.md, OpenAPI, this Work Item, delivery register, master catalog and traceability |

## Source requirements

[DEC-002](../docs/00-control/BASELINE-AND-DECISIONS.md) requires the shop's own account for carrier actions. The [Viettel Post specification](../docs/05-api-integrations/VIETTELPOST.md) and [capability matrix](../docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md) require partner confirmation for production. The operator supplied December 9 partner-console research (§3 and §5) for the approved adapter work. [Viettel Post partner console](https://partner2.viettelpost.vn)

## Decisions

- D1. Use the shop's encrypted token directly. Bind its selected inventory ID to the account. The harmless inventory read proves authentication and access to that inventory. Shipment capabilities retain their account evidence checks.
- D2. Select the configured development or production origin. Use the booked parcel, mapped address IDs, the matching sender inventory and the first service returned by getPriceAll for that route (the create port supplies no selected service code). Reuse the stable create reference and send cancel type 4 once.
- D3. Exchange the expiring printing code at the environment's designated print host. Serve bounded, inspected PDF bytes or the existing normalized label.
- D4. Receive the provider's authenticated status notification. Only a matching account and order can supply reconciliation evidence. Missing or ambiguous observations leave the command unknown. The partner callback supplies its configured secret in `TOKEN`. Return HTTP 200 for applied deliveries and duplicates. If an identified Ship Dễ order is still being created, retain the scan for reconciliation and return a retryable 503 until its shipment is linked. Production webhook registration and account permissions need partner confirmation.

## WHERE

`apps/api/src/ghn/ghn.module.ts:102` binds the carrier ports for shipment operations and switches. `apps/api/src/carrier-accounts/connection-test.service.ts:105` scopes the account read for an explicit connection test.

## Acceptance matrix

| ID | Outcome | Evidence |
|---|---|---|
| AC-CAR-12-01 | Live create selects the account inventory, service and payment terms and returns a validated waybill. | Fake HTTP |
| AC-CAR-12-02 | Cancel uses UpdateOrder. Authentication, business refusal, timeouts and ambiguous responses are classified without credential exposure. | Fake HTTP |
| AC-CAR-12-03 | Only a validated PDF reaches the label service. HTML and broken documents use its fallback. | Fake HTTP |
| AC-CAR-12-04 | A harmless inventory read checks the selected store in the configured environment. | Fake HTTP and gateway wiring |
| AC-CAR-12-05 | Authenticated webhook status supplies account-scoped detail and positive reconciliation evidence. | Unit tests |
| AC-CAR-12-06 | Disabled and mock modes preserve existing behavior. Live dispatch preserves GHN and other carriers. | Nest module binding test |

## Verify & RED

Run `bun test ./src/viettel-post/viettel-module.unit.spec.ts` from apps/api. Baseline live create refuses VIETTEL_POST.

## Verification

| Check | Local result |
|---|---|
| RED, then GREEN on the live binding | The initial module spec failed on live create support. Live, mock and disabled binding cases now pass. |
| `bun test` for each new spec in `apps/api/test-manifest/878-viettel-post-live.txt` | 8 client, 4 dispatch and connection, and 2 status tests passed. Fake HTTP covers redirect handling, timeout, auth, provider and transport failures, store and service selection, print host isolation and PDF validation. |
| Repository migration history on in-memory PostgreSQL (PGlite) | Applied all 149 migrations. The suite claims a queued connect, decrypts its credential, rejects a foreign tenant, maps an authenticated scan and deduplicates redelivery. |
| Existing affected unit suites | 167 tests passed for GHN, shipment create/cancel, labels, switching, waybill links, tracking and webhooks. Four account suites passed all 26 tests, including the live connect case. |
| `bunx prisma generate`, config and contracts builds, API application/spec and web type checks | Passed. |
| `bun scripts/verify-contracts.ts --generate` and `bun scripts/verify-contracts.ts` | Generated types match the 295-path OpenAPI contract. |
| API `bunx oxlint`, `git diff --check`, documentation and strict Work Item validators, repository formatting and secret scans | Passed. |

The offline fixtures use the inventory and order fields described in the integration research. Partner sandbox verification remains outstanding for website-token order permissions, inventory payload, webhook identifiers and report formats. No live account or external order was used.
