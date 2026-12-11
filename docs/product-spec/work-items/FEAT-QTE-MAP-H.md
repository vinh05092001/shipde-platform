# FEAT-QTE-MAP-H — Điểm gửi gần kho trên trang so sánh

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-QTE-MAP-H |
| Feature ID | FEAT-QTE-MAP (child H) |
| Status | READY_FOR_CODEX |
| Delivery order | 433 |
| Dependencies | FEAT-QTE-MAP, FEAT-QTE-MAP-E, FEAT-ADR-02 |
| Assigned author | Codex, direct operator assignment |
| Branch | feat/1211-qtemap-h |
| Base SHA | 658cb768437e99262cfe7eb81a7a719e05e40f7d |
| Difficulty | L2 |
| Reuse Decision | IN_REPO |
| Allowed paths | apps/web/src/features/quote-comparison/, apps/web/src/features/orders/source-order/api.ts, apps/web/src/proxy.ts, apps/web/src/tests/, apps/web/e2e/, this Work Item and its register row |
| Reviewer | Independent cross-family review pending |

## Business outcome

On SCR-QUOTE-01 the operator can locate a drop-off station from a selected shop account. DEC-002, the FEAT-QTE-MAP catalog entry, owner-approved design v3 and Task H govern the screen. Resolve warehouse codes through FEAT-ADR-02. The FEAT-QTE-MAP-E station read is account-scoped. A warehouse pin from FEAT-QTE-MAP-F is optional.

## Acceptance matrix

| ID | Scenario | Evidence |
|---|---|---|
| H1 | Select drop-off, load the account's stations, show carrier names, addresses and timestamp, handle empty, permission, refusal and retry | Decoder unit and mocked comparison journey |
| H2 | Sort by unrounded haversine km from a valid warehouse pin, otherwise preserve carrier order | Distance unit and list screenshots (1440/390 px), axe |
| H3 | Directions and optional click-to-load Vietnamese map use valid station coordinates only | Unit and browser interaction, production CSP |

## WHERE

- `apps/web/src/features/quote-comparison/QuoteResults.tsx:202` owns the station sidebar.
- `apps/web/src/features/carrier-address-mappings/carrier-address-mappings-api.ts:206` resolves carrier identifiers.
- `apps/web/src/proxy.ts:24` builds the production CSP.

## Verify & RED

From apps/web, `bun test ./src/tests/quote-stations.test.ts` failed on the missing station decoder. The station outage interaction timed out waiting for “Thử lại tra cứu” before the panel existed.

## Verification commands

- Root `bunx tsgo --noEmit -p apps/web` and web `bun run lint` passed.
- From apps/web, `bun test ./src/tests/quote-stations.test.ts ./src/tests/quote-route.test.ts ./src/tests/quote-comparison.test.ts ./src/tests/carrier-address-mappings.test.ts` passed all four files.
- Web `bun run test:interactions quote-comparison.interactions.spec.ts quote-station-map.interactions.spec.ts --workers=1` passed all 10 interactions. The suite checks axe, generates comparison-1440.png and comparison-390.png under test-results, and intercepts map requests.
- UI craft audit, secret scan and diff whitespace checks passed. Map configuration uses the public build variable `NEXT_PUBLIC_GOOGLE_MAPS_EMBED_KEY`. GHN and Google responses were mocked. Warehouses without a verified GHN district/ward get the GHN locator link.
