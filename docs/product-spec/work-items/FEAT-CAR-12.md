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
| Allowed paths | apps/api/src/{viettel-post,ghn,jt (module spec only),shipment-create,shipment-waybill-link,carrier-accounts,carrier-webhooks,tracking-poll}, apps/api/test-manifest, packages/config/src, packages/contracts/src, prisma, .env.example, infra/prod/README.md, OpenAPI, this Work Item, delivery register, master catalog and traceability |

## Source requirements

[DEC-002](../docs/00-control/BASELINE-AND-DECISIONS.md) requires the shop's own account for carrier actions. The [Viettel Post specification](../docs/05-api-integrations/VIETTELPOST.md) and [capability matrix](../docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md) require partner confirmation for production. The operator supplied December 9 partner-console research (§3 and §5) for the approved adapter work. [Viettel Post partner console](https://partner2.viettelpost.vn)

## Decisions

- D1. Use the shop's encrypted token directly. Bind its selected inventory ID to the account. The harmless inventory read proves authentication and access to that inventory. Shipment capabilities retain their account evidence checks.
- D2. Select the configured development or production origin. Use the booked parcel, mapped address IDs, the matching sender inventory and the first service returned by getPriceAll for that route (the create port supplies no selected service code). Reuse the stable create reference and send cancel type 4 once.
- D3. Exchange the expiring printing code at the environment's designated print host. Serve bounded, inspected PDF bytes or the existing normalized label. D9 keeps this document off until the shared label switch is turned on.
- D4. Receive the provider's authenticated status notification. Only a matching account and order can supply reconciliation evidence. Missing or ambiguous observations leave the command unknown. The partner callback supplies its configured secret in `TOKEN`. Return HTTP 200 for applied deliveries and duplicates. If an identified Ship Dễ order is still being created, retain the scan for reconciliation and return a retryable 503 until its shipment is linked. Production webhook registration and account permissions need partner confirmation.

- Sandbox V3 (2026-12-11). Quotes resolve both ends through the effective VTP province/ward mappings; no legacy or canonical-ID fallback. Use getPriceAll for discovery and getPrice for the payable total, not the surcharge-exclusive discovery price. Keep production quote dispatch off until partner evidence confirms the two-tier request/reply. Create sends explicit null districts for mapped V3 shipments with a V3 selected inventory; no pickup appointment is inferred. Keep the production document switch off and preserve ambiguous-create reconciliation.

The decisions below (2026-12-09, Claude) port the shared carrier safety rules of [FEAT-CAR-10](FEAT-CAR-10.md) D6–D14 and [FEAT-CAR-13](FEAT-CAR-13.md) D7–D11 to Viettel Post after the merge with main.

- D5 (FEAT-CAR-10 D7). Only allowlisted definitive rejections release a booking. Once createOrder or UpdateOrder has been sent, a VTP refusal is final only when its `message` is on the `DEFINITIVE` allowlist in `apps/api/src/viettel-post/viettel-client.ts:24`. VTP replies carry no machine-readable error code and no sandbox evidence names a definitive one, so the list starts empty and sandbox evidence may extend it. Any other refusal goes to reconciliation as an unknown outcome (`settled`, `viettel-client.ts:38`, used at `:225` and `:251`). A refusal of the inventory or price read before createOrder is final, because nothing was sent that could book a parcel; D11 covers the other pre-send failures. An HTTP or envelope 401/403 stays an authentication rejection, as for GHN.
- D6 (FEAT-CAR-10 D8 and D12). A mismatched echo of our order reference means UNKNOWN. If the createOrder reply includes `ORDER_REFERENCE`, it must be a nonempty string equal to the reference sent. Otherwise the outcome is unknown and no waybill is attached. A waybill equal to our own reference is not a waybill. An absent echo keeps the waybill of this request (`viettel-client.ts:229`). D12 makes the own-reference check case-insensitive.
- D7 (FEAT-CAR-10 D9). Cancel needs a strict acknowledgement: an explicit `data: null`, or an object whose `ORDER_NUMBER` is this waybill. `true`, an array, another waybill or a missing `data` is unknown and is reconciled (`viettel-client.ts:252`). Viettel Post has no update adapter: `CARRIER_UPDATE_GATEWAY` stays GHN only, so a VTP update is refused as unsupported before any carrier call.
- D8 (FEAT-CAR-10 D10 and D14, FEAT-CAR-13 D10). An unsupported lookup goes to MANUAL. Create and cancel lookups return `UNSUPPORTED` for another environment or carrier (`apps/api/src/viettel-post/viettel-status.ts:109` and `:133`). Without positive evidence, they also return it when the account is no longer active in this environment or its `STATUS_WEBHOOK` capability is refused (`viettel-status.ts:84`). D15 checks this first for a cancel lookup. The create decision table then returns `MANUAL` at once, and a cancel becomes `MANUAL_REQUIRED`. A temporary capability outage and a missing or conflicting scan stay `UNKNOWN` and wait.
- D9 (FEAT-CAR-10 D6, FEAT-CAR-13 D7). Label documents are gated by `CARRIER_LABEL_DOCUMENT_ACTIVE` (`false`, `apps/api/src/ghn/ghn.module.ts:52`). The label port is bound through `carrierLabelGateway` (`ghn.module.ts:63`), which now also dispatches Viettel Post when the switch is on (`ghn.module.ts:263`). While it is off, Viettel Post is never asked and the read serves the `SHIPDE_NORMALIZED` label.
- D10 (FEAT-CAR-10 D13, FEAT-CAR-13 D11). Before the draft claim, the shared create eligibility check calls `environmentFor` and `configurationIssue`. For Viettel Post, `environmentFor` returns the VTP connector's own environment (`ghn.module.ts:202`), so a sandbox account under a production origin is refused with `CARRIER_UNSUPPORTED` before any write or call. The VTP origin is validated at startup, so `configurationIssue` reports nothing for it.
- D11 (2026-12-09, review round 2). Before createOrder is sent, nothing can have been booked. A refusal of the inventory or price read stays final. Any other failure of those reads, including an outage, rate limit, timeout, network error or malformed answer, is `NOT_SENT` with `CARRIER_UNAVAILABLE`, so the shop can retry. Only after the createOrder request may have left is a failure an unknown outcome (`preSend` and the `sent` flag, `viettel-client.ts:32`, `:205` and `:238`).
- D12 (2026-12-09, review round 2). Shipment storage uppercases waybills, so our own reference in any letter case is never a waybill (`isOwnReference`, `viettel-client.ts:35`). A create reply naming it is unknown (`:234`). A webhook scan whose waybill is the reference stores no reference (`viettel-status.ts:191`), and a lookup that finds it stays `UNKNOWN` (`:119`).
- D13 (2026-12-09, review round 2). Projecting a webhook scan onto a shipment uses the shared intake helpers `applyCarrierScans` and `advanceShipmentStatus` (`viettel-status.ts:39`). In the same transaction they advance `current_status` and set `delivered_at`, as the shared webhook processor does, so a delivered Viettel Post shipment reaches the COD ledger.
- D14 (2026-12-09, review round 2). A waybill that any scan ties to a different reference confirms neither command. The lookup stays `UNKNOWN` (`viettel-status.ts:120`).
- D15 (2026-12-09, review round 2). The cancel lookup checks the account and `STATUS_WEBHOOK` capability before reading scans (`viettel-status.ts:134`). Once the lookup is permanently unavailable, it returns `UNSUPPORTED` even when earlier scans exist, and the cancel becomes `MANUAL_REQUIRED`.

