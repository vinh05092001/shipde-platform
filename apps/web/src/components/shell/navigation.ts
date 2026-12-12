import {
  LayoutDashboard,
  Package,
  PackagePlus,
  AlertTriangle,
  DollarSign,
  RotateCcw,
  TrendingUp,
  FileText,
  Settings,
  Bell,
  MailWarning,
  Store,
  GitBranch,
  Users,
  Key,
  Lock,
  User,
  Shield,
  LifeBuoy,
  Banknote,
  Route,
  Scale,
  ScrollText,
  ScanLine,
  Search,
  Truck,
  ClipboardList,
} from 'lucide-react';
import type { ShopCapabilityId } from '@shipde/contracts';
import { legacyDestination } from './legacy-destination';

/**
 * QA 09/12 (P2): some APIs need more than the permission. `NavigationContext` carries the /me
 * scope fields that decide it, so the menu does not lead to a 403:
 * - `owner`: the shop's system OWNER (role OWNER without a custom role).
 * - `shop_wide`: `owner`, or both `store_scopes` and `warehouse_scopes` hold `*` (billing).
 * - `all_branches`: role OWNER, or `store_scopes` holds `*` (the shop audit log reader rule).
 */
export type NavRequirement = 'owner' | 'shop_wide' | 'all_branches';

export interface NavTarget {
  id: string;
  label: string;
  href: string;
  group: string;
  icon: typeof Package;
  permissions: readonly string[];
  /** Shown by profile role instead of permission. The API still decides access. */
  audience?: 'member' | 'OWNER' | 'PLATFORM_ADMIN';
  /** FEAT-ADM-06: hidden when the shop's capability is explicitly off. The API still decides. */
  capability?: ShopCapabilityId;
  /** Extra rule the API applies on top of the permission; checked only when a context is given. */
  requires?: NavRequirement;
  /** Limits `requires` to these permissions: any other listed permission opens the target alone. */
  requiresFor?: readonly string[];
}

/** The /me fields that decide `requires`. Omitted: the menu follows permissions only. */
export interface NavigationContext {
  customRoleId?: string | null;
  storeScopes?: readonly string[] | null;
  warehouseScopes?: readonly string[] | null;
}

