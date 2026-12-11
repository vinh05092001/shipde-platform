# FEAT-QTE-MAP — So sánh vận chuyển theo tuyến

## Control — Slice A

| Field | Value |
|---|---|
| Work Item ID | FEAT-QTE-MAP |
| Status | READY_FOR_CODEX |
| Assigned author | Codex, operator-assigned web slice |
| Branch | feat/1211-qtemap-a |
| Difficulty | L3 |
| Reuse Decision | IN_REPO |
| Allowed paths | Quote routes, quote consumer modules, web tests, this work item and delivery register |

## Slice A — So sánh vận chuyển

Owner-approved v3, checkout 1211-qtemap-a, base b3fd125114f8979e735eb02c97d1513dcb9c4743. The parent planning record follows below.

| AC | Observable outcome | Evidence |
|---|---|---|
| A1 | Warehouse, destination ward and parcel survive legacy entry and browser navigation. Changed inputs mark old answers stale and lock use. | Unit, interaction |
| A2 | Three recommendation slots use server badges. Filters and account/service rows show sourced fee, VAT, ETA and handoff evidence, with explicit unknowns and accessible detail. | Unit, interaction |
| A3 | Loading, empty, refusal, failure and partial success remain distinct. Account retry preserves other accounts and invalidates cohort badges. | Unit, interaction |
| A4 | Selecting drop-off reveals the carrier locator. Dùng opens draft creation with the selected account, service and handoff. | Interaction |

## Verify & RED

bun test apps/web/src/tests/quote-route.test.ts

Slice A uses the existing comparison POST and sends `account_ids` only for a targeted retry. Handoff verdicts and the scoped reliability report match the parallel B and C wire shapes. Without a carrier receipt or normalization timestamp, the page withholds the fee and ETA. The local comparison never submits a booking.

The receiving draft page consumes lowercase `any`, `pickup` and `dropoff`. An incoming `draft_id` links to that draft. Standalone comparison links to the existing manual order creation entry with the same selection parameters. Continuing that selection through a new order belongs to the receiving flow.

The initial route unit test failed on the absent route model. The Chromium journey failed at the missing unified compare button. Verification covers the mock carrier response, URL round trip, expiry and missing evidence rules, scoped retry, keyboard accessibility, and desktop/mobile screenshots. Live account behavior requires independent integration verification.

Local evidence for the web slice

- `bunx tsgo --noEmit -p apps/web` and `bun run lint` in `apps/web` passed.
- In `apps/web`, `bun test src/tests/quote-route.test.ts src/tests/quote-comparison.test.ts src/tests/live-quotes.test.ts src/tests/page-permission-gates.test.tsx src/tests/recommendation-breakdown.test.ts src/tests/routing-decision.test.ts` passed 59 tests.
- In `apps/web`, `bun ./node_modules/@playwright/test/cli.js test -c playwright.interactions.config.ts 'quote-comparison.interactions|live-quotes.interactions' --workers=1` passed 9 Chromium interactions. Axe passed for the styled 390 px and 1440 px journeys. Both widths produced screenshots in the local Playwright output.
- The UI and VND audit, strict Work Item validator and staged whitespace check passed. The local diff exceeds the approximate 400-line target with the retained parent, comparison panel and decoder split, and replaced interaction suites. Every touched TypeScript file is under 300 lines.

## Parent specification

# FEAT-QTE-MAP — So sánh nhà vận chuyển theo tuyến + bản đồ

## Control

| Field | Value |
|---|---|
| Work Item ID | `FEAT-QTE-MAP` |
| Feature ID | Proposed `FEAT-QTE-MAP`, extending `FEAT-SEL-01` / `SCR-QUOTE-01`; catalog entry pending |
| Status | `BACKLOG` (planning only; not ready for author) |
| Delivery order | S03 Orders, addresses and quotes; owner/planner to assign register order |
| Dependencies | Address normalization/mapping (ADR-01/02), eligibility and recovery (AVL-01/02), live/normalized quotes and selection evidence (QTE-01/02/03), selection (SEL-01/02/03), scoped performance (DASH-02); provider/data dependencies below |
| Assigned author | Proposed `GEMINI` for implementation; operator assigns each slice |
| Difficulty | `L3` |
| Risk | `HIGH`: unsupported pickup claims, incorrect comparisons, disclosure of buyer location, unlicensed data, unverified carrier coverage |
| Reuse Decision | `IN_REPO` for A/B; C proposes EXTERNAL_OSS [MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/guides/mapbox-migration-guide/), SPDX BSD-3-Clause; exact version, worker CSP and attribution reviewed/pinned in C before installation |
| Allowed paths | This planning handoff: this Markdown file only. Proposed implementation path boundaries in the slice plan; freeze each child allowlist before assignment. |
| Reviewer | Codex, fresh cross-family review of exact implementation head |
| Branch | None; planning from `1c5de2f29431ee870fae8c5aa46f10495d1281b4` on `origin/main` |
| Pull Request | None |

