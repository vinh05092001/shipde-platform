# FEAT-CAR-13 — J&T Express Vietnam live connector

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-CAR-13 |
| Feature ID | FEAT-CAR-13 |
| Status | READY_FOR_CODEX |
| Delivery order | 425 |
| Dependencies | FEAT-CAR-10 |
| Assigned author | Codex, operator-assigned local implementation |
| Difficulty | L4 |
| Reuse Decision | IN_REPO |
| Base SHA | a7098784f4416a0378c26308150b30c7d5ad5f1a |
| Branch | feat/feat-car-13-jt-live-connector-0912 |
| Allowed paths | apps/api/src/{jt,ghn,tracking-poll,carrier-accounts,shipment-create,shipment-cancel}, apps/api/test-manifest/879-jt-live.txt, packages/config/src, docs/product-spec/contracts/openapi.yaml, packages/contracts/src/openapi.ts, .env.example, infra/prod/README.md, this Work Item, delivery register, master catalog and traceability |

## Source requirements

DEC-002 ties shipment operations to the shop's carrier account. J&T production capabilities require partner confirmation for the account and environment. The operator supplied the December 9 Vietnam Open Platform research, sections 4–5, for the outbound protocol. [Baseline decisions](../docs/00-control/BASELINE-AND-DECISIONS.md), [J&T integration](../docs/05-api-integrations/JT-EXPRESS.md), [capability matrix](../docs/05-api-integrations/CARRIER-CAPABILITY-MATRIX.md), [Vietnam Open Platform](https://open.jtexpress.vn/).

## Decisions

- D1. In live mode, use the configured J&T HTTPS origin for its matching environment. Platform keys come from deployment secrets. The tenant's current encrypted credential supplies the branch-issued customer code and password. Existing partner provisioning and per-operation capability checks apply.
- D2. Compute the order business digest from the customer code, uppercase salted password hash and private key. Sign the exact UTF-8 JSON sent in the form. Both digests encode the raw MD5 bytes as Base64. Network requests have a deadline and reject redirects.
- D3. Create uses the command's stable reference, pickup warehouse, mapped destination, kilogram weight and integer VND. Cancel uses the original creation reference and the recorded cancellation reason. A duplicate creation reference, timeout or ambiguous answer requires reconciliation. J&T documents lookup by waybill only, so an unknown create without a waybill goes to manual reconciliation.
- D4. Poll by waybill after checking tracking capability. Preserve the scan code and instant for versioned status mapping. Confirm cancellation on an unambiguous latest 105 scan. Read-only reconciliation never resends a mutation.
- D5. Accept a validated PDF up to one MiB. A URL-only response or invalid document selects the existing normalized shipment label. The service never follows the print URL.
- D6. An explicit connection test for a provisioned account requests a sample fee. A valid answer records authentication and shop access. Missing platform keys return an enterprise-certification-pending explanation. Webhook activation and self-service onboarding require separate partner evidence.
- D7 (2026-12-09, Claude). J&T labels follow FEAT-CAR-10 D6. The SCR-LABEL-01 decoder accepts only `SHIPDE_NORMALIZED` until FEAT-LBL-01 Slice C. One switch, `CARRIER_LABEL_DOCUMENT_ACTIVE` in `apps/api/src/ghn/ghn.module.ts`, gates the live label document for GHN and J&T and defaults to `false`. While it is off, `carrierLabelGateway` binds `UnconfirmedLabelGateway`, so neither carrier is asked and the read returns the `SHIPDE_NORMALIZED` label. Switched on, the port dispatches by carrier: `printOrder` for J&T, the GHN print path otherwise. Only a reader holding `pii:unmask` can reach a carrier.

## WHERE

`apps/api/src/ghn/ghn.module.ts:1` binds the live ports. `apps/api/src/jt/jt-client.ts:1` signs the carrier request. `apps/api/src/tracking-poll/tracking-poll.module.ts:1` binds the tracking source.

## Acceptance matrix

| ID | Expected outcome | Evidence |
|---|---|---|
| AC-CAR-13-01 | Both signatures match a fixed independent fixture, including non-ASCII and form-reserved characters. | Unit, captured HTTP |
| AC-CAR-13-02 | Create and cancel send the booked data and original reference. Ambiguous responses produce UNKNOWN. | Unit, fake HTTP |
| AC-CAR-13-03 | Trace returns only matching waybill events and uses the latest scan to reconcile cancellation. | Unit, poll and cancel ports |
| AC-CAR-13-04 | PDF labels pass size and header checks. URL-only, oversized and malformed replies fall back. | Unit, label normalization |
| AC-CAR-13-05 | A signed fee inquiry tests the stored shop. Missing platform credentials refuse the call and explain pending certification. | Unit, probe and live module |
| AC-CAR-13-06 | Live dispatch respects environment, tenant credentials and capabilities. Disabled mode stays closed and provider errors omit secrets. | Unit, vault and module |
| AC-CAR-13-07 | While `CARRIER_LABEL_DOCUMENT_ACTIVE` is off, a live J&T print success never reaches clients: the label port is unconfirmed, J&T gets no `printOrder` call and the read returns `SHIPDE_NORMALIZED` without `carrier_document`. Switched on, the same path returns `CARRIER`. | Unit, live module and label read |

## Verify & RED

In apps/api, `bun test ./src/jt/jt-module.unit.spec.ts` failed on the inherited checkout because live create reported no J&T support. The disabled-mode case passed.

## Verification

Run the two J&T specs listed in the API manifest, the affected GHN and shipment regression specs, both API typechecks, API oxlint, document and Work Item validation, formatting, contract verification and the repository secret scan. Offline protocol fixtures establish the request bytes and local outcomes. J&T sandbox payloads, merchant grants and per-interface production approval require partner verification.

The inherited `carrier-accounts.service.unit.spec.ts` vault-provider lookup failed on the base because FEAT-CAR-10 moved the `CarrierVault` provider into `GhnModule`. The spec now reads the providers of both modules.