// Existing console tab destinations and canonical implemented settings routes.
// Permission codes belong to the existing live RBAC catalog, never a client role fallback.
const targets: NavTarget[] = [
  {
    id: 'role-dashboard',
    label: 'Tổng quan',
    href: '/dashboard',
    group: 'Tổng quan',
    icon: LayoutDashboard,
    permissions: ['order:view'],
  },
  {
    // GET /api/v1/search needs only a shop session and scopes its results; the entry is shown to
    // members who can read something it returns (orders, waybills, cases, batches, transactions).
    id: 'search',
    label: 'Tìm kiếm',
    href: '/search',
    group: 'Tổng quan',
    icon: Search,
    permissions: [
      'order:view',
      'order:view_create',
      'shipment:track_exceptions',
      'reconciliation:view_contract_rates',
      'reconciliation:run_review_audit',
      'search:tenant_wide',
    ],
  },
  {
    id: 'users',
    label: 'Nhân viên & tài khoản',
    href: '/settings/users',
    group: 'Nhân sự & Phân quyền',
    icon: Users,
    permissions: ['iam:manage_users'],
  },
  {
    id: 'roles',
    label: 'Vai trò và quyền',
    href: '/settings/roles',
    group: 'Nhân sự & Phân quyền',
    icon: Shield,
    permissions: ['iam:manage_users'],
  },
  {
    id: 'check-scope',
    label: 'Kiểm tra phạm vi quyền',
    href: '/settings/users/check-scope',
    group: 'Nhân sự & Phân quyền',
    icon: Shield,
    permissions: ['iam:manage_users'],
  },
  {
    id: 'shipments',
    // SCR-ORD-01: the real source-order list (GET /api/v1/orders needs order:view). Named for what
    // it lists (10/12); the shipment list is 'shipment-list' below.
    label: 'Danh sách đơn hàng',
    href: '/orders',
    group: 'Đơn hàng',
    icon: Package,
    permissions: ['order:view'],
  },
  {
    // FEAT-SHP-08 Slice B: the real shipment list (GET /api/v1/shipments needs the same permission
    // as the single-shipment read). Readers without it keep the /shipments section index.
    id: 'shipment-list',
    label: 'Quản lý vận đơn',
    href: '/shipments',
    group: 'Đơn hàng',
    icon: Truck,
    permissions: ['shipment:track_exceptions'],
  },
  {
    id: 'source-order-new',
    label: 'Tạo đơn thủ công',
    href: '/orders/new',
    group: 'Đơn hàng',
    icon: PackagePlus,
    permissions: ['order:view_create'],
  },
  {
    id: 'order-ingestions',
    label: 'Đồng bộ đơn từ OMS/POS',
    href: '/orders/ingestions',
    group: 'Đơn hàng',
    icon: PackagePlus,
    permissions: ['order:view_create'],
  },
  {
    id: 'source-order-imports',
    label: 'Nhập đơn từ Excel/CSV',
    href: '/orders/source-imports',
    group: 'Đơn hàng',
    icon: FileText,
    permissions: ['order:view_create'],
    capability: 'BULK_IMPORT',
  },
  {
    id: 'order-validate',
    label: 'Kiểm tra lỗi đơn hàng',
    href: '/orders/validate',
    group: 'Đơn hàng',
    icon: Shield,
    permissions: ['order:view_create'],
  },
  {
    id: 'shipment-labels',
    label: 'In nhãn vận đơn',
    href: '/shipments/labels',
    group: 'Đơn hàng',
    icon: Package,
    permissions: ['shipment:print_handover'],
  },
  {
    // /api/v1/pickup-requests: PICKUP_PERMISSION = shipment:print_handover.
    id: 'pickups',
    label: 'Yêu cầu lấy hàng',
    href: '/pickups',
    group: 'Vận hành giao hàng',
    icon: Truck,
    permissions: ['shipment:print_handover'],
  },
  {
    id: 'waybill-tracking',
    label: 'Tra cứu vận đơn',
    href: '/tracking',
    group: 'Đơn hàng',
    icon: Route,
    permissions: ['shipment:track_exceptions'],
  },
  {
    id: 'shipping-quotes',
    label: 'So sánh báo giá hãng',
    href: '/shipping-options/quotes',
    group: 'Đơn hàng',
    icon: Scale,
    permissions: ['shipment:quote_carrier'],
  },
  {
    id: 'shipping-routing-decision',
    label: 'Quyết định chọn hãng',
    href: '/shipping-options/routing-decision',
    group: 'Đơn hàng',
    icon: Route,
    permissions: ['shipment:quote_carrier'],
  },
  {
    id: 'shipping-recommendation-breakdown',
    label: 'Giải thích gợi ý hãng',
    href: '/shipping-options/recommendation-breakdown',
    group: 'Đơn hàng',
    icon: TrendingUp,
    permissions: ['shipment:quote_carrier'],
  },
  {
    id: 'exceptions',
    label: 'Hộp việc cứu đơn',
    href: '/?view=exceptions',
    group: 'Vận hành giao hàng',
    icon: AlertTriangle,
    permissions: ['shipment:track_exceptions'],
  },
  {
    id: 'exception-workbox',
    label: 'Ngoại lệ giao hàng',
    href: '/exceptions',
    group: 'Vận hành giao hàng',
    icon: AlertTriangle,
    permissions: ['shipment:track_exceptions'],
  },
  {
    id: 'exception-outcomes',
    label: 'Báo cáo xử lý đơn lỗi',
    href: '/reports/exception-outcomes',
    group: 'Vận hành giao hàng',
    icon: TrendingUp,
    permissions: ['shipment:track_exceptions'],
  },
  {
    id: 'carrier-performance',
    label: 'Hiệu suất hãng vận chuyển',
    href: '/reports',
    group: 'Vận hành giao hàng',
    icon: TrendingUp,
    permissions: ['shipment:track_exceptions'],
    capability: 'CARRIER_PERFORMANCE_READ',
  },
  {
    id: 'returns',
    label: 'Quản lý nhập hoàn',
    href: '/?view=returns',
    group: 'Vận hành giao hàng',
    icon: RotateCcw,
    permissions: ['shipment:receive_return'],
  },
  {
    id: 'expected-returns',
    label: 'Hàng hoàn chờ nhập kho',
    href: '/returns/expected',
    group: 'Vận hành giao hàng',
    icon: RotateCcw,
    permissions: ['shipment:receive_return'],
  },
  {
    // POST /api/v1/returns/scans: RETURN_SCAN_PERMISSION = shipment:receive_return.
    id: 'return-scan',
    label: 'Quét hàng hoàn',
    href: '/returns/scan',
    group: 'Vận hành giao hàng',
    icon: ScanLine,
    permissions: ['shipment:receive_return'],
  },
  {
    id: 'reconciliation',
    label: 'Đối soát COD & cước',
    href: '/?view=reconciliation',
    group: 'Đối soát',
    icon: DollarSign,
    permissions: ['reconciliation:run_review_audit'],
  },
  {
    id: 'cod-ledger',
    label: 'Sổ COD theo vận đơn',
    href: '/reconciliation/cod-ledger',
    group: 'Đối soát',
    icon: Banknote,
    permissions: ['reconciliation:run_review_audit'],
  },
  {
    id: 'audit-dashboard',
    label: 'Kiểm tra đối soát',
    href: '/reconciliation/audit-dashboard',
    group: 'Đối soát',
    icon: LayoutDashboard,
    permissions: ['reconciliation:run_review_audit', 'reconciliation:view_audit'],
  },
  {
    id: 'cod-dashboard',
    label: 'Bảng điều khiển COD',
    href: '/reconciliation/cod-dashboard',
    group: 'Đối soát',
    icon: Banknote,
    permissions: ['reconciliation:run_review_audit'],
  },
  {
    id: 'settlement-batches',
    label: 'Lô đối soát hãng',
    href: '/reconciliation/settlement-batches',
    group: 'Đối soát',
    icon: Banknote,
    permissions: ['reconciliation:run_review_audit'],
  },
  {
    id: 'missing-statements',
    label: 'Vận đơn chưa có bảng kê',
    href: '/reconciliation/missing-statements',
    group: 'Đối soát',
    icon: AlertTriangle,
    permissions: ['reconciliation:run_review_audit', 'reconciliation:view_audit'],
  },
  {
    id: 'data-sources',
    label: 'Nguồn dữ liệu đối soát',
    href: '/reconciliation/data-sources',
    group: 'Đối soát',
    icon: FileText,
    permissions: ['reconciliation:import_settlement_bank'],
  },
  {
    id: 'carrier-statements',
    label: 'Nhập bảng kê hãng',
    href: '/reconciliation/carrier-statements',
    group: 'Đối soát',
    icon: FileText,
    permissions: ['reconciliation:import_settlement_bank'],
  },
  {
    id: 'rate-contracts',
    label: 'Bảng giá & chính sách',
    href: '/reconciliation/rates',
    group: 'Đối soát',
    icon: FileText,
    permissions: ['reconciliation:view_contract_rates', 'reconciliation:run_review_audit'],
  },
  {
    id: 'settlement-periods',
    label: 'Đóng / mở kỳ đối soát',
    href: '/reconciliation/settlement-periods',
    group: 'Đối soát',
    icon: DollarSign,
    permissions: ['reconciliation:run_review_audit'],
  },
  {
    id: 'settlement-thresholds',
    label: 'Ngưỡng sai lệch đối soát',
    href: '/reconciliation/settlement-thresholds',
    group: 'Đối soát',
    icon: Scale,
    permissions: ['reconciliation:run_review_audit'],
  },
  {
    id: 'waybill-matches',
    label: 'Khớp mã vận đơn',
    href: '/reconciliation/waybill-matches',
    group: 'Đối soát',
    icon: GitBranch,
    permissions: ['reconciliation:run_review_audit'],
  },
  {
    id: 'bank-statements',
    label: 'Sao kê & đối soát ngân hàng',
    href: '/reconciliation/bank-statements',
    group: 'Đối soát',
    icon: Banknote,
    permissions: ['reconciliation:import_settlement_bank', 'reconciliation:allocate_bank_receipt'],
    capability: 'COD_BANK_RECONCILIATION',
  },
  {
    id: 'billing-events',
    label: 'Lịch sử phát sinh cước',
    href: '/reconciliation/billing/events',
    group: 'Đối soát',
    icon: Banknote,
    permissions: ['reconciliation:run_review_audit'],
  },
  {
    id: 'claim-queue',
    label: 'Danh sách khiếu nại',
    href: '/claims',
    group: 'Khiếu nại',
    icon: FileText,
    permissions: ['shipment:track_exceptions'],
  },
  {
    id: 'claims',
    label: 'Hồ sơ bồi thường',
    href: '/?view=claims',
    group: 'Khiếu nại',
    icon: FileText,
    permissions: ['claim:verify_submit'],
  },
  {
    id: 'settings',
    label: 'Cài đặt cửa hàng',
    href: '/?view=settings',
    group: 'Cấu hình',
    icon: Settings,
    permissions: ['iam:shop_config'],
  },
  {
    id: 'plan-renewal',
    label: 'Gói cước và thanh toán',
    href: '/settings/billing',
    group: 'Cấu hình',
    icon: Banknote,
    permissions: ['reconciliation:run_review_audit'],
    // RenewalService: the system OWNER, or BILLING_PERMISSION on every branch and warehouse.
    requires: 'shop_wide',
  },
  {
    id: 'shop',
    label: 'Hồ sơ shop',
    href: '/settings/shop',
    group: 'Cấu hình',
    icon: Store,
    permissions: ['iam:shop_view', 'iam:shop_config'],
  },
  {
    id: 'branches',
    label: 'Chi nhánh',
    href: '/settings/branches',
    group: 'Cấu hình',
    icon: GitBranch,
    permissions: ['iam:shop_view', 'iam:shop_config'],
  },
  {
    id: 'warehouses',
    label: 'Kho hàng',
    href: '/settings/warehouses',
    group: 'Cấu hình',
    icon: Package,
    permissions: ['iam:shop_view', 'iam:shop_config'],
  },
  {
    id: 'attachments',
    label: 'Tệp đính kèm',
    href: '/settings/attachments',
    group: 'Cấu hình',
    icon: FileText,
    permissions: ['shipment:receive_return', 'iam:shop_config'],
  },
  {
    id: 'imports',
    label: 'Nhập dữ liệu',
    href: '/settings/imports',
    group: 'Cấu hình',
    icon: FileText,
    permissions: ['iam:shop_config'],
    capability: 'BULK_IMPORT',
  },
  {
    id: 'exports',
    label: 'Lịch sử xuất dữ liệu',
    href: '/settings/exports',
    group: 'Cấu hình',
    icon: FileText,
    permissions: ['iam:manage_users', 'iam:shop_config', 'audit:view'],
    capability: 'DATA_EXPORT',
    // Export history lists audit-log jobs only for a reader the audit log itself accepts.
    requires: 'all_branches',
    requiresFor: ['audit:view'],
  },
  {
    id: 'carriers',
    label: 'Tài khoản hãng',
    href: '/?view=settings&section=integrations',
    group: 'Cấu hình',
    icon: Key,
    permissions: ['iam:connect_observe_token'],
  },
  {
    id: 'carrier-isolation',
    label: 'Tách biệt tài khoản hãng',
    href: '/settings/carriers/isolation',
    group: 'Cấu hình',
    icon: Shield,
    permissions: ['iam:connect_observe_token'],
  },
  {
    id: 'address-mappings',
    label: 'Tra cứu địa chỉ hãng',
    href: '/settings/address-mappings',
    group: 'Cấu hình',
    icon: Route,
    permissions: ['order:view_create', 'iam:shop_config'],
  },
  {
    id: 'privacy-retention',
    label: 'Quyền riêng tư & lưu trữ',
    href: '/settings/privacy',
    group: 'Cấu hình',
    icon: Lock,
    permissions: ['iam:shop_view', 'iam:shop_config'],
  },
  {
    id: 'support-access',
    label: 'Ủy quyền hỗ trợ',
    href: '/settings/support-access',
    group: 'Cấu hình',
    icon: LifeBuoy,
    permissions: ['iam:shop_config'],
  },
  {
    id: 'routing-policy',
    label: 'Tự động chọn hãng',
    href: '/settings/routing-policy',
    group: 'Cấu hình',
    icon: Route,
    permissions: ['shipment:quote_carrier', 'iam:shop_config'],
    capability: 'AUTO_ROUTING',
  },
  {
    id: 'recommendation-weights',
    label: 'Trọng số gợi ý hãng',
    href: '/settings/recommendation-weights',
    group: 'Cấu hình',
    icon: Scale,
    permissions: ['shipment:quote_carrier', 'iam:shop_config'],
  },
  {
    id: 'notifications',
    label: 'Thông báo',
    href: '/settings/notifications',
    group: 'Cấu hình',
    icon: Bell,
    permissions: [],
    audience: 'member',
  },
  {
    id: 'support',
    label: 'Yêu cầu hỗ trợ',
    href: '/support',
    group: 'Hỗ trợ',
    icon: LifeBuoy,
    permissions: ['support:request_read'],
  },
  {
    id: 'support-new',
    label: 'Gửi yêu cầu hỗ trợ',
    href: '/support/new',
    group: 'Hỗ trợ',
    icon: LifeBuoy,
    permissions: ['support:request_create'],
  },
  {
    id: 'audit',
    label: 'Nhật ký kiểm toán',
    href: '/admin/audit',
    group: 'Quản trị',
    icon: ScrollText,
    permissions: ['audit:view'],
    // authorizeAuditReader: role OWNER or `store_scopes` `*`; never a platform admin.
    requires: 'all_branches',
  },
  {
    id: 'admin-overview',
    label: 'Tổng quan nền tảng',
    href: '/admin',
    group: 'Quản trị Ship Dễ',
    icon: LayoutDashboard,
    permissions: [],
    audience: 'PLATFORM_ADMIN',
  },
  {
    id: 'admin-shops',
    label: 'Quản lý cửa hàng',
    href: '/admin/shops',
    group: 'Quản trị Ship Dễ',
    icon: Store,
    permissions: [],
    audience: 'PLATFORM_ADMIN',
  },
  {
    id: 'admin-catalog',
    label: 'Danh mục hãng vận chuyển',
    href: '/admin/catalog',
    group: 'Quản trị Ship Dễ',
    icon: Route,
    permissions: [],
    audience: 'PLATFORM_ADMIN',
  },
  {
    id: 'admin-platform-settings',
    label: 'Cài đặt nền tảng',
    href: '/admin/settings',
    group: 'Quản trị Ship Dễ',
    icon: Settings,
    permissions: [],
    audience: 'PLATFORM_ADMIN',
  },
  {
    id: 'admin-jobs',
    label: 'Hàng đợi xử lý nền',
    href: '/admin/jobs',
    group: 'Quản trị Ship Dễ',
    icon: MailWarning,
    permissions: [],
    audience: 'PLATFORM_ADMIN',
  },
  {
    id: 'admin-finance',
    label: 'Tài chính',
    href: '/admin/finance',
    group: 'Quản trị Ship Dễ',
    icon: Banknote,
    permissions: [],
    audience: 'PLATFORM_ADMIN',
  },
  {
    id: 'notification-deliveries',
    label: 'Hàng đợi thông báo',
    href: '/admin/jobs/notification-deliveries',
    group: 'Quản trị Ship Dễ',
    icon: MailWarning,
    permissions: [],
    audience: 'OWNER',
  },
];

