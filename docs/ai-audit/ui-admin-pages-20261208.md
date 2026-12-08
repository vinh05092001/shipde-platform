# UI wave 08/12 — Platform Admin pages (slice admin-pages)

Owning Work Items: FEAT-AUTH-02 (admin shop list and create) and FEAT-ADM-03 (audit log copy).
Branch `fix/feat-adm-pages-ui-wave`, base `origin/main` 6c0786f09. No API contract changes.

## Screen review

| Route | Baseline finding | Change in this PR |
|---|---|---|
| `/admin/shops` | Mixed EN/VI title "Quản lý Cửa hàng (Shop Accounts)", explanatory paragraph, purple accent, inner "Admin Console / Về bảng điều khiển" bar inside the shell, disabled fake "Truy cập" row action, uppercase status, in-page create modal duplicating `/admin/shops/new` | One header row (title, search, period, updated-at, refresh icon, "Tạo cửa hàng"); brand tokens; KPI tiles (Tổng / Hoạt động / Tạm khóa, 30px) that filter the list; `q`, `status`, `period` in the URL; Vietnamese status badges; row action "Xem nhật ký" to the shop audit log; modal removed, create goes to `/admin/shops/new`; 200 ms row entrance, off under reduced motion |
| `/admin/shops/new` | Second nav bar with back link, description paragraph, uppercase labels with "(Tùy chọn)", purple button, success card full of prose | Back icon and title in one row; short sentence-case labels; password hint moved to the accessible description; brand primary button "Tạo cửa hàng"; success card shows code, owner, contact and status only, 320 ms entrance |
| `/admin/audit` | Paragraph under the title; forbidden copy names the internal permission `audit:view` | Title only; forbidden copy "Không có quyền xem nhật ký" + one line. The lookup code stays on error states |
| Forbidden states (shops, create) | "Truy cập bị từ chối (403 Forbidden)" + paragraph | "Không có quyền truy cập" + one "Đăng nhập" action |

Filters: status and period filter the rows the API returned (the API supports `search` only; the page
asks for its maximum of 100 and flags a partial list). Search goes to the API and replaces history; status and period push history so Back
restores the previous view. "Xóa bộ lọc" clears all three.

## Evidence

- Screenshots: `C:/Users/gumac/AI/shipde-ops/shots/1208-wave/admin-pages/` (`before-*` = baseline,
  `after-*` from a dev server on :3306 against the shared API, 1440 and 390). The 403 navigation
  banner is the known main-branch shell issue fixed by PR #1316.
- `bun src/tests/admin-shops.test.ts`: route, validation and view states, new filter helpers.
- `e2e/admin-shops-list.responsive.spec.ts`: URL filters (default, change, combine, clear, reload,
  back), row action, error + retry, axe on `main`, no horizontal page overflow at 1440/390.
- `e2e/admin-shop-create.responsive.spec.ts`: keyboard create flow updated for new labels.

## Follow-ups (not in this PR, size cap)

1. `/admin/shops/[id]/audit-logs`: title "Nhật ký kiểm toán hỗ trợ theo cửa hàng" and intro paragraph
   come from the shared `SessionScreen` (intro required); shorten once `intro` is optional.
2. `/admin/catalog`, `/admin/catalog/drafts`: one header row, URL filters, status badges.
3. `/admin/jobs`, `/admin/jobs/notification-deliveries`: same pattern; KPI tiles for failed/dead-letter.
4. `/admin/tracking-reconciliation`, `/admin/tracking-status-mappings`: long intro text in panels.
5. Shops list paging: the page loads the newest 100 rows (API max). "Tổng" uses the server total;
   when total exceeds the loaded rows a notice says status/period only filter the loaded rows, and
   those tiles read "(đã tải)". Server-side status/period filters would remove that limit.
