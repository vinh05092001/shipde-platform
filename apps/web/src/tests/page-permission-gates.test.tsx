import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import NewSourceOrderPage from '@/app/orders/new/page';
import PickupCreateRoute from '@/app/pickups/new/page';
import PickupsRoute from '@/app/pickups/page';
import CarrierStatementsPage from '@/app/reconciliation/carrier-statements/page';
import ReturnScanPage from '@/app/returns/scan/page';
import RolesSettingsPage from '@/app/settings/roles/page';
import ShipmentBulkCreateRoute from '@/app/shipment-drafts/bulk-create/page';
import BulkLabelPrintRoute from '@/app/shipments/labels/page';
import LiveQuotesPage from '@/app/shipping-options/quotes/page';
import { ShellGrantsKnown, ShellPermissions } from '@/components/shell/AppShell';
import { AuthProvider } from '@/context/AuthContext';
import { NoSenderWarehouse } from '@/features/orders/source-order/NewSourceOrder';

/**
 * QA 09/12: shop screens a role cannot use show the denied state (or a neutral pending state while
 * the shell's grants load) instead of the form. Permission sets mirror SYSTEM_ROLES in
 * apps/api/src/rbac/rbac.constants.ts.
 */
const ROLE_PERMISSIONS = {
  OWNER: [
    'iam:shop_config',
    'iam:manage_users',
    'order:view',
    'order:view_create',
    'shipment:quote_carrier',
    'shipment:print_handover',
    'shipment:create_update',
    'shipment:receive_return',
    'reconciliation:import_settlement_bank',
  ],
  OPS_CSKH: [
    'iam:shop_view',
    'order:view',
    'order:view_create',
    'shipment:quote_carrier',
    'shipment:create_update',
  ],
  WAREHOUSE: [
    'order:view',
    'order:view_create',
    'shipment:print_handover',
    'shipment:receive_return',
  ],
  ACCOUNTANT: ['order:view', 'shipment:quote_carrier', 'reconciliation:import_settlement_bank'],
  FINANCE: ['iam:shop_view', 'order:view', 'reconciliation:import_settlement_bank'],
} as const;
type Role = keyof typeof ROLE_PERMISSIONS;

function render(page: ReactElement, permissions: readonly string[], grantsKnown = true) {
  return renderToStaticMarkup(
    <AuthProvider>
      <ShellGrantsKnown.Provider value={grantsKnown}>
        <ShellPermissions.Provider value={permissions}>{page}</ShellPermissions.Provider>
      </ShellGrantsKnown.Provider>
    </AuthProvider>
  );
}

const FORBIDDEN = 'data-testid="state-forbidden"';
const PENDING = 'data-testid="state-grants-pending"';