/**
 * `role` comes from the loaded profile. A member with no permission keeps the empty menu and opens the
 * notification center from the account menu (`personalTargets`).
 */
export function getNavigation(
  permissions: readonly string[],
  role?: string,
  capabilities?: Partial<Record<ShopCapabilityId, boolean>> | null,
  context?: NavigationContext
): NavTarget[] {
  if (role === 'PLATFORM_ADMIN') return targets.filter((t) => t.audience === role);
  if (!targets.some((t) => t.permissions.some((p) => permissions.includes(p)))) return [];
  const opens = (t: NavTarget, p: string) =>
    permissions.includes(p) &&
    (!context ||
      !t.requires ||
      (t.requiresFor && !t.requiresFor.includes(p)) ||
      meetsRequirement(t.requires, role, context));
  return targets.filter(
    (t) =>
      // The case-search shortcut remains available to roles that can only open individual claims.
      !(t.id === 'claims' && permissions.includes('shipment:track_exceptions')) &&
      // FEAT-ADM-06: only an explicit `false` hides an entry; unknown capabilities show everything.
      !(t.capability && capabilities?.[t.capability] === false) &&
      (t.audience
        ? t.audience === role || (t.audience === 'member' && !!role)
        : t.permissions.some((p) => opens(t, p)))
  );
}

