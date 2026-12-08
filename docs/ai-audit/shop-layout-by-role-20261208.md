# Shop layout by tenant role — audit and sidebar proposal (2026-12-08)

Work Item: FEAT-COM-01 (UI follow-up). Base: `origin/main` `6c0786f09`. This is a proposal only.
No sidebar code changes are in this PR. Open PR #1317 (`feat/feat-dash-owner-overview-redesign`) already
rewrites `apps/web/src/features/role-dashboard/*` and the labels in `apps/web/src/components/shell/navigation.ts`. Any reorder
lands after #1317 so the two PRs do not conflict.

## Sources

- Navigation targets, groups and grants: `apps/web/src/components/shell/navigation.ts` (`targets`, `getNavigation`).
- Sidebar sections and render mode: `apps/web/src/components/shell/AppShell.tsx` (`SIDEBAR_SECTIONS`, `ShellNavigation`).
  A role that sees six or more sections gets the compact section rail and horizontal sub-tabs. A role with fewer sections
  gets flat groups. Flat group order is the first occurrence of each group in `targets`.
- Role grants: `apps/api/src/rbac/rbac.constants.ts` (`SYSTEM_ROLES`). The lists below come from
  `getNavigation(role.permissions)` for each system role, so they match code rather than screenshots.
- Landing: `apps/web/src/app/page.tsx` (legacy console at `/`) and `apps/web/src/app/dashboard/page.tsx` (role dashboard).

## Current state per role

Counts are visible navigation targets. "Legacy" marks `/?view=` tabs, which are backed by fixture data from
`apps/web/src/services/unifiedDataStore.ts`.

### OWNER — 52 targets, compact rail (7 sections)

1. Tổng quan: Bảng điều khiển tổng hợp (legacy `/?view=dashboard`) and Tổng quan theo vai trò (`/dashboard`).
2. Đơn hàng: 10 targets. Quản lý vận đơn (legacy) comes first, followed by order creation, import, labels, tracking and three carrier-choice screens.
3. Giao hàng & Hoàn: Hộp việc cứu đơn (legacy), Ngoại lệ giao hàng, Báo cáo xử lý đơn lỗi, Quản lý nhập hoàn (legacy) and Hàng hoàn chờ nhập kho.
4. Đối soát & COD: 13 reconciliation targets and Báo cáo ba sổ (legacy).
5. Khiếu nại: Hồ sơ bồi thường (legacy).
6. Nhân sự & Phân quyền: 3 targets.
7. Cài đặt & Hỗ trợ: 14 configuration targets, 2 support targets and Nhật ký kiểm toán.

### OPS_CSKH — 23 targets, flat groups

Groups appear in this order: Tổng quan (2), Đơn hàng (9), Vận hành giao hàng (3), Cấu hình (7) and Hỗ trợ (2). The rescue queue sits after
nine order targets.

### WAREHOUSE — 18 targets, flat groups

Groups appear in this order: Tổng quan (2), Đơn hàng (7), Vận hành giao hàng (5, with returns last) and Cấu hình (2: Tệp đính kèm and Tra cứu địa chỉ hãng),
followed by Hỗ trợ (2). The warehouse's main job, receiving returns and printing labels, sits below order-creation screens.

### ACCOUNTANT — 27 targets, flat groups

Groups appear in this order: Tổng quan (2), Đơn hàng (4: list and carrier choice), Đối soát (13), Báo cáo (1), Khiếu nại (1), Cấu hình (3), Hỗ trợ (2) and
Quản trị (1). The 13 reconciliation targets use one flat list, with set-up screens such as rates, thresholds and data sources mixed into
daily work.

## Landing page

| Role | Before this PR (signed-in `/`) | After this PR |
| --- | --- | --- |
| OWNER | Legacy Control Tower (fixture KPIs and a hardcoded 1,500,000 ₫ "received in the bank" tile) | `/dashboard` |
| OPS_CSKH | Legacy Control Tower | `/dashboard` |
| WAREHOUSE | Legacy returns tab (`/?view=returns`) | `/dashboard` |
| ACCOUNTANT | Legacy Control Tower | `/dashboard` |
| Signed out | Sign-in form at `/` | Unchanged |

An explicit `/?view=dashboard` (the "Tổng hợp" Control Tower target) still opens the legacy screen. Retiring that
target is a navigation change that belongs after #1317.

## First-screen blocks (`/dashboard`, main before #1317)

