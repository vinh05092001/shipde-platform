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
- D6 (2026-12-09, Claude, reviewer P1). The live GHN label document stays inactive. The merged SCR-LABEL-01 decoder accepts only `SHIPDE_NORMALIZED`, and FEAT-LBL-01 Slice C has not shipped the screen or its permission tests. `GHN_LABEL_DOCUMENT_ACTIVE` in `apps/api/src/ghn/ghn.module.ts` defaults to `false`. While it is off, every mode binds `UnconfirmedLabelGateway` to the label port, so GHN is never asked and the label read returns the `SHIPDE_NORMALIZED` label without a `carrier_document` key. The GHN token exchange and renderer (`ghn-label.ts`, `GhnLabelGateway`) stay in place for Slice C to switch on. A carrier document prints the recipient unmasked. The label read therefore picks a carrier target only for a reader holding `pii:unmask`. Any other reader with `shipment:print_handover` gets the masked normalized label. That read makes no account or capability lookup and no carrier call, whatever the switch.
- D7 (2026-12-09, Claude, reviewer P1). A GHN answer is a final rejection only when its `code_message` is on an allowlist of definitive business rejections in `ghn-client.ts`. Today the list holds `VALIDATION_ERROR`; sandbox evidence may add codes. Any other answer maps to an unknown outcome and goes to reconciliation by client reference. That includes a timeout or "processing" note in `message` under a 400 envelope, an unlisted or non-string code, and any 5xx. The adapter does not match timeout wording. A create therefore reaches `CREATE_FAILED`, and its `CREATE_NEW_DRAFT` next action, only after GHN definitively refused it. `CLIENT_NOT_OWNER_OF_SHOP` (authentication) and `ORDER_NOT_FOUND` (absence) keep their meanings.
- D8 (2026-12-09, Claude, reviewer P1). A create success counts only for this command's reference. If the reply echoes a `client_order_code` that differs from the one sent, including one of another type, the outcome is unknown and reconciliation reads the order by our reference. GHN's documented create reply has no echo. When the echo is absent, the `order_code` in the reply to this request stays the booked waybill, because the client already binds the reply to the request's shop and origin.
- D9 (2026-12-09, Claude, reviewer P1). An update succeeds only on a well-formed acknowledgement. Either GHN's documented `data: null` arrives, or a row for this waybill arrives with a boolean `result: true`. A row for this waybill with a boolean `result: false` is a rejection. Every other shape is unknown and is reconciled by reading the parcel back. That covers the string `"false"`, a missing result, another waybill, `true` and an empty array.
- D10 (2026-12-09, Claude, reviewer P1). The create lookup port gains `UNSUPPORTED` for a lookup this account can never make. The GHN lookup returns it when the account lacks `LOOKUP_BY_CLIENT_REF`, or when no matching account or environment exists (`CARRIER_UNSUPPORTED`). The decision table treats `UNSUPPORTED` like a missing lookup adapter: the step is `MANUAL` at once. The reconciler then sets `manual_reconciliation`, which the manual settlement route requires. A temporarily unavailable capability (`CARRIER_UNAVAILABLE`) still waits for the next tick. Other carriers never return `UNSUPPORTED`, so they keep their behavior.
- D11 (2026-12-09, Claude, reviewer P2). When the update reconciliation compares a `note`, it treats `null` and `""` as equal. A cleared note is stored as `null` and sent to GHN as `""`, so reading back `""` proves the change was applied.

- D12 (2026-12-09, review round 2). On create, an omitted `client_order_code` uses the D8 rule. A present echo must be a nonempty string equal to the command reference. Any other value, including JSON null, leaves the command open for lookup by its own reference.
- D13 (2026-12-09, review round 2). The shared create eligibility check compares the account environment with the GHN connector's configured environment before a claim. A mismatch returns 422 `CARRIER_UNSUPPORTED` with an environment-specific message and `CHOOSE_ANOTHER_ACCOUNT`. The carrier-switch plan reports the existing `ACCOUNT_NOT_USABLE` outcome for that account.
- D14 (2026-12-09, review round 2). GHN create and update lookups preserve an explicit `CARRIER_UNSUPPORTED` refusal as `UNSUPPORTED`. When the connector switches environments, a lookup for the prior environment goes directly to manual reconciliation. Transient lookups still wait.

### Follow-up