/**
 * Web mirror of the API's `orderScopes` (apps/api/src/orders/order-scope.ts) for the shell: the
 * system owner (role OWNER without a custom role) holds every branch and warehouse; anyone else
 * holds all of a dimension only through the `*` grant. Row-level ids are not resolved here.
 */
export function navScopes(role: string | undefined, context: NavigationContext) {
  const systemOwner = role === 'OWNER' && !context.customRoleId;
  return {
    systemOwner,
    branches: { all: systemOwner || (context.storeScopes?.includes('*') ?? false) },
    warehouses: { all: systemOwner || (context.warehouseScopes?.includes('*') ?? false) },
  };
}

/** Mirrors the API's scope rules (RenewalService, authorizeAuditReader); the API still decides. */
export function meetsRequirement(
  requirement: NavRequirement,
  role: string | undefined,
  context: NavigationContext
): boolean {
  const scopes = navScopes(role, context);
  if (requirement === 'owner') return scopes.systemOwner;
  // RenewalService: system owner, else `orderScopes().branches.all && .warehouses.all`.
  if (requirement === 'shop_wide') return scopes.branches.all && scopes.warehouses.all;
  // authorizeAuditReader: role OWNER (custom role included) or the `*` store scope.
  return role === 'OWNER' || scopes.branches.all;
}