- At 1440 px: shell header (brand, search ⌘K, account), the sidebar (OWNER compact rail with sub-tabs; others flat groups), breadcrumbs,
  H1 "Tổng quan theo vai trò", scope line and refresh, and metric sections. Section visibility depends on grants:
  - OWNER and WAREHOUSE see Ngoại lệ giao hàng, Hàng hoàn and Đơn hàng mới.
  - OPS_CSKH sees Ngoại lệ giao hàng and Đơn hàng mới (no `shipment:receive_return`).
  - ACCOUNTANT sees only Đơn hàng mới. The accountant's daily work (COD, statements, findings) does not appear above the fold.
- At 390 px: the sidebar hides behind the menu sheet. The header, H1, scope line and the first metric section fill the screen. The
  second section starts below the fold.
- PR #1317 replaces these blocks with one header row and four KPI tiles. Re-audit the first screen after it merges.

## Findings

- P1 (fixed here): signed-in `/` opened a fixture-backed overview. See "Landing page".
- P1 (fixed here): search results linked to `/shipments/{id}`, `/exceptions/{id}` and `/discrepancies/{id}`, which return 404. They
  now point to `/shipments/{id}/tracking`, `/exceptions/{id}/assignment` and `/reconciliation/findings/{id}`. The finding case is
  keyed by discrepancy id.
- P1 (fixed here): the legacy Control Tower claimed that a hardcoded 1,500,000 ₫ in compensation had reached the bank account. The tile is removed.
- P2: every role sees two overview entries. Labels are owned by #1317.
- P2: legacy fixture tabs (`/?view=shipments|exceptions|returns|reconciliation|claims|three_ledgers`) lead their groups ahead of the real screens.
- P2: ACCOUNTANT has no finance figure on the landing page. WAREHOUSE lands on cross-role figures rather than its returns queue.
- P2: `RoleDashboardPanel` error recovery links to `/` ("Về bảng điều khiển"), which now resolves to `/dashboard`. Revisit in #1317 or later.

## Proposed sidebar per role (daily-work order)

Base order: Tổng quan → Đơn hàng/Vận đơn → Ngoại lệ → Hàng hoàn → Đối soát → Báo cáo → Cài đặt & Hỗ trợ.
Inside a group, the real (API-backed) screen comes before its legacy `/?view=` twin.

| Role | Proposed order |
| --- | --- |
| OWNER (rail) | Tổng quan · Đơn hàng · Ngoại lệ · Hàng hoàn · Đối soát & COD · Báo cáo (ba sổ, xử lý đơn lỗi) · Khiếu nại · Cài đặt (Nhân sự & Phân quyền moved in as a sub-tab) |
| OPS_CSKH | Tổng quan · Ngoại lệ (Ngoại lệ giao hàng, Hộp việc cứu đơn) · Đơn hàng (Tra cứu vận đơn first, then Tạo đơn, Nhập Excel, Đồng bộ) · Báo cáo xử lý đơn lỗi · Cài đặt · Hỗ trợ |
| WAREHOUSE | Tổng quan · Hàng hoàn (Hàng hoàn chờ nhập kho, Quản lý nhập hoàn) · In nhãn vận đơn · Ngoại lệ · Đơn hàng · Cài đặt · Hỗ trợ |
| ACCOUNTANT | Tổng quan · Đối soát daily (Bảng điều khiển COD, Sổ COD, Kiểm tra đối soát, Lô đối soát, Vận đơn chưa có bảng kê, Nhập bảng kê) · Khiếu nại · Báo cáo · Đối soát set-up (Bảng giá, Ngưỡng, Kỳ, Nguồn dữ liệu, Khớp mã) · Đơn hàng · Cài đặt · Hỗ trợ · Quản trị |

Rationale: OPS_CSKH starts the day in the exception queue. WAREHOUSE starts with returns and labels. ACCOUNTANT
splits daily reconciliation from rarely changed configuration. The order-creation group drops for roles that do not create orders as their
main task.

## Implementation plan (follow-up PR, after #1317 merges)

1. `apps/web/src/components/shell/AppShell.tsx`: reorder `SIDEBAR_SECTIONS` for the OWNER rail, split `Báo cáo` into its own
   section, and move `team` under settings. Add an optional per-role section order, keyed by `user.role`, for flat mode.
2. `apps/web/src/components/shell/navigation.ts`: reorder `targets` within groups (real screen before its legacy twin). Add a
   `Hàng hoàn` group and an `Đối soát (thiết lập)` group, or an `order` field, so flat roles follow the table above. Keep
   `permissions` unchanged.
3. `apps/web/src/tests/navigation-routes.test.ts` and `apps/web/e2e/app-shell.spec.ts`: assert the group order per system role
   at 1440 and 390 px, and assert that grants and visible targets are unchanged.
4. Retire the `/?view=dashboard` overview target once the Control Tower has no unique content.
