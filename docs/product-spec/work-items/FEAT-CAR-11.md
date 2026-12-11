# FEAT-CAR-11 — GHTK live connector

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-CAR-11 |
| Feature ID | FEAT-CAR-11 |
| Status | READY_FOR_CODEX |
| Delivery order | 422 |
| Dependencies | FEAT-CAR-10 |
| Assigned author | Codex, operator-assigned local implementation |
| Difficulty | L4 |
| Reuse Decision | IN_REPO |
| Base SHA | a7098784f4416a0378c26308150b30c7d5ad5f1a |
| Branch | feat/feat-car-11-ghtk-live-connector-0912 |
| Allowed paths | apps/api/src/{ghtk,ghn,carrier-accounts,shipment-create,labels,tracking-poll}, apps/api/test-manifest, packages/config/src, .env.example, infra/prod/README.md, OpenAPI and generated contracts, this Work Item, delivery register, master catalog and traceability |

## Source requirements

DEC-002 scopes carrier credentials and operations to each shop. BR-AVL-02 governs availability and BR-IDEM-02 governs reconciliation. The [GHTK integration rules](../docs/05-api-integrations/GHTK.md) and operator research §§2 and 5 specify authentication, provider paths, address fields, units, duplicate evidence and cancellation states.

## Decisions

- D1. The origin selects sandbox or production. Send the shop token from its current credential version and the configured platform partner code only to that origin. Missing partner configuration refuses the operation locally.
- D2. Create uses the booked client reference, recipient, order's origin warehouse and integer VND amounts. The product represents the packed parcel because the order stores total packed weight and item quantities. Use mapped GHTK address names and the documented hamlet fallback.
- D3. Accept a duplicate only with a valid existing label. The capability matrix requires partner confirmation for lookup by client reference. With that account capability, reconcile create by matching the partner reference. Reconcile cancel by matching the waybill and a documented status. An inconclusive read keeps the outcome unknown.
- D4. The label port accepts a bounded binary PDF. The connection test verifies authentication alone. A transient probe preserves account state.
- D5. Select these operations in live mode. GHTK has no general shipment update endpoint.
- D6. GHTK follows the shared carrier safety rules that FEAT-CAR-10 rounds 2–3 and FEAT-CAR-13 put on main. Each rule goes through the shared code, not a GHTK-only path:
  - Label documents: the label port binds through `carrierLabelGateway`, which now takes GHTK. While `CARRIER_LABEL_DOCUMENT_ACTIVE` is false the port is unconfirmed and GHTK is never asked (`apps/api/src/ghn/ghn.module.ts:49`, `:63`, `:76`).
  - Definitive rejections: only a structured `error.code` in the `DEFINITIVE` allowlist settles a create or cancel as REJECTED. The list starts empty because a free-text `message` can carry a timeout; every other refusal reconciles. Sandbox evidence may add a code, never a pattern (`apps/api/src/ghtk/ghtk-client.ts:25`, `:250`).
  - Echoed reference: every `partner_id` echo in the reply (top level, `error` and `order`) must be a non-empty string equal to our client reference, or the create is UNKNOWN. A plain success with no echo keeps its label. An `ORDER_ID_EXIST` duplicate is ours only with at least one echo, all of them ours, and a valid label; an absent echo, a mismatch or a contradiction is UNKNOWN (`apps/api/src/ghtk/ghtk-client.ts:157`, `:162`; review 2f46).
  - Auth after sending: a bare HTTP 401/403 on a sent create or cancel is OUTCOME_UNKNOWN and reconciles, as J&T does. It never settles CREATE_FAILED or REJECTED. Only reads (probe, lookup, label) keep the auth rejection (`apps/api/src/ghtk/ghtk-client.ts:121`; review 2f46).
  - Strict acknowledgement: cancel succeeds only on HTTP 200 with a literal `success: true` (`apps/api/src/ghtk/ghtk-client.ts:178`). GHTK has no update endpoint, so the update port stays GHN-only and `supportsUpdate('GHTK')` is false.
  - Unsupported lookup: a read the account can never make (no LOOKUP_BY_CLIENT_REF capability, another carrier or environment) returns UNSUPPORTED, so the create reconciler goes to MANUAL instead of waiting (`apps/api/src/ghtk/ghtk-client.ts:198`, `:206`, `:214`, `:225`).
  - Tracking capability: the waybill read that reconciles a cancel opens credentials with `TRACKING_POLL` through the shared registry check. A denial is UNSUPPORTED with no carrier call; a temporary outage stays UNKNOWN (`apps/api/src/ghtk/ghtk-client.ts:193`, `apps/api/src/ghn/ghn-credentials.ts:15`; review 2f46).
  - Manual handoff: when the cancel gateway can no longer look a waybill up (for example `GHTK_CLIENT_SOURCE` removed after a timeout), reconciliation records MANUAL_REQUIRED for every carrier, not only J&T. GHN and Viettel Post become strictly safer: they used to return OUTCOME_UNKNOWN on every replay, and J&T is unchanged (`apps/api/src/shipment-cancel/shipment-cancel.service.ts:331`; review 2f46).
  - Environment and configuration before the claim: the create binding answers `environmentFor('GHTK')` with the GHTK origin's environment and `configurationIssue('GHTK')` with the missing partner code, and `createRefusal` checks both before the draft is claimed (`apps/api/src/ghn/ghn.module.ts:179`, `:191`; `apps/api/src/shipment-create/shipment-create-account.ts:109`, `:111`).

