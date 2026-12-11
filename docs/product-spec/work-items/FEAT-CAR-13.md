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

- D8. Only J&T authentication rejection code `145003031` (JSON number or exact string) definitively rejects create or cancel in the current Vietnam fixtures. A bare HTTP 401 or 403, duplicate reference, unknown or malformed code, timeout, and any 5xx leave the command open for reconciliation. A connection probe can still report an HTTP authentication refusal.
- D9. A create reply with a valid `billCode` may omit `txlogisticId`. If present, the reference must be a nonblank string exactly equal to the reference sent. An invalid echo leaves the command outcome unknown and the waybill unset.
- D10. J&T supports trace by waybill only. Create reconciliation by client reference is unsupported and goes directly to manual. For cancel reconciliation, missing platform keys, an account or environment refusal, or missing tracking capability require manual action on the carrier portal. A temporary capability outage or inconclusive trace keeps the cancel open for another read. After a manual handoff, a new key cannot resend the unresolved cancel. A late carrier confirmation still settles it.
- D11. Create eligibility checks the selected carrier's configured environment before the draft claim, on retry, and when evaluating carrier-switch accounts. GHN and J&T may be configured for different environments.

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
| AC-CAR-13-08 | The recognized scalar rejection settles create or cancel. Malformed, duplicate, unexpected, timed-out and 5xx replies produce an unknown outcome after one send. | Unit, fake HTTP and command status |
| AC-CAR-13-09 | An absent or matching reference accepts the returned waybill. A different, null, blank or non-string echo leaves the waybill unset. | Unit, fake create response |
| AC-CAR-13-10 | Unsupported create and cancel lookups go to manual. A permanently refused trace sends no HTTP request. A temporary refusal allows another read. A second key cannot resend a cancel after handoff. | Unit, live create binding, cancel trace and request store |
| AC-CAR-13-11 | The live binding checks GHN and J&T against their own origins. A mismatch refuses the account before capability lookup and draft claim. The switch reports `ACCOUNT_NOT_USABLE`. | Unit, mixed-environment binding and shared create policy |

## Verify & RED

In apps/api, `bun test ./src/jt/jt-module.unit.spec.ts` failed on the inherited checkout because live create reported no J&T support. The disabled-mode case passed.

Against merge `1e1bdee0c`, the six D8–D11 regression cases in `jt-client.unit.spec.ts`, `jt-module.unit.spec.ts` and `shipment-cancel.flight.unit.spec.ts` failed. A malformed rejection settled a create, an empty echo attached a waybill, permanent refusals returned unknown, cancel reconciliation requested another retry, and a mismatched account reached the capability check. All six passed with the fix.

## Verification

| Check | Local result |
|---|---|
| `bun test` on the unit specs in jt, ghn, shipment-create, shipment-cancel, shipment-update, labels, carrier-switch and carrier-accounts | 197 passed across 33 files, including the D7 label-switch and D8–D11 regression cases |
| `bunx tsgo --noEmit -p tsconfig.json`, `bunx tsgo --noEmit -p tsconfig.spec.json`, `bunx oxlint` in apps/api | Passed |
| `python docs/product-spec/scripts/validate_docs.py`, strict FEAT-CAR-13 Work Item validation, `bun scripts/verify-formatting.ts`, `bun scripts/verify-contracts.ts` | Passed |
| `bun scripts/verify-secrets.ts` and `git -c safe.directory=* diff --check` | Zero findings in history and working tree. Whitespace check passed. |

Offline protocol fixtures establish the request bytes and local outcomes. J&T sandbox payloads, merchant grants and per-interface production approval require partner verification.

The inherited `carrier-accounts.service.unit.spec.ts` vault-provider lookup failed on the base because FEAT-CAR-10 moved the `CarrierVault` provider into `GhnModule`. The spec now reads the providers of both modules.

## Launch readiness decision (2026-12-11)

- Launch with GHN only (end-to-end verified on GHN staging through the ShipDe UI on 2026-12-11). Show GHTK, Viettel Post and J&T Express Vietnam as **Sắp ra mắt** in merchant setup and catalog discovery (`apps/web/src/features/carriers/carrier-launch.ts`). Each leaves that list only after a full run on the carrier's own sandbox: connect, live quote, create, label, cancel, tracking and status callback. An active catalog record does not establish that the ShipDe integration is live. Keep existing partner-provisioned accounts, backend controls, and shipment history unchanged.
- Before general availability, certify partner account onboarding and operation permissions, verify two-tier pickup/delivery/return addresses and the fee inquiry, and confirm the print request's client reference and PDF with Vietnam partner staging. A ShipDe-normalized label is not a J&T carrier document.
- Keep the signed callback and COD statement workflows out of the launch promise until the Vietnam partner contract, response fixtures, and bank reconciliation have been verified. Existing trace polling remains scoped to verified accounts.