The GHN integration requires the selected service and returned fee components to be persisted. Neither `ShipmentCreateCommand` nor `Shipment` has storage for the selected `service_id` and itemized create fees. Add a migration for booking evidence and carry those values through successful settlement in a follow-up. The existing quoted and charged fee totals have separate meanings.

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
| AC-CAR-10-07 | While `GHN_LABEL_DOCUMENT_ACTIVE` is off, a live GHN print success never reaches clients: every mode binds the unconfirmed label gateway, GHN gets no call, and the read returns `SHIPDE_NORMALIZED` with no `carrier_document`. Switched on, the same path returns `CARRIER`. |
| AC-CAR-10-08 | A reader with `shipment:print_handover` but without `pii:unmask` gets the masked normalized label. The carrier gets no call, and the read makes no account or capability lookup, even with the switch on. |
| AC-CAR-10-09 | A GHN create reply that is not a listed definitive rejection never produces `CREATE_FAILED`: a 400 reply with a timeout only in `message`, an unlisted code or a 5xx stays `CREATE_OUTCOME_UNKNOWN` (D7). |
| AC-CAR-10-10 | A GHN create reply whose echoed `client_order_code` differs from the reference sent is unknown, never `SUCCEEDED`; a matching or absent echo keeps the waybill (D8). |
| AC-CAR-10-11 | A GHN update reply succeeds only as `data: null` or this waybill with boolean `result: true`; `result: "false"` and other shapes are unknown, and boolean `false` is rejected (D9). |
| AC-CAR-10-12 | A client-reference lookup that the account can never make returns `UNSUPPORTED`; reconciliation returns `MANUAL` at once, and the background action is MANUAL, with no carrier call (D10). |
| AC-CAR-10-13 | Update reconciliation treats a `null` note and a read-back `""` note as the same value (D11). |
| AC-CAR-10-14 | A valid waybill with an explicit null, empty or non-string reference echo yields `CREATE_OUTCOME_UNKNOWN` with no waybill attached. Matching and omitted echoes retain D8 behavior (D12). |
| AC-CAR-10-15 | A production connector refuses an active sandbox account before any draft or command write or carrier call. The switch plan reports `ACCOUNT_NOT_USABLE`. An eligible production account is `READY` (D13). |
| AC-CAR-10-16 | After switching to production, sandbox create and update lookups yield `UNSUPPORTED` and go to `MANUAL` without sending a request. The update reconciler sets `manual_reconciliation` and leaves the draft version intact. A transient failure still yields `WAIT` (D14). |

## Verify & RED

Run `bun test ./src/ghn/ghn-module.unit.spec.ts` in apps/api. The baseline live create binding refuses GHN.

D6: with `label.service.ts` at fac0d6794, the new masked-reader case in `label-carrier.unit.spec.ts` fails: the carrier was called. With the live label binding at fac0d6794, three `ghn-module.unit.spec.ts` cases fail: the live label port, AC-CAR-10-07 and AC-CAR-10-08. The fake GHN client records `label` calls, and each of these cases asserts zero calls.

D7 to D11: against f11e950de, six cases in `ghn-client.unit.spec.ts`, `shipment-create.unit.spec.ts` and `shipment-update-reconcile.unit.spec.ts` fail: the D7, D8, D9 and D10 GHN cases, the create decision table with `UNSUPPORTED`, and the D11 cleared-note case. They pass with the fix.

Against `9c823ce00`, the four D12–D14 cases in `ghn-client.unit.spec.ts` failed. A null echo produced `CREATED`, the create service reached the draft write, the switch eligibility check returned `READY`, and the update lookup returned `UNKNOWN`. All four passed after the fixes. Run `bun test -t 'D12|D13|D14' ./src/ghn/ghn-client.unit.spec.ts` from `apps/api`.

## Verification

| Check | Local result |
|---|---|
| D12–D14: `bun test` on every `*.unit.spec.ts` in GHN, shipment create/cancel/update, labels, carrier accounts and carrier switch | 175 passed across 31 files, including the four regression cases and persistence of the manual-update flag |
| `bunx tsgo --noEmit -p tsconfig.json` and `bunx tsgo --noEmit -p tsconfig.spec.json` in apps/api | Both passed |
| `bun test ./src/ghn/ghn-client.unit.spec.ts` and `bun test ./src/ghn/ghn-module.unit.spec.ts` in apps/api | 15 protocol and credential cases, 3 module cases passed |
| Existing create, cancel, update, label, carrier switch and connection unit specs | 45 passed across 8 files |
| Local headless Chrome with a synthetic self-contained carrier page | Produced an A5 PDF |
| D6: `bun test` of `ghn-module.unit.spec.ts` and `label-carrier.unit.spec.ts`, plus the ghn, labels, shipment-create and carrier-accounts unit specs in apps/api | 6 module and 8 carrier label cases passed; all 21 listed unit files passed |
| D6: `label.supertest`, `label-print.supertest` and `label-validity.supertest` against local PostgreSQL | 6, 5 and 1 passed |
| `python docs/product-spec/scripts/validate_docs.py`, strict Work Item validator, formatting, API oxlint, contract and secret scans | Passed |

Evidence covers documented GHN endpoints and offline fixtures. Live account permissions, provider payload variants, printable page assets and the two-level service lookup require sandbox verification before production rollout.