## Business outcome

Before sending a parcel from the seller's pickup location A to the buyer's ward B, a shop operator can see which connected carrier accounts can serve this exact request, what each actually quoted, and which verified drop-off location is nearest when door pickup is unavailable or beyond the configured threshold. “Bản đồ” explains where things are, not how a driver will travel. The same decision must be possible without the map.

## Source references

| Authority | Rule to preserve |
|---|---|
| [Baseline DEC-006](../docs/00-control/BASELINE-AND-DECISIONS.md), [catalog](../docs/01-product/MASTER-FEATURE-CATALOG.md) | Operator choice remains explicit; distinguish AVL-01/02, QTE-01/02/03, SEL-01/02/03 and DASH-02. |
| [BR-AVL-01–03, BR-QTE-01–03, BR-SEL-01–03](../docs/02-business/BUSINESS-RULES-DECISION-TABLES.md) | Exact-input evidence; error ≠ unsupported; expiry/refresh; total payable cost; explain scores; history requires evidence and cannot create eligibility. |
| [UC-SHIP-01/02](../docs/02-business/USE-CASES.md), [SCR-QUOTE-01, SCR-SHIP-01](../docs/03-ux/SCREEN-SPECIFICATIONS.md), [RBAC matrix](../docs/02-business/RBAC-APPROVAL-MATRIX.md) | Quote before create; preserve existing draft/manual recovery and actor scope. |
| [ADR-01](FEAT-ADR-01.md), [ADR-02](FEAT-ADR-02.md), [AVL-01](FEAT-AVL-01.md), [AVL-02](FEAT-AVL-02.md) | Versioned canonical province/ward, nullable legacy district, separate carrier mappings, distinct unknown states. |
| [QTE-01](FEAT-QTE-01.md), [QTE-02](FEAT-QTE-02.md), [QTE-03](FEAT-QTE-03.md), [SEL-01](FEAT-SEL-01.md), [SEL-02](FEAT-SEL-02.md), [SEL-03](FEAT-SEL-03.md), [DASH-02](FEAT-DASH-02.md) | One quote fan-out; normalized costs; immutable selection evidence; deterministic ranking and scoped history. |

## Preconditions and dependencies

- At reviewed HEAD, `POST /api/v1/shipping-options/comparison` runs the live quote fan-out and `compareQuotes`; the legacy comparison history is still explicitly unavailable there even though the DASH-02 report exists. Extend via a separate projection; do not reinterpret old history fields or mutate SEL-03. The serviceability module binds `UnconnectedProbe` at this HEAD; use confirmed carrier evidence where available and leave unsupported dimensions unknown, rather than calling two fan-outs or promoting the stub.
- Quote addresses already accept `district_code: null`; use the existing `Kiểm tra địa chỉ`/confirmation flow and canonical reference version. Do not turn carrier district IDs into canonical codes or infer support from geographic proximity. The quote panel, performance panel and shipment draft create action exist; the proposed route block is a new pre-create step, not a claim that a quote step already exists in `CreateSection`.
- A/B use current Next.js, repo shadcn/Radix primitives and Ship Dễ tokens. Tremor is not required or present in `apps/web/package.json` at this SHA; no chart dependency or new dashboard shell is needed.

## Owner-delegated decisions (2026-12-11)

Owner said "tự quyết định"; the safer option was taken for each marker:
1. **Fallback meaning.** "Không lấy tận nơi" is never inferred. The station fallback shows each carrier's nearest eligible station by straight-line (Haversine) distance from the seller's warehouse, labelled "khoảng cách đường chim bay". The Owner-editable pickup radius is unset by default (shows "Chưa cấu hình"). It is bounded 1–50 km, audited, and only company-operated stations returned by the carrier API qualify.
2. **Reliability.** Shown only with ≥30 settled shipments for that carrier in the shop's scope over the last 30 Vietnam calendar days. Otherwise "Chưa đủ dữ liệu". It is shop-level, not lane-level, in V1.
3. **GHN stations.** Read live with the shop's own connected GHN account (token + ShopId), cached server-side per account for 24h. There is no nationwide bulk import, and nothing is published beyond the requesting shop.
4. **Map.** MapLibre GL with OSM attribution. Staging/preview uses the OpenFreeMap public instance behind a feature flag; production stays off until self-hosted tiles exist (infra item). The buyer is plotted at ward level only, from an offline ward-centroid gazetteer. There is no external geocoding and no buyer data leaves ShipDe. A point without a credible centroid is not drawn.
5. **Real carrier numbers only (owner, 2026-12-11).** Every price, fee line, VAT flag, ETA or leadtime, pickup shift, coverage verdict, station name, address and lat/lng comes from the carrier API response for that shop's account and that exact route and parcel. Each value is stored with source (carrier, endpoint, account, environment) and fetched_at. Without an API value the UI shows "Chưa có dữ liệu" or the carrier's locator link. Published tariffs, estimates and demo numbers are never shown. Carrier refusals are shown verbatim, e.g. GHN "Cân nặng không hợp lệ".
6. **GHN station API needs GHN-side permission.** Staging returned 422 SECURITY_CHECK_FAILED on 2026-12-11. The owner must ask GHN to enable station lookup (no captcha workaround). Until then, the station panel shows the error state and a link to the GHN locator.

