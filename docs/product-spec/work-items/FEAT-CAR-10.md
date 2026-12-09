# FEAT-CAR-10 — GHN live connector

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-CAR-10 |
| Feature ID | FEAT-CAR-10 |
| Status | READY_FOR_CODEX |
| Delivery order | 420 |
| Dependencies | FEAT-CAR-02, FEAT-CAR-04, FEAT-CAR-06 |
| Assigned author | Codex, operator-assigned local implementation |
| Difficulty | L4 |
| Reuse Decision | IN_REPO |
| Base SHA | 88ebccc076045a92853bf12cb486f1e45cfb5fca |
| Branch | feat/feat-car-10-ghn-live-connector-0912 |
| Allowed paths | apps/api/src/{ghn,shipment-create,shipment-cancel,shipment-update,labels,carrier-switch,carrier-accounts}, apps/api/test-manifest, apps/api/package.json, bun.lock, packages/config/src, .env.example, infra/prod/README.md, this Work Item, delivery register, master catalog and traceability |

## Source requirements

[DEC-002](../docs/00-control/BASELINE-AND-DECISIONS.md) scopes carrier actions to the shop's account. [GHN integration](../docs/05-api-integrations/GHN.md) and the [capability matrix](../docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md) govern the adapter. [Official GHN documentation](https://developer.ghn.vn/en/docs/getting-started/overview) and the operator's December 9 research supply endpoint and environment evidence.

## Decisions

- Connect persists the selected ShopId as `external_account_ref`. The connection test lists token-accessible shops and verifies the selected ID. A shop listing grants authentication and shop access only.
- The configured GHN origin selects sandbox or production. Every command requires the matching active tenant account and current encrypted credential version. Shipment mutations also require the ACTION profile.
- Create looks up the pickup district for the selected shop, requests available services for the destination and sends the returned service ID for the booked weight class. It uses the booked parcel, mapped recipient, stable command reference and restrictive inspection option. The serviceability and client-reference reads use their own registry entries. The create port does not require a fee quote.
- A transport or ambiguous carrier answer keeps the command outcome unknown. Reconciliation reads the matching order and requires affirmative evidence before settling it. COD edits require an OTP outside this port.
- Exchange the short-lived print token on the server. The renderer uses the repository's approved Playwright Core 1.65.1 (Apache-2.0) with sandboxed Google Chrome to convert self-contained HTML to PDF. The existing label endpoint serves its normalized fallback when the carrier document needs unavailable resources.

## WHERE

`apps/api/src/shipment-create/carrier-create-gateway.ts:10` defines the create port. The cancel, label and update modules and the switch workflow consume the same live-mode policy.

## Acceptance matrix

| ID | Outcome |
|---|---|
| AC-CAR-10-01 | Live GHN create sends the mapped order once and reconciles by client reference. |
| AC-CAR-10-02 | Cancel checks the per-order result and reconciles using the waybill status. |
| AC-CAR-10-03 | Label token exchange produces a bounded carrier document or the existing fallback. |
| AC-CAR-10-04 | Update sends only supported changed fields and reads back reported parcel content. |
| AC-CAR-10-05 | Shop discovery verifies the stored shop with its token in the configured environment. |
| AC-CAR-10-06 | Disabled mode and other carriers retain unconfirmed behavior. Transient failures and invalid answers preserve uncertainty and redact credentials. |

## Verify & RED

Run `bun test ./src/ghn/ghn-module.unit.spec.ts` in apps/api. The baseline live create binding refuses GHN.

## Verification

| Check | Local result |
|---|---|
| `bunx tsgo --noEmit -p tsconfig.json` and `bunx tsgo --noEmit -p tsconfig.spec.json` in apps/api | Both passed |
| `bun test ./src/ghn/ghn-client.unit.spec.ts` and `bun test ./src/ghn/ghn-module.unit.spec.ts` in apps/api | 15 protocol and credential cases, 3 module cases passed |
| Existing create, cancel, update, label, carrier switch and connection unit specs | 45 passed across 8 files |
| Local headless Chrome with a synthetic self-contained carrier page | Produced an A5 PDF |
| `python docs/product-spec/scripts/validate_docs.py`, strict Work Item validator, formatting, API oxlint, contract and secret scans | Passed |

Evidence covers documented GHN endpoints and offline fixtures. Live account permissions, provider payload variants, printable page assets and the two-level service lookup require sandbox verification before production rollout.
