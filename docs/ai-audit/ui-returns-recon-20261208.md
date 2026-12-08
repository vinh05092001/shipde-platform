# UI wave 08/12: returns and reconciliation

Branch `fix/feat-ret-rec-ui-wave`, base `6c0786f09`. Baseline: `shots/1208-baseline/<role>/`, `gd0-baseline/baseline.csv`.

## P1: /reconciliation/settlement-thresholds error for every role

- Symptom: list card showed "Không thể tải danh sách ngưỡng chuyển khoản" (owner, accountant, CSKH, warehouse, platform admin).
- API was healthy: `GET /api/v1/policies/settlement-thresholds` with a bearer token returned 200 `{data: []}`.
- Root cause: the client sent `X-Request-Id`. `apps/api/src/cors.ts` allows only
  `Authorization, Content-Type, Idempotency-Key, X-Correlation-Id`, so the browser preflight
  failed and `fetch` threw. The client mapped that to `unavailable`.
- The same header was in 14 feature clients (audit runs, bank allocations, claim policy review, COD
  drill-down, COD findings, duplicate deductions, effective claim policy, effective rate, fee
  discrepancies, live quotes, manual match, quote snapshots, settlement thresholds, waybill
  tracking). The API never read `X-Request-Id`, so all now send `X-Correlation-Id`. No API change.
- RED→GREEN: `apps/web/src/tests/cors-request-headers.test.ts` parses the API allowlist, calls
  `listSettlementThresholds` with a stubbed fetch, and scans `src/features` for custom headers.
  It fails on the base and passes with the fix. The interaction spec also asserts the header.
- Live check on :3303 against API :3211 (proxy only rewrites the Origin and keeps the real
  allowlist): owner and accountant now load the list with no alert.

## Screens changed

| Screen | Change |
| --- | --- |
| Settlement thresholds | H1 "Ngưỡng chuyển khoản"; BR-MIS-01 banner → 1-line note + tooltip; card subtitles → tooltips; labels ≤3 words; success/empty states drop correlation IDs; empty = 1 line + "Tạo bản nháp"; amount column right-aligned |
| /returns/expected | H1 "Hoàn chờ nhập"; no intro; page and page size in URL (`?page=&page_size=`, push history, reload and Back verified); refresh is an icon button; empty = 1 line + "Quét hàng hoàn"; footer hint removed |
| /returns/scan | H1 "Quét hàng hoàn"; no intro; card subtitle → tooltip; queue link is a button; shorter empty line |
| /reconciliation/cod-ledger | H1 "Sổ COD"; no intro; date labels "Giao từ"/"Giao đến" with YYYY-MM-DD placeholder; empty state drops explanation |
| /?view=returns | CTA "Quét hàng hoàn"; evidence, evidence list and issue cards lose paragraphs (tooltips); empty evidence list = 1 line + 1 action, no correlation ID; accepted file types shown in the file slot (AC-COM-06-29) |

`SessionScreen.intro` is optional now; other pages keep their intro.

## Findings not fixed here (follow-ups)

- P1 /?view=reconciliation renders `mock-data.ts` rows (GHN88291042…, "Kỳ Đối Soát Tuần 33") as if
  live. That breaks the "no placeholder as live data" gate. Replace it with real findings or route
  to /reconciliation/findings.
- P2 /reconciliation/cod-ledger: carrier and period filters are not in the URL (only the dashboard
  carrier link is read). Move them to `?carrier=&from=&to=&page=`.
- P2 Settlement thresholds: the account filter is not in the URL, carrier accounts are typed as
  UUIDs (needs a picker from the carrier-accounts API), and the dates are text inputs.
- P2 Imports, bank statements, findings, rates and statements: same intro paragraph pattern
  under H1. Apply the same `SessionScreen`/header cut per screen.
- P2 Evidence and issue forms still use long labels ("Mã vận đơn hoặc mã hồ sơ hàng hoàn
  (UUID)"). Specs select them by label, so rename them with the specs.
- P2 Header row (title | filters | updated-at + refresh) and KPI tiles are not yet on these
  screens. They depend on the shared header from the dashboard-foundation slice.
- P3 Expected returns: no period/scope filter in the API contract (`page`, `page_size` only).