## Ambiguity and clarification markers (resolved above)

- [NEEDS CLARIFICATION] Operator: approve the proposed fallback meaning (the seller's configured straight-line distance to an eligible drop-off point, not a carrier pickup promise); confirm permitted Owner-edit bounds and whether company-operated stations only qualify. Proposed config unset by default; no universal N.
- [NEEDS CLARIFICATION] Operator: approve 30 settled shipments over 30 Vietnam calendar days and whether shop/authorized-scope history (not historical A→B performance) satisfies V1. Lane-specific rates require a separate approved cohort, canonical lane keys, sample and retention rules.
- [NEEDS CLARIFICATION] Operator/provider: confirm GHN automation entitlement and publishable dataset scope, legacy district enumeration including current mappings, parcel drop-off capability evidence, and allowed refresh/retention. If no approved feed/export, B may use synthetic tests but cannot ship as live or label a sample as nationwide.
- [NEEDS CLARIFICATION] Operator: approve basemap hosting and geographic accuracy/borders for Vietnam, city/ward centroid source rights and any optional third-party address processing. No paid subscription, production credentials, CAPTCHA workaround, or transfer of buyer data is authorized by this spec.
- Resolve each applicable marker before assigning that child Work Item; otherwise block it with evidence. Do not change the delivery register to `READY_FOR_AUTHOR` from this draft.

## Author boundary / scope

Read-only comparison and station lookup; an explicitly authorized, versioned settings save is the only shop write proposed. Existing quote selection, immutable QTE-03 snapshot, auto-routing, booking, carrier retry/reconciliation, billing, COD account entries and actual settlement stay unchanged. No pickups ordered, no auto-switch to drop-off, no ETA from map distance, no new public map/share URL, no nationwide carrier/feed promise and no paid routing.

## Business rules and edge cases

**D1 — One exact route, grouped by carrier.** Comparison inputs are confirmed A/B (canonical version, province and ward; district only if applicable), parcel weight, optional all-or-none dimensions, declared value, COD, and optional scoped accounts/services. Run one bounded reuse of QTE-01 (current maximum 25 accounts; explicit truncation), normalize QTE-02 once. Show carrier groups with account alias and service subrows; never combine one account's fee and another account's SLA or pickup. Explicit endpoint-specific positives/negatives only; a lane-level quote or broad carrier catalog flag does not prove both pickup and recipient door delivery. Distinguish not connected (only if visible via catalog), not eligible, timed out/auth/provider failure, and missing evidence. Preserve valid partial answers. Changes to A/B, confirmation version, parcel or account/service filters invalidate old options and dependent map overlay; ignore out-of-order results. Refresh before selection if expired; no comparison-side writes.

| Per-carrier criterion | Evidence/display |
|---|---|
| Lấy tận nơi | `YES / NO / OUTSIDE_RADIUS / UNKNOWN`: exact provider pickup capability/window wins; explicit refusal is NO unless provider explicitly reports its own outside-radius reason. With no provider pickup answer and a valid local design threshold plus verified nearest point beyond N, show “Ngoài bán kính cài đặt; hãng chưa xác nhận lấy tận nơi”; never imply denial. Inside N alone is not YES. Show nearest alternative for NO/outside; with unknown, an available station is labeled reference only. |
| Giao tới phường/xã | `YES / NO / REMOTE / UNKNOWN`: dedicated exact-destination evidence. REMOTE means delivery confirmed with explicit destination remote classification; surcharge may be unknown. If quote has a combined remote surcharge, show it in fee breakdown and do not attribute it to buyer or seller by guess. No mapping, no permission and outage are not NO. |
| Tổng phí / Chi tiết phí | One live option's normalized payable total, VND integer; expand freight, VAT status/amount, surcharge, COD, insurance, and other confirmed components. Show timestamp/expiry and exclusions. Do not recompute the total by summing illustrative fees, adding future return liability, extrapolating a tariff, or treating a quote as charged fee. |
| COD / Khai giá / Hoàn hàng | COD fee, declared value (input, labeled as such), insurance fee and verified limits/terms if provided, return fee or published applicable conditional rate with its basis. Prefer live quote facts; clearly distinguish contingent charges. An explicit zero is “0 ₫”; missing fee is “Chưa có dữ liệu”. Do not infer waiver or insurance coverage from an omitted component or from adapter amounts aggregated across fee types. |
| Tốc độ | Confirmed SLA range shown as “x–y ngày” using existing SLA unit semantics; otherwise verified carrier EDD shown separately as “Dự kiến …” in Asia/Ho_Chi_Minh time. EDD is not a guarantee and is not converted into an SLA. |
| Tỉ lệ giao thành công / hoàn | DASH-02 per carrier, same authorized shipment scope, not a national or lane rate. Proposed 30-day window including current Vietnam date with exact dates/as-of shown; minimum 30 `settled` observations per carrier. Use existing report definitions: `delivered / settled`, `returned / settled`, settled = delivered + returned (including RETURNING per current report) + lost/damaged, excludes cancelled and open delivery; label includes đang hoàn and cohort by shipment creation. No small-sample rates or counts and no shipment IDs. |
| Bưu cục gần nhất | Seller-side straight-line distance and name/address for the nearest verified eligible drop-off station in covered evidence. State whether source coverage is limited; do not call it nationwide nearest. Coarse seller positions give approximate distance only and cannot evaluate pickup radius. Missing coordinates/known-valid evidence → “Chưa có dữ liệu”. |

**D2 — Badges on comparable options only.** Run on the selected cohort of AVAILABLE, non-expired, selectable services quoted for the same inputs, not grouped carrier minima patched together. Use normalized effective validity (QTE-02's platform fallback is currently 15 min when absent; preserve its cap when a provider supplies expiry). A response without trusted effective validity may be shown as unverified, but cannot rank or select. Badges reflect comparison, not a new booking control. Preserve current SEL-01 deterministic rules over that cohort:

1. **Rẻ nhất:** lowest payable total; ties lower SLA maximum (missing SLA last), then existing stable account/service order.
2. **Nhanh nhất:** lowest SLA maximum, then minimum, payable total, stable order. Show EDD-only options without a fastest badge. If all are EDD-only, no fastest/balanced award in V1.
3. **Cân bằng:** only comparable options with SLA; score `round(100 × (0.5 × priceScale + 0.5 × maxDaysScale))`, each inverse min–max scale `(max − value)/(max − min)` or 1 when constant. Ties lower payable total, lower maximum days, stable order. Show inputs and fixed V1 50/50, not implied shop policy; SEL-02/03 routing weights/auto-routing remain untouched.
4. **Tin cậy nhất:** compare carrier success basis points descending across at least two different eligible carriers that each pass the same scope/window/sample rule; tie by lower return basis points, then larger settled count, then stable carrier order. Mark winning carrier group only, not a service-level reliability claim. If fewer than two qualify, no badge. Do not rescale missing history, rank failures/expired offers, or use history to make a carrier selectable. Text explains inputs and cohort for every badge.

**D3 — Pickup and proximity are separate.** Use provider-declared radius only with documented origin/zone semantics; never reinterpret it as radius from a station. Configurable local N is a merchant planning threshold for carriers without documented radius; account override → merchant carrier default → null. Owner within `iam:shop_config` plus Owner role/normal scope may explicitly set/clear; proposed integer meters 1,000–100,000, rendered as km; `distance <= N` is within. Use unrounded distance for comparisons. Explicit carrier outcomes override estimates even outside N; show threshold context separately. Never classify outside from partial catalogue coverage, ambiguous origin or unavailable station data. When configured and known outside or known NO, show a suggested drop-off point, not proof it accepts this exact shipment or an instruction to book.

## UI states

- **Placement:** shared panel in the quote step of SCR-QUOTE-01 (in the draft flow before `CreateSection` sends) and standalone `/shipping-options/compare-route` (“So sánh tuyến”). Standalone uses authorized warehouse/pickup picker or confirmed ward, destination ward and parcel controls; do not persist destination in URLs. Back to draft preserves fields. A route edit triggers an explicit new “So sánh tuyến” action, not live keystroke requests. Selection/override still goes through existing flow; standalone never creates a shipment.
- **Map (C):** lazy, opt-in “Xem bản đồ”; seller and buyer pins, A→B dashed straight/geodesic reference line (“Đường chim bay, không phải đường đi”), one nearest-marker per eligible covered carrier, name and distance, legend and same carrier filter as table. Marker and accessible list entry select/highlight each other; map never the only way to inspect or select. Use labels/icons as well as color, keyboard focus and return, plain text marker details, status announced once, zoom controls, no scroll/keyboard trap. Seller pin defaults to approved warehouse position or ward center; buyer pin is ward center (“Vị trí ước tính”), never precise in V1. Do not draw a pin at 0,0 or draw a line unless both endpoints are present. Coordinates supplied as WGS84 `[lng, lat]` to map; no directions, polyline service or traffic ETA.
- **Responsive:** desktop table with optional side map; mobile stacked carrier cards with same labeled cells and collapsed map below, no persistent map covering the next action. Distances and station details in both views are computed once, not recomputed client-side. Group and within-group status retain accessible names.
- **Recovery:** loading/skeleton preserving form, unconfirmed address → field-specific “Kiểm tra địa chỉ”; 401 clear and reauthenticate, 403 canonical forbidden, empty accounts → connect with permission, partial → timestamp and per-carrier retryable reason, no-option → edit/retry/save draft/manual pathway as allowed. Stale quote → refresh required. Provider text and raw IDs hidden. Map unavailable/blocked/WebGL off/missing geometry → table and station list still function; map retry does not re-run a quote.

## Map and geocoding decision

| Choice | Proposed use / tradeoff |
|---|---|
| MapLibre GL JS + OSM-derived vector tiles | Preferred for configurable vector style, filter/highlight and one WebGL renderer with good table fallback. Leaflet is a simpler raster alternative if worker/CSP/performance fails; it still needs a production-licensed tile service. Library license is separate from tile/style/font/data terms. Preserve visible `© OpenStreetMap contributors` linked to [ODbL/attribution](https://www.openstreetmap.org/copyright) and provider/style attribution; retain notices, review share-alike on any distributed adapted OSM database. |
| Self-hosted OSM-derived Vietnam tiles (production default) | First-party style, sprites, glyphs and tiles, or approved first-party CDN; no map billing per view, but budget recurring compute, storage, egress, updates and duty coverage before enablement. Pin an approved source/build and test Vietnamese labels and boundaries. [OpenFreeMap](https://openfreemap.org/) public instance publishes $0/no request caps, without guaranteed SLA: useful for approved non-sensitive staging/basemap evaluation only (viewport and IP disclosure); reuse self-hostable stack if suitable. [MapTiler Cloud](https://www.maptiler.com/cloud/pricing/) Free $0 is not the commercial production plan; Flex listed $30 USD/mo plus overage as checked 2026-12-11; verify current terms/usage and obtain spend approval first. No automatic third-party fallback. |
| OSMF public services | Do not use community [raster](https://operations.osmfoundation.org/policies/tiles/) or [vector](https://operations.osmfoundation.org/policies/vector/) servers as Ship Dễ production infrastructure: capacity/no SLA, identity/attribution/caching policy, no disallowed offline prefetch. Public [Nominatim](https://operations.osmfoundation.org/policies/nominatim/) is not this product's geocoder: absolute 1 req/s, caching/identification required, no client autocomplete, no confidential/PII submissions or systematic bulk geocoding. Self-hosted Nominatim or an approved local data import can work at infra/index/update cost, subject to actual 2025-address quality and ODbL. |
| V1 address coordinates | Reuse authorized first-party warehouse coordinates if verified; otherwise resolve confirmed ward + province + release against an approved offline gazetteer. Buyer always ward-level. If no credible representative point, return unknown; do not infer coordinates from street text or legacy district. Carrier station coordinate feeds can supply station geometry, not geocode a buyer. Reuse existing approved carrier quote mapping; map does not forward buyer text to carriers. |
| Optional future Geocoder | [VIETMAP](https://maps.vietmap.vn/web) publishes 1 transaction per geocode, first band 50 VND/transaction and trial quotas (1,500 geocode/day); validate post-merger match with representative synthetic cases. [Goong](https://goong.io/bang-gia/) publishes forward geocode $3.50 per 1,000 in first band and Lite 30k requests/mo, 240/min; confirm actual contracted quota/rights. Neither signs off data retention or accuracy for Ship Dễ. External exact geocode disabled until owner authorizes spend and documented privacy/data processing, legal basis/any required specific notice and consent with opt-out, retention/deletion and cache rights; do not substitute blanket operator acceptance. No vendor signup/calls in this Work Item. |

Data minimization: POST bodies and private no-store response; no recipient name/phone on comparison or map routes, no coordinate/address in logs, URLs, analytics, crash dumps, referrers, screenshots or transport caches. Tile requests reveal viewport/IP even without raw addresses, hence first-party default and no cross-origin calls. Cache only licensed public station pages/derived geography and versioned public ward centroids; no new persistent buyer geocode cache in V1. If future provider permits caching, use server-side tenant-keyed, TTL-limited storage, no raw address keys, revoke/delete on consent withdrawal and never share across tenants. Evaluate quality, rate-limit per tenant, cap spend, and honor Retry-After/terms before any future enablement.

## API, event and data impact

Additive OpenAPI paths in [canonical contract](../contracts/openapi.yaml), closed schemas, repo errors/envelope `{data, meta}`, generated `@shipde/contracts` types and strict frontend decoder. No changes to existing comparison, routing decision, snapshots, create or reports wire contracts.

| Path / operationId | Inputs, rights and response |
|---|---|
| `POST /api/v1/shipping-options/route-comparison` / `compareCarrierRoute` (A; station enrichment B) | Request is one of two closed variants: `draft_id` plus optional account/service filters (load all quote inputs from the authorized current draft); or confirmed destination, exactly one authorized warehouse ref or confirmed administrative origin, canonical release, QTE parcel/COD and bounded optional filters. Reject mixes. Use current actor/scope; validate reference/parent/version before provider work. No contact or free-text street field in public schema. If an existing approved adapter needs street text (e.g. newer GHN formats), derive from authorized draft/warehouse only under existing quote policy, otherwise return missing-input/unknown, not an invented street. `shipment:quote_carrier` + existing draft/warehouse/account scope. `200`: `evaluated_at,truncated,route,carriers[]`; nested service rows carry current availability/quote/speed and fee facts; carrier groups include optional scoped history. Add optional `stations,pickup_threshold,map` with explicit per-field states in B/C. No new data writes, quote fan-out at most once. |
| `POST /api/v1/shipping-options/route-stations` / `findRouteStations` (B; C consumes) | Same draft-ref or confirmed-route variant as comparison, without parcel/COD fields in the confirmed-route variant; optional visible carrier codes/account filters (no arbitrary GPS/search or pagination crawl). `shipment:quote_carrier` + same scope. `200`: `evaluated_at,origin_point,destination_point,carriers[]` with nullable nearest eligible station, `distance_m,precision,coverage,source,fetched_at,radius_m,radius_source` and grounded reasons. No quote or external lookup; enrichment reads the same projection as comparison. |
| `GET` / `PUT /api/v1/settings/carrier-pickup-radius/{carrier_code}` / `getCarrierPickupRadius`, `putCarrierPickupRadius` (B child if necessary) | Owner with `iam:shop_config`; optional scoped account ref on GET; PUT body `account_id|null,radius_m|null,expected_version`. Null removes override/inherits; normalized version/conflict consistent with SEL-02 convention. `200` current saved state or `409 CONFLICT` and reload; scope account to same merchant/carrier, no raw foreign object indication. Row lock/version and masked audit commit together. Never writes carrier settings remotely. |

- For reads, recheck session, effective account and branch/warehouse grants within snapshot; don't hold a DB transaction during provider calls. History requires existing `shipment:track_exceptions`, effective report entitlement and order read scopes independently of quote permission. Without permission, omit or return generic hidden/unknown history with no counts, rates or inferable badge. Read each tenant-owned record with server-derived tenant; public station projection is global only when license and feed approval explicitly allow.
- `metric` fields are structured known/unknown facts (e.g. `{value, status, reason_code, source, as_of}`): missing numeric value is null, not zero; typed reasons include stale, out of scope, no coverage, low sample, not reported, or retryable error, with permission-safe public reason. `400` closed request/invalid parent or malformed input, `401/403` auth/permission, use canonical scoped not-found for scoped resource references, `429` budgets and `503` retryable read/budget failure. Carrier-level timeouts/malformed results stay `200` partial, not HTTP-level unsupported. Keep response bounded, no raw provider payload or internal credentials.
- `carrier_stations`: unique `(carrier_code, station_code)` only for approved common production directory; separate tenant/environment partition for non-public feeds or exclude them from V1. Fields `name,address,province_code,ward_code,address_ref_version,lat,lng,source,fetched_at,active,dropoff_capability`, nullable coordinates in valid pairs, canonical mapped codes nullable with raw district ID as source-only lineage when needed, unique/indexed feed revision/partition. Store evidence scope, not contacts/tokens or private pickup warehouses. Unknown capability visible as informational only, never the suggested eligible drop-off. `carrier_station_sync_runs` (or existing job metadata) tracks source, scope/districts, revision, start/finish, count and coverage/freshness, not raw payload.
- Nightly at proposed 02:00 Asia/Ho_Chi_Minh, existing worker/scheduler pattern, lease/idempotency per carrier/scope/revision, bounded pagination/concurrency, permitted rate, timeout capped, backoff for transient read errors only. Stage, validate and atomically publish a complete batch; no mass deactivate after partial, malformed or inexplicably empty page/snapshot. Deactivate absent stations only after trustworthy full reconciliation. Keep last known good with timestamp on failure; proposed 72h max for recommendation, later unknown/stale (may display explicitly outdated informational data only if approved). Emit sanitized per-source metrics for success, coverage, version and age. No customer notifications/events.
- B uses [GHN Station API](https://developer.ghn.vn/vi/docs/master-data/get-station): provider documents district-scoped `GET /v2/station/get`, pagination, station/coordinate fields and potential 422 CAPTCHA/account restriction; docs do not establish a complete unattended feed or drop-off eligibility. Use approved unattended access or an approved versioned first-party export, never solve or bypass CAPTCHA for the job. Map carrier district scopes separately and verify station identity across legacy/current address releases. Before D, GHN-only data; unsupported evidence states for other carriers, no scraping a consumer locator or importing credential-gated rows as public.
- Nearest computation: WGS84 Haversine `2R·asin(sqrt(clamp(a,0,1)))`, `R=6,371,008.8 m`. Candidate set = active, fresh, mapped, licensed, eligible known drop-off points for carrier and covered scope, coordinates validated in supported geography. Compute over all valid candidates for each carrier (do not search only seller ward; nearest can cross boundary); use indexed carrier/active filter and bounded Vietnam snapshot. If scaling requires bounding or spatial indexing, prove equivalence to exhaustive nearest across boundary and cap with explicit unknown on incomplete coverage. Compare before rounding, ties by stable station code, return rounded integer m and approximate UI km. Ward-level seller origin cannot supply exact radius evidence; no route-distance/delivery implication. Proposed DB `carrier_pickup_radius_versions` stores merchant/carrier/account scope + version/threshold, unique current scope including null-default case; use check/FK by tenant, audited optimistic save.

## Acceptance matrix

| AC/Test ID | Given / When | Then | Evidence |
|---|---|---|---|
| AC-QTE-MAP-01 | A: confirmed two-tier A/B and several scoped services; one adapter times out and one explicit destination refusal | One fan-out; quote and separately sourced coverage remain paired with their service. Refusal, failed lookup and unknown pickup remain distinct. | HTTP + PostgreSQL |
| AC-QTE-MAP-02 | A: old/ambiguous/wrong-parent ward, missing required draft street for adapter, malformed money/body or changed parcel | Explain field or missing evidence without inventing values; no unnecessary carrier call; old response cannot override new input. | Unit + HTTP + interaction |
| AC-QTE-MAP-03 | A: timed, EDD-only, tied, expired, unknown and remote fee fixtures | All four badge rules deterministic; only true SLA ranked for speed; explicit 0 differs from missing; mixed remote fees not destination evidence; expired selection refreshes. | Unit + interaction |
| AC-QTE-MAP-04 | A: carriers at 29 and 30 settled; cancellations/open/RETURNING; unauthorized report user and another tenant | Exact permitted window/scope/denominator; low sample and forbidden history cannot be inferred or win; cross-tenant/grant refs never produce data or calls. | Unit + HTTP + PostgreSQL |
| AC-QTE-MAP-05 | A: operator opens standalone then pre-create, sees empty/error/partial/success and uses keyboard | Same route rows, preserved form and draft/manual recovery; quote-only view cannot book; create and QTE-03 regression unchanged. | Chromium + axe |
| AC-QTE-MAP-06 | B: seller near ward boundary; equally distant eligible GHN points; nearer inactive/bad coords; distances below/equal/above N; coarse origin | Nearest crosses boundary, tied result stable; invalid points excluded; unrounded threshold honored only for precise valid coverage; no fake carrier pickup claim. | Unit + PostgreSQL |
| AC-QTE-MAP-07 | B: replay completed sync, then partial pagination, 422 restriction, empty malformed feed or stale data | Idempotent revision; no mass deletion; last good and freshness accurate; stale/no coverage suppress recommendation. Confirmed GHN source only. | Mock provider integration + job logs |
| AC-QTE-MAP-08 | B: Owner edits threshold, non-Owner and concurrent stale version attempt | Owner save/inherit and one masked audit; forbidden/409 paths leave data unchanged, no cross-tenant reads. | HTTP + PostgreSQL |
| AC-QTE-MAP-09 | C: map starts on request, carrier filter changes, WebGL/tile failure/missing pin, small screen | Markers equal the visible list, route line only for two points, no scroll/focus trap; table remains usable, no PII/third-party request; attribution visible. | Chromium 360px + desktop, axe, network assertions and screenshot |
| AC-QTE-MAP-10 | D: a second source with approved coverage versus a provider without entitlement | Verified source data isolated, freshness/availability independent, unverified carrier still shows unknown. No false nearest/booking path. | Adapter contract integration + interaction |
| AC-QTE-MAP-11 | Before C production enablement, inspect dependency pin, first-party style/fonts/tiles, attribution and Vietnam geography | Notices, data terms, privacy and hosting budget approved; otherwise map flag stays off. | Docs inspection; test not applicable: license, boundary policy and approval require human inspection |

## Slice plan and task breakdown

One vertical Work Item/branch/PR per child (proposed IDs FEAT-QTE-MAP-A, -B, -C, -D and numbered successors; register only after approval). ≤400 changed lines per PR target for handwritten production + tests + contracts, per template generated snapshots/lockfiles excluded; if one boundary exceeds cap, split before implementation into independently useful children with their own AC matrix, not backend/UI halves of the same Work Item.

| Slice | Small verifiable result / proposed paths |
|---|---|
| A — Criteria table without map | First workable comparison and recovery in table (quotes and existing badges), then a separate vertical A2 child for scoped history/reliability and explicitly sourced coverage fields if needed. Reuse `apps/api/src/quotes/**`, narrow report projection seam under `carrier-performance/**`, quote comparison/draft host and new route page; freeze precise contract/manifest/web test paths. AC-01–05. |
| B — GHN stations and sync | B1 first managed dataset/read/visible GHN station fallback with migrations/job/tests (`carrier-stations/**`, worker scheduler, Prisma, response/table). B2 independently exposes Owner radius setting with audited optimistic save and its visible effect. Do not publish automation without entitlement. AC-06–08. |
| C — Map UI | Lazy first-party MapLibre client, pins/line/marker filter using B geometry, same table and recovery. Only C map components/config/dependency pin/tests, no eligibility edits. AC-09/11. |
| D — Other carriers | One adapter/source/coverage child per authorized carrier, e.g. Viettel Post, GHTK or J&T only when proven. No simultaneous broad enablement. Terminal child alone closes parent after agreed launch coverage passes. AC-10. |

- [ ] T01 Confirm owner decisions, exact dependency evidence, child IDs and allowlists.
- [ ] T02 Write lowest-level failing tests for each executable AC before API/backend changes; use fake provider responses and disposable PostgreSQL.
- [ ] T03 Implement additive API/data slice and compatibility/codegen; write failing page journey tests before wiring the UI.
- [ ] T04 Run focused GREEN, screenshot and a11y checks, scope/privacy and quote/create preservation regressions; attach real results for independent review.
- [ ] T05 Roll out station and map flags separately; on degraded sync/tiles turn off affected enrichment, keep existing quote/table flow. No launch of unverified adapters.

## WHERE (key files and lines)

- `apps/api/src/quotes/quote-comparison.ts:89` — current ranking/cohort.
- `apps/api/src/quotes/live-quotes.service.ts:104` — eligibility snapshot and fan-out seam.
- `apps/api/src/serviceability/evaluate.ts:74` — precheck evidence and refusal versus unknown.
- `apps/api/src/carrier-performance/carrier-performance.service.ts:31` — report permission/scope and aggregate.
- `apps/web/src/features/quote-comparison/QuoteComparisonPanel.tsx:92` — existing compare UX; reuse fee detail from live quotes.
- `apps/web/src/features/shipment-drafts/ShipmentDraftPage.tsx:53` — existing guarded pre-create host.

## Verification commands / Verify & RED

- Planning: `git diff --check`; inspect Markdown links, evidence, gates and matrix. Runtime RED not applicable to this draft; no runtime behavior changed.
- Existing comparison regressions: `cd apps/api && bun test src/quotes/quote-comparison.unit.spec.ts src/serviceability/evaluate.unit.spec.ts src/carrier-performance/carrier-performance.unit.spec.ts`. Existing consumer regressions: `cd apps/web && bun test src/tests/quote-comparison.test.ts src/tests/live-quotes.test.ts src/tests/carrier-performance-screen.test.tsx`.
- Child author adds exact changed-case commands and failed assertions, then runs root `bun run test:integration` with disposable PostgreSQL and project prerequisites, root `bun run ai:check`, and `cd apps/web && bun run test:interactions -- <child-spec-pattern>`. Contract change: run the same OpenAPI generation command as the current contract gate, validate operation/schema and verify regenerated output matches, including old quote consumers; record playground-free synthetic fixtures, tenant deny and no provider side effects. Run focused lint/typecheck and repo gate commands on exact child head. Record unrun tests explicitly.

## Constitution check

- [ ] Tenant, scoped draft/account and performance authorization tested server-side; reports not leaked through ranking.
- [ ] No PII, credentials or raw carrier payload stored/emitted; merchant settings have optimistic audit, not customer identifiers.
- [ ] Integer VND only; geographic floats stay separate. Existing create/snapshot/idempotency/reconciliation untouched.
- [ ] Causal RED/GREEN, OpenAPI compatibility, a11y and representative failures reviewed for each child.

## Codex review record / PR receipt metrics

Pending independent exact-head review. No implementation PR, elapsed time, repair count, or gate evidence yet.

## Residual limitations

V1 straight-line/ward-center view is not navigation; dashboard stats are scoped aggregate, not lane SLA; no published station map until GHN directory rights/entitlement and data coverage are verified. Operator owns provider/data/production approvals; planner resolves the decisions above and records approved values before implementation. Unknown or stale evidence remains visible as uncertainty, never made up.
