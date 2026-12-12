# FEAT-QTE-MAP-H2 — Cấu hình bản đồ và tra cứu bưu cục

## Control

| Field | Value |
|---|---|
| Work Item ID | FEAT-QTE-MAP-H2 |
| Feature ID | FEAT-QTE-MAP (child) |
| Status | READY_FOR_CODEX |
| Delivery order | 441 |
| Dependencies | FEAT-QTE-MAP-H; FEAT-CAR-ONB-G3 |
| Assigned author | Codex, direct H2 assignment |
| Branch | feat/1212-fx-maps-settings |
| Difficulty | L3 |
| Reuse Decision | IN_REPO |
| Allowed paths | Platform Settings API read and tests, GHN station service and module wiring, station panel and tests, OpenAPI and generated types, this Work Item and its register row |
| Reviewer | Independent cross-family review pending |

## Scope and acceptance

Base: `origin/main` at `eedbfa95bf20bbefb7363ac3d1947b5757e70cf3`. On SCR-QUOTE-01 (FEAT-QTE-MAP-H), read presentation config only when loading the station panel. `/me` is identity and permissions; leave that general bootstrap unchanged.

| ID | Expected behavior | Evidence |
|---|---|---|
| H2-01 | Active session required. Return only `maps_embed_key` and `station_lookup` in the normal data envelope, private/no-store without ETag. | Nest Supertest |
| H2-02 | Browser Embed key only from `PlatformSettingsRuntime.maps()`. Disabled, cleared or inaccessible key yields map-free station list; env fallback only through the runtime. No carrier credentials, vault values or server keys leave the API. Open Google only on button press. | Supertest, unit, mocked Playwright |
| H2-03 | API honors the station toggle after existing account scope checks and before any cache/provider read. Disabled gives 503 `STATION_LOOKUP_DISABLED` and the panel shows the GHN locator. Outage remains distinct. | Supertest, unit and mocked Playwright |
| H2-04 | A known-off flag skips address resolution and station reads in the browser; a concurrent switch-off is still handled from API 503. | Mocked comparison journey |

Only a browser-intended key belongs in the existing `google_maps_browser` setting or its server env fallback `GOOGLE_MAPS_BROWSER_KEY`. Restrict it to the Maps Embed API and approved HTTPS console origins before enabling `maps_embed`; this application does not verify restrictions in Google Cloud. See [Google's setup guide](https://developers.google.com/maps/documentation/embed/get-api-key). Explicit platform flags override `MAPS_EMBED` and `GHN_STATION_LOOKUP`; absent env flags are off. Roll out the API before the web client so the server guard is present; the web has no build-time key fallback. No change to admin writes, permissions, CSP, accounts or persistence schema.

## WHERE

- `apps/api/src/platform-settings/ui-config.controller.ts:14` — dedicated authenticated projection.
- `apps/api/src/ghn/carrier-stations.service.ts:56` — authoritative station flag check.
- `apps/web/src/features/quote-comparison/station-api.ts:75` — bounded config read then scoped lookup.

## Verify & RED

- `bun test src/platform-settings/ui-config.supertest.spec.ts` against the base station service returned 200 instead of 503 after disabling lookup.
- `bun run test:interactions quote-station-runtime.interactions.spec.ts --workers=1` against the base UI failed at the absent map button and disabled-state message, then passed with H2.

## Verification commands

- API (disposable session signer + stub Prisma and GHN): `bun test src/platform-settings/ui-config.supertest.spec.ts src/platform-settings/platform-settings.unit.spec.ts`
- Web: `bun test src/tests/quote-stations.test.ts` and `bun run test:interactions quote-comparison.interactions.spec.ts quote-station-map.interactions.spec.ts quote-station-runtime.interactions.spec.ts --workers=1`
- `bun run contract:generate && bun run contract:check`; API/web types, targeted lint/format and checked patch application.

No live provider or production credential or flag was used. Verify website/API restrictions and the flag values in an authorized staging rollout.