## WHERE

Repository entry points include the shipment and account bindings at `apps/api/src/ghn/ghn.module.ts:33` and the booked request builder at `apps/api/src/shipment-create/shipment-create-account.ts:142`.

## Acceptance matrix

| ID | Outcome | Evidence |
|---|---|---|
| AC-CAR-11-01 | Create sends pickup, recipient, stable reference, kg and COD. Duplicate with a label succeeds. | Unit, fake fetch |
| AC-CAR-11-02 | Cancel succeeds only on a strict acknowledgement; a free-text pickup refusal and other uncertain outcomes reconcile through status (D6). | Unit, fake fetch |
| AC-CAR-11-03 | Status checks identity before settling a create or cancel. | Unit, fake fetch |
| AC-CAR-11-04 | Only bounded PDF bytes reach the label port. | Unit, fake fetch |
| AC-CAR-11-05 | Connection testing uses the shop token and platform code and reports missing configuration. | Unit, fake fetch |
| AC-CAR-11-06 | Live bindings select by carrier, disabled mode refuses, and errors redact credentials. The label document stays off and GHTK's environment is checked before the claim (D6). | Nest module and unit |

## Verify & RED

Run `bun test ./src/ghn/ghn-module.unit.spec.ts` in apps/api. The baseline failed the GHTK live create assertion and passed the disabled and mock cases.

## Verification

| Check | Local result |
|---|---|
| `bun test ./src/ghtk/ghtk-client.unit.spec.ts` in apps/api | 10 passed with fake HTTP |
| Unit specs in ghn, ghtk, shipment-create, shipment-cancel, shipment-update, labels, carrier-accounts, carrier-switch and tracking-poll | 203 passed across 40 files |
| API `bunx tsgo --noEmit -p tsconfig.json`, `bunx tsgo --noEmit -p tsconfig.spec.json` and `bunx oxlint` | Passed |
| OpenAPI regeneration and drift check, strict Work Item validator, documentation validation and formatting | Passed |
| Secret scan and diff whitespace check | Passed |

The queued and manual GHTK account integration case runs in the existing Postgres Supertest manifest. Local verification had no database URL. Partner permissions, address coverage and real carrier responses require a staging account.

### D7 (2026-12-11) — Sandbox fee quote and two-tier booking

Wire live GHTK quote fan-out to the same account vault and QUOTE evidence gate as other carrier reads. Use the effective GHTK province and ward names on both sides, omitting only districts absent from that side's confirmed codes. Create maps the order's tenant-scoped pickup warehouse and recipient in the claim snapshot, including retries. Missing pickup evidence stops before a send. Quote the documented freight and declared-value charges in integer VND as the existing GHTK standard catalog option; do not infer ETA, VAT, COD surcharge, or ambiguous extra charges. Keep the native label document flag and the owner connect UI unchanged. Confirm carrier totals, route naming and permissions with a real staging account before enabling production.