## WHERE

`apps/api/src/ghn/ghn.module.ts:112` binds the carrier ports for shipment operations and switches. `apps/api/src/carrier-accounts/connection-test.service.ts:111` scopes the account read for an explicit connection test.

## Acceptance matrix

| ID | Outcome | Evidence |
|---|---|---|
| AC-CAR-12-01 | Live create selects the account inventory, service and payment terms and returns a validated waybill. | Fake HTTP |
| AC-CAR-12-02 | Cancel uses UpdateOrder. Authentication, business refusal, timeouts and ambiguous responses are classified without credential exposure. | Fake HTTP |
| AC-CAR-12-03 | Only a validated PDF reaches the label service. HTML and broken documents use its fallback. | Fake HTTP |
| AC-CAR-12-04 | A harmless inventory read checks the selected store in the configured environment. | Fake HTTP and gateway wiring |
| AC-CAR-12-05 | Authenticated webhook status supplies account-scoped detail and positive reconciliation evidence. | Unit tests |
| AC-CAR-12-06 | Disabled and mock modes preserve existing behavior. Live dispatch preserves GHN and other carriers. | Nest module binding test |
| AC-CAR-12-07 | After createOrder or UpdateOrder is sent, an unlisted refusal is unknown, never `CREATE_FAILED` or a rejected cancel. A refusal before createOrder stays final (D5). | Fake HTTP |
| AC-CAR-12-08 | A createOrder reply whose `ORDER_REFERENCE` is not the reference sent, or whose waybill is our reference, is unknown with no waybill. A matching or absent echo keeps the waybill (D6). | Fake HTTP |
| AC-CAR-12-09 | Cancel succeeds only on `data: null` or this waybill's row; `true`, arrays, other waybills and a missing `data` are unknown (D7). | Fake HTTP |
| AC-CAR-12-10 | Without evidence, a lookup for another environment, an inactive account or a refused status webhook is `UNSUPPORTED`; a temporary outage is `UNKNOWN` (D8). | Unit tests |
| AC-CAR-12-11 | With the label switch off, the live label port is the unconfirmed gateway; switched on, it dispatches Viettel Post to its client (D9). | Nest module binding test |
| AC-CAR-12-12 | The live create port reports the Viettel Post connector's environment and no configuration issue (D10). | Nest module binding test |
| AC-CAR-12-13 | An outage, rate limit, timeout or malformed inventory or price answer before createOrder is `NOT_SENT`; a failure after createOrder may have left is unknown (D11). | Fake HTTP |
| AC-CAR-12-14 | Our reference in any letter case is never accepted as a waybill, from a create reply or a webhook lookup (D12). | Fake HTTP and unit tests |
| AC-CAR-12-15 | A webhook scan for an existing shipment advances `current_status` and sets `delivered_at` in its transaction (D13). | PGlite unit test |
| AC-CAR-12-16 | A waybill scanned under two references is `UNKNOWN` for both lookups; a refused status webhook makes a cancel lookup `UNSUPPORTED` despite earlier scans (D14, D15). | Unit tests |
| AC-CAR-12-17 | Over HTTP, through the raw-body reader and controller, account A's token on account B's route is 401 and B receives no writes. | Supertest against PostgreSQL |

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
| D5–D10 port after the main merge: the three VTP specs in `878-viettel-post-live.txt` | 10 client, 5 module and 3 status tests passed, including the new D5–D10 cases |
| Review 1276 (D11–D15, cross-tenant HTTP) | The new client and status cases failed before their fixes and pass after them: 12 client, 7 status and 5 module tests. `webhook-processing.supertest` failed at module construction and now passes. The new cross-tenant Supertest passes and fails when the token comparison is disabled |

The offline fixtures use the inventory and order fields described in the integration research. Partner sandbox verification remains outstanding for website-token order permissions, inventory payload, webhook identifiers and report formats. No live account or external order was used.