export interface RoleConfiguration {
  id: string;
  code: string | null;
  is_system: boolean;
  permissions: { code: string }[];
}
export interface ShellProfile {
  role: string;
  merchant_id?: string | null;
  status?: string;
  custom_role_id?: string | null;
  store_scopes?: string[] | null;
  warehouse_scopes?: string[] | null;
}
export function resolveRolePermissions(
  profile: ShellProfile,
  roles: RoleConfiguration[]
): string[] {
  const role = profile.custom_role_id
    ? roles.find((r) => !r.is_system && r.id === profile.custom_role_id)
    : roles.find((r) => r.is_system && r.code === profile.role);
  return role?.permissions.map((p) => p.code) ?? [];
}

export const personalTargets = [
  { href: '/settings/profile', label: 'Hồ sơ cá nhân', icon: User },
  { href: '/settings/security', label: 'Bảo mật tài khoản', icon: Shield },
  { href: '/sessions', label: 'Phiên đăng nhập', icon: Lock },
  { href: '/settings/notifications', label: 'Thông báo', icon: Bell },
];

export interface AccountTarget {
  href: string;
  label: string;
  icon: typeof Package;
}

/**
 * The account menu for a role. The notification center is a shop member's (it answers 403 to a
 * platform admin), and the shop setup wizard is the owner's job, so only role OWNER sees it.
 */