const pages: {
  name: string;
  page: () => Promise<ReactElement>;
  allowed: Role[];
  denied: Role[];
  message: RegExp;
}[] = [
  {
    name: '/shipping-options/quotes (shipment:quote_carrier)',
    page: async () => <LiveQuotesPage />,
    allowed: ['OWNER', 'OPS_CSKH', 'ACCOUNTANT'],
    denied: ['WAREHOUSE', 'FINANCE'],
    message: /Bạn không có quyền tra cứu giá cước/,
  },
  {
    name: '/pickups/new (shipment:print_handover)',
    page: async () => PickupCreateRoute({ searchParams: Promise.resolve({ ids: 'a' }) }),
    allowed: ['OWNER', 'WAREHOUSE'],
    denied: ['OPS_CSKH', 'ACCOUNTANT', 'FINANCE'],
    message: /Bạn không có quyền tạo yêu cầu lấy hàng/,
  },
  {
    name: '/orders/new (order:view_create)',
    page: async () => <NewSourceOrderPage />,
    allowed: ['OWNER', 'OPS_CSKH', 'WAREHOUSE'],
    denied: ['ACCOUNTANT', 'FINANCE'],
    message: /Bạn không có quyền tạo đơn hàng/,
  },
  {
    name: '/settings/roles (iam:manage_users)',
    page: async () => <RolesSettingsPage />,
    allowed: ['OWNER'],
    denied: ['OPS_CSKH', 'WAREHOUSE', 'ACCOUNTANT', 'FINANCE'],
    message: /Bạn không có quyền quản lý vai trò/,
  },
  // UI QA 10/12: N-5, F-3 (returns scan), N-6, W-2 (carrier statements), F-3, W-10 (bulk create),
  // F-3, N-13 (pickups), N-7 (labels).
  {
    name: '/returns/scan (shipment:receive_return)',
    page: async () => <ReturnScanPage />,
    allowed: ['OWNER', 'WAREHOUSE'],
    denied: ['OPS_CSKH', 'ACCOUNTANT', 'FINANCE'],
    message: /Bạn không có quyền quét nhập hàng hoàn/,
  },
  {
    name: '/reconciliation/carrier-statements (reconciliation:import_settlement_bank)',
    page: async () => <CarrierStatementsPage />,
    allowed: ['OWNER', 'ACCOUNTANT', 'FINANCE'],
    denied: ['OPS_CSKH', 'WAREHOUSE'],
    message: /Bạn không có quyền nhập bảng kê hãng/,
  },
  {
    name: '/shipment-drafts/bulk-create (shipment:create_update)',
    page: async () => <ShipmentBulkCreateRoute />,
    allowed: ['OWNER', 'OPS_CSKH'],
    denied: ['WAREHOUSE', 'ACCOUNTANT', 'FINANCE'],
    message: /Bạn không có quyền tạo vận đơn/,
  },
  {
    name: '/pickups (shipment:print_handover)',
    page: async () => <PickupsRoute />,
    allowed: ['OWNER', 'WAREHOUSE'],
    denied: ['OPS_CSKH', 'ACCOUNTANT', 'FINANCE'],
    message: /Bạn không có quyền xem yêu cầu lấy hàng/,
  },
  {
    name: '/shipments/labels (shipment:print_handover)',
    page: async () => BulkLabelPrintRoute({ searchParams: Promise.resolve({ ids: 'a' }) }),
    allowed: ['OWNER', 'WAREHOUSE'],
    denied: ['OPS_CSKH', 'ACCOUNTANT', 'FINANCE'],
    message: /Bạn không có quyền in nhãn vận đơn/,
  },
];

for (const { name, page, allowed, denied, message } of pages) {
  test(`${name}: denied roles get the 403 state, not the form`, async () => {
    for (const role of denied) {
      const html = render(await page(), ROLE_PERMISSIONS[role]);
      assert.ok(html.includes(FORBIDDEN), `${role} must see the forbidden state`);
      assert.match(html, message);
      assert.match(html, /Liên hệ chủ shop để được cấp quyền/);
      assert.doesNotMatch(html, /<form/, `${role} must not get the form`);
    }
  });

  test(`${name}: allowed roles mount the screen`, async () => {
    for (const role of allowed) {
      const html = render(await page(), ROLE_PERMISSIONS[role]);
      assert.ok(!html.includes(FORBIDDEN), `${role} must not see the forbidden state`);
      assert.ok(!html.includes(PENDING), `${role} must not see the pending state`);
    }
  });

  test(`${name}: unknown grants show the pending state, never the form`, async () => {
    const html = render(await page(), [], false);
    assert.ok(html.includes(PENDING));
    assert.ok(!html.includes(FORBIDDEN));
    assert.doesNotMatch(html, /<form/);
  });
}

test('/orders/new without a warehouse: only iam:shop_config gets the "Quản lý kho" link', () => {
  const owner = render(<NoSenderWarehouse />, ROLE_PERMISSIONS.OWNER);
  assert.match(owner, /href="\/settings\/warehouses"/);
  assert.match(owner, /Quản lý kho/);

  for (const role of ['OPS_CSKH', 'WAREHOUSE'] as const) {
    const html = render(<NoSenderWarehouse />, ROLE_PERMISSIONS[role]);
    assert.match(html, /Chưa có kho gửi đang hoạt động/);
    assert.match(html, /Nhờ chủ shop thêm kho gửi/);
    assert.doesNotMatch(html, /\/settings\/warehouses/);
    assert.doesNotMatch(html, /Quản lý kho/);
  }

  // Outside the shell the link stays and the API decides.
  assert.match(renderToStaticMarkup(<NoSenderWarehouse />), /href="\/settings\/warehouses"/);
});