export function getAccountTargets(role?: string): AccountTarget[] {
  return [
    ...personalTargets.filter(
      (t) => role !== 'PLATFORM_ADMIN' || t.href !== '/settings/notifications'
    ),
    ...(role === 'OWNER'
      ? [{ href: '/onboarding', label: 'Thiết lập ban đầu', icon: ClipboardList }]
      : []),
  ];
}

export function currentHref(pathname: string, query: string): string {
  if (pathname !== '/') return pathname;
  const params = new URLSearchParams(query);
  const view = params.get('view') || 'dashboard';
  return '/?view=' + view + (params.get('section') ? '&section=' + params.get('section') : '');
}

export interface Crumb {
  label: string;
  href?: string;
}

// Menu entries supply both the wording and the only candidates for clickable parent crumbs.
const breadcrumbTrails = new Map<string, Crumb[]>();
for (const { href, label } of getAccountTargets('OWNER')) {
  breadcrumbTrails.set(href, [{ label: 'Tài khoản' }, { label }]);
}
for (const { href, group, label } of targets) {
  breadcrumbTrails.set(href, [...(group === label ? [] : [{ label: group }]), { label, href }]);
}

function addBreadcrumbPages(parent: string, pages: Record<string, string>) {
  const trail = parent.startsWith('/') ? breadcrumbTrails.get(parent) : [{ label: parent }];
  if (!trail) throw new Error(`Missing breadcrumb parent: ${parent}`);
  for (const [path, label] of Object.entries(pages)) {
    breadcrumbTrails.set(path, [...trail, { label }]);
  }
}

// Canonical pages that also have a legacy console destination.
for (const [path, menuHref] of [
  ['/settings/carriers', '/?view=settings&section=integrations'],
  ['/returns', '/?view=returns'],
  ['/reconciliation', '/?view=reconciliation'],
]) {
  const trail = breadcrumbTrails.get(menuHref);
  if (trail) breadcrumbTrails.set(path, trail);
}

addBreadcrumbPages('Tài khoản', {
  '/forgot-password': 'Quên mật khẩu',
  '/reset-password': 'Đặt lại mật khẩu',
  '/register': 'Đăng ký cửa hàng',
  '/invite/accept': 'Nhận lời mời',
});
addBreadcrumbPages('Hệ thống', { '/paseo': 'Trạng thái bộ điều phối Paseo' });
addBreadcrumbPages('Quản trị Ship Dễ', {
  '/admin/tracking-reconciliation': 'Đối soát vận trình theo cửa hàng',
  '/admin/tracking-status-mappings': 'Quản trị ánh xạ trạng thái hãng vận chuyển',
});
addBreadcrumbPages('/admin/catalog', { '/admin/catalog/drafts': 'Bản nháp danh mục hãng' });
addBreadcrumbPages('/admin/shops', {
  '/admin/shops/new': 'Tạo cửa hàng',
  '/admin/shops/*/audit-logs': 'Nhật ký kiểm toán hỗ trợ theo cửa hàng',
  '/admin/shops/*/entitlements': 'Quyền dùng',
  '/admin/shops/*/lifecycle': 'Trạng thái hoạt động',
  '/admin/shops/*/security': 'Bảo mật cửa hàng',
});
addBreadcrumbPages('Khiếu nại', {
  '/claims/cases/*': 'Hồ sơ khiếu nại',
  '/claims/deadline': 'Tính hạn nộp khiếu nại & chứng từ bắt buộc',
});
addBreadcrumbPages('/exceptions', {
  '/exceptions/*/assignment': 'Phân công xử lý sự cố giao hàng',
  '/exceptions/*/redelivery': 'Yêu cầu giao lại đơn ngoại lệ',
});
addBreadcrumbPages('/pickups', {
  '/pickups/new': 'Tạo yêu cầu lấy hàng',
  '/pickups/*/handover': 'Bàn giao lấy hàng',
});
addBreadcrumbPages('Đối soát', {
  '/reconciliation/audit-runs': 'Lần chạy kiểm toán bất biến',
  '/reconciliation/bank-allocations': 'Phân bổ sao kê ngân hàng',
  '/reconciliation/bank-reference-matches': 'Ghép tham chiếu ngân hàng',
  '/reconciliation/findings/*': 'Hồ sơ phát hiện đối soát',
  '/reconciliation/findings/*/recoveries': 'Các đợt thu hồi bồi thường từ hãng vận chuyển',
  '/reconciliation/imports/*/cod-findings': 'Sai lệch COD của bảng kê hãng',
  '/reconciliation/imports/*/duplicate-deductions': 'Khấu trừ trùng của bảng kê hãng',
  '/reconciliation/imports/*/late-delivery': 'Kiểm tra giao trễ của bảng kê hãng',
  '/reconciliation/imports/*/match-queue': 'Hàng đợi khớp thủ công',
  '/reconciliation/imports/*/processing-statuses': 'Trạng thái xử lý của bảng kê hãng',
  '/reconciliation/imports/*/waybill-matches': 'Khớp vận đơn của bảng kê hãng',
  '/reconciliation/imports/*/weight-findings': 'Nghi vấn cân nặng của bảng kê hãng',
  '/reconciliation/statements/*': 'Tệp đính kèm bảng kê',
});
addBreadcrumbPages('/reconciliation/bank-statements', {
  '/reconciliation/bank-statements/*/match-suggestions':
    'Gợi ý ghép tiền ngân hàng với bảng kê đối soát',
});
addBreadcrumbPages('/reconciliation/cod-ledger', {
  '/reconciliation/cod-ledger/*/drill-down': 'Chi tiết COD theo vận đơn',
});
addBreadcrumbPages('/reconciliation/rates', {
  '/reconciliation/rates/claims': 'Chính sách khiếu nại',
  '/reconciliation/rates/documents': 'Tài liệu hợp đồng cước vận chuyển',
  '/reconciliation/rates/effective': 'Tra cứu phiên bản bảng giá hiệu lực',
  '/reconciliation/rates/settlement': 'Chính sách đối soát',
  '/reconciliation/rates/simulator': 'Mô phỏng cước',
  '/reconciliation/rates/versions': 'Biểu giá',
});
addBreadcrumbPages('/reconciliation/rates/claims', {
  '/reconciliation/rates/claims/*/review': 'Xét duyệt phiên bản chính sách khiếu nại',
  '/reconciliation/rates/claims/effective': 'Tra cứu chính sách khiếu nại hiệu lực',
});
addBreadcrumbPages('/reconciliation/rates/documents', {
  '/reconciliation/rates/documents/*': 'Chi tiết',
});
addBreadcrumbPages('/reconciliation/rates/versions', {
  '/reconciliation/rates/versions/new': 'Soạn biểu giá hợp đồng có cấu trúc',
  '/reconciliation/rates/versions/*/examples': 'Ví dụ kiểm thử biểu giá hợp đồng',
});
addBreadcrumbPages('/returns', {
  '/returns/*/custody': 'Chuỗi lưu giữ hàng hoàn',
  '/returns/*/direct-evidence': 'Bằng chứng trực tiếp khi nhận hàng hoàn',
  '/returns/scans/*/condition': 'Biên bản kiểm tra tình trạng kiện hoàn',
});
addBreadcrumbPages('/settings/carriers', {
  '/settings/carriers/capabilities': 'Năng lực và bằng chứng theo tài khoản hãng',
});
addBreadcrumbPages('Đơn hàng', {
  '/shipments': 'Vận đơn',
  '/shipment-drafts/bulk-create': 'Gửi tạo vận đơn hàng loạt',
  '/shipment-drafts/*': 'Bản nháp vận đơn',
  '/shipment-drafts/*/waybill-link': 'Liên kết vận đơn đã tạo',
  '/shipping-options/compare': 'So sánh báo giá vận chuyển trực tiếp',
  '/shipping-options/quote-snapshots/*': 'Chi tiết báo giá',
  '/shipping-options/serviceability': 'Kiểm tra khả năng phục vụ hãng vận chuyển',
  '/recipient-tracking/*': 'Theo dõi đơn',
});
addBreadcrumbPages('/shipments', {
  '/shipments/*/cancel': 'Hủy vận đơn',
  '/shipments/*/carrier-switch': 'Đổi hãng vận chuyển',
  '/shipments/*/exception-detection': 'Rà soát ngoại lệ vận đơn',
  '/shipments/*/expected-fee': 'Cước dự kiến',
  '/shipments/*/fee-discrepancies': 'Sai lệch cước',
  '/shipments/*/findings': 'Phát hiện đối soát của vận đơn',
  '/shipments/*/label': 'In nhãn vận đơn',
  '/shipments/*/tracking': 'Hành trình vận đơn',
  '/shipments/drafts/*/recovery': 'Khôi phục bản nháp vận đơn',
});

// A wildcard matches one identifier segment. Its value never becomes display text.
const detailTrails = [...breadcrumbTrails]
  .filter(([path]) => path.includes('*'))
  .map(([path, trail]) => ({
    pattern: new RegExp('^' + path.replaceAll('*', '[^/]+') + '$'),
    trail,
  }));

function breadcrumbHref(pathname: string, query: string) {
  const href = currentHref(pathname, query);
  if (pathname !== '/' || breadcrumbTrails.has(href)) return href;
  const params = new URLSearchParams(query);
  const view = params.get('view') || 'dashboard';
  return legacyDestination(view, params)?.split('?')[0] ?? '/?view=' + view;
}

export function deriveBreadcrumbs(
  pathname: string,
  query: string,
  permitted: NavTarget[]
): Crumb[] {
  const href = breadcrumbHref(pathname, query);
  let trail =
    breadcrumbTrails.get(href) ?? detailTrails.find(({ pattern }) => pattern.test(pathname))?.trail;
  if (!trail) {
    const parent = targets
      .filter((target) => pathname.startsWith(target.href + '/'))
      .sort((a, b) => b.href.length - a.href.length)[0];
    trail = parent
      ? [...(breadcrumbTrails.get(parent.href) ?? []), { label: 'Chi tiết' }]
      : [{ label: 'Không tìm thấy trang' }];
  }
  return [
    { label: 'Ship Dễ', href: '/' },
    ...trail.map((crumb, index) =>
      index < trail.length - 1 && permitted.some((target) => target.href === crumb.href)
        ? crumb
        : { label: crumb.label }
    ),
  ];
}

export type SectionIndex = 'orders' | 'shipments' | 'returns' | 'reconciliation';

/** Canonical destination for a section index route, chosen from the session's permitted targets. */
export function sectionDestination(section: SectionIndex, permitted: readonly NavTarget[]) {
  const preferred = {
    orders: ['shipments', 'source-order-new'],
    // FEAT-COM-01 (10/12): the shipment section never opens the order list. Readers of the
    // shipment list (FEAT-SHP-08 B) see it on /shipments itself; the index only serves the rest.
    shipments: ['waybill-tracking', 'shipment-labels'],
    returns: ['expected-returns', 'returns'],
    reconciliation: ['cod-dashboard', 'reconciliation'],
  };
  for (const id of preferred[section]) {
    const target = permitted.find((item) => item.id === id);
    if (target) return target.href;
  }
  return permitted.find((item) => item.href.startsWith(`/${section}/`))?.href;
}
