import { ok as trackingOk, tracking } from './shipment-tracking-harness';
import { ME_BODY, rolesBody } from '../src/tests/exception-access-fixtures';
import { assignees, detail, item, list, summary } from './exception-workbox-fixtures';
import { dashboardOk } from './role-dashboard-harness';
import { codOk, shipmentsOk } from './role-dashboard-extras';
import { reportOk } from './carrier-performance-harness';
import { pageFor } from './user-list-fixtures';
import { expect, test } from '@playwright/test';
import { registerLedgerHarness, serve } from './cod-ledger-harness';
import {
  gatedPagesApp,
  PLATFORM_ME,
  screenCalls,
  signInAsPlatformAdmin,
} from './permission-gate-fixtures';

// FEAT-RBAC-01 (UI QA 10/12 N2, N-5, N-6, W-2, F-3): shop screens whose API refuses the role show the
// denied state (or "không áp dụng" for Platform Admin) up front and send no request.
const recordId = '11111111-1111-4111-8111-111111111111';
const shopPages = {
  '/exceptions': './src/app/exceptions/page',
  [`/exceptions/${recordId}/assignment`]: './src/app/exceptions/[id]/assignment/page',
  [`/exceptions/${recordId}/redelivery`]: './src/app/exceptions/[id]/redelivery/page',
  '/dashboard': './src/app/dashboard/page',
  '/settings/users': './src/app/settings/users/page',
  '/reconciliation/bank-statements': './src/app/reconciliation/bank-statements/page',
  '/reports': './src/app/reports/page',
  '/settings/notifications': './src/app/settings/notifications/page',
  [`/shipments/${recordId}/cancel`]: './src/app/shipments/[id]/cancel/page',
  '/settings/carriers': './src/app/settings/carriers/page',
  '/settings/billing': './src/app/settings/billing/page',
  '/settings/exports': './src/app/settings/exports/page',
  '/settings/shop': './src/app/settings/shop/page',
  '/onboarding': './src/app/onboarding/page',
  '/admin/audit': './src/app/admin/audit/page',
};

registerLedgerHarness(
  gatedPagesApp(
    {
      ...shopPages,
      '/settings/profile': './src/app/settings/profile/page',
      '/returns/scan': './src/app/returns/scan/page',
      '/reconciliation/carrier-statements': './src/app/reconciliation/carrier-statements/page',
      '/support': './src/app/support/page',
      '/support/new': './src/app/support/new/page',
    },
    recordId
  )
);

const nothing = /\/api\/v1\/(returns|carrier-statements|imports|support|drafts|carrier-accounts)/;

for (const at of [
  '/returns/scan',
  '/support',
  '/support/new',
  ...Object.keys(shopPages).filter((path) => path !== '/admin/audit'),
]) {
  test(`Platform Admin on ${at} sees "không áp dụng" and sends no request`, async ({ page }) => {
    const calls = screenCalls(page, []);
    await signInAsPlatformAdmin(page);
    await serve(page, () => undefined, { at, match: nothing, me: PLATFORM_ME });
    await expect(page.getByTestId('state-not-applicable')).toContainText(
      'Không áp dụng cho quản trị nền tảng'
    );
    await expect(page.locator('form')).toHaveCount(0);
    await expect(page.getByTestId('state-not-applicable').getByRole('link')).toHaveAttribute(
      'href',
      '/admin'
    );
    expect(calls).toEqual(['GET /api/v1/me']);
  });
}

test('an accountant on /returns/scan gets the forbidden state, no scan form and no POST', async ({
  page,
}) => {
  const calls = screenCalls(page);
  await serve(page, () => undefined, {
    at: '/returns/scan',
    match: nothing,
    permissions: ['reconciliation:run_review_audit', 'support:request_read'],
  });
  await expect(page.getByTestId('state-forbidden')).toContainText(
    'Bạn không có quyền quét nhập hàng hoàn'
  );
  await expect(page.locator('form')).toHaveCount(0);
  expect(calls).toEqual([]);
});

test('an OPS member on carrier statements gets the forbidden state, no upload form', async ({
  page,
}) => {
  const calls = screenCalls(page);
  await serve(page, () => undefined, {
    at: '/reconciliation/carrier-statements',
    match: nothing,
    me: { role: 'OPS_CSKH' },
    permissions: ['order:view', 'shipment:create_update', 'support:request_read'],
  });
  await expect(page.getByTestId('state-forbidden')).toContainText(
    'Bạn không có quyền nhập bảng kê hãng'
  );
  await expect(page.getByText('Tải lên kiểm tra')).toHaveCount(0);
  expect(calls).toEqual([]);
});

// Seeded system-role grants (apps/api/src/rbac/rbac.constants.ts SYSTEM_ROLES), inlined because
// apps/web must not import API source. OWNER holds every canonical permission.
const SUPPORT = [
  'support:request_read',
  'support:request_create',
  'support:request_reply',
  'support:request_transition',
];
const ROLE_PERMISSIONS: Record<string, string[]> = {
  OWNER: [
    ...SUPPORT,
    'iam:shop_config',
    'iam:shop_view',
    'iam:manage_users',
    'iam:connect_observe_token',
    'iam:grant_action_permission',
    'iam:carrier_catalog:read',
    'order:view',
    'order:view_create',
    'shipment:quote_carrier',
    'shipment:create_update',
    'shipment:cancel_redeliver',
    'shipment:print_handover',
    'shipment:track_exceptions',
    'shipment:receive_return',
    'reconciliation:view_contract_rates',
    'reconciliation:author_rate_policy',
    'reconciliation:approve_rate_policy',
    'reconciliation:import_settlement_bank',
    'reconciliation:run_review_audit',
    'reconciliation:view_audit',
    'reconciliation:allocate_bank_receipt',
    'claim:verify_submit',
    'pii:unmask',
    'audit:view',
    'search:tenant_wide',
  ],
  OPS_CSKH: [
    ...SUPPORT,
    'iam:shop_view',
    'iam:carrier_catalog:read',
    'order:view',
    'order:view_create',
    'shipment:quote_carrier',
    'shipment:create_update',
    'shipment:cancel_redeliver',
    'shipment:track_exceptions',
    'pii:unmask',
  ],
  WAREHOUSE: [
    ...SUPPORT,
    'order:view',
    'order:view_create',
    'shipment:print_handover',
    'shipment:receive_return',
    'shipment:track_exceptions',
  ],
  ACCOUNTANT: [
    ...SUPPORT,
    'order:view',
    'shipment:quote_carrier',
    'reconciliation:view_contract_rates',
    'reconciliation:import_settlement_bank',
    'reconciliation:run_review_audit',
    'reconciliation:allocate_bank_receipt',
    'claim:verify_submit',
    'pii:unmask',
    'audit:view',
  ],
};

function roleResponse(role: string) {
  const permissions = ROLE_PERMISSIONS[role];
  if (!permissions) throw new Error(`Unknown system role ${role}`);
  const body = rolesBody(permissions);
  body.data.roles[0].code = role;
  return { json: body };
}

const merchantDenied = [
  [`/exceptions/${recordId}/redelivery`, 'WAREHOUSE'],
  [`/shipments/${recordId}/cancel`, 'ACCOUNTANT'],
  ['/settings/carriers', 'ACCOUNTANT'],
  ['/settings/billing', 'WAREHOUSE'],
  ['/settings/exports', 'WAREHOUSE'],
  ['/settings/shop', 'ACCOUNTANT'],
  ['/onboarding', 'ACCOUNTANT'],
  ['/admin/audit', 'WAREHOUSE'],
];

for (const [at, role] of merchantDenied) {
  test(`${role} cannot open ${at} and sends no page request`, async ({ page }) => {
    const calls = screenCalls(page, []);
    await page.evaluate(
      (role) => localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', role })),
      role
    );
    await serve(page, () => roleResponse(role), { at, me: { role }, list: '/api/v1/roles' });
    await expect(page.getByTestId('state-forbidden')).toBeVisible();
    if (at.endsWith('/cancel')) {
      await expect(page.getByTestId('state-forbidden')).toContainText('Thiếu quyền');
      await expect(page.getByTestId('cancel-open')).toHaveCount(0);
    }
    await expect(page.locator('form')).toHaveCount(0);
    expect(calls).toEqual(['GET /api/v1/me', 'GET /api/v1/roles']);
  });
}

const merchantScreens = [
  { at: '/exceptions', ready: '[data-testid="exception-table"]', role: 'OPS_CSKH' },
  {
    at: `/exceptions/${recordId}/assignment`,
    ready: 'button:text-is("Xác nhận phân công")',
    role: 'OPS_CSKH',
  },
  {
    at: `/exceptions/${recordId}/redelivery`,
    ready: 'button:text-is("Xác nhận yêu cầu giao lại")',
    role: 'OPS_CSKH',
  },
  { at: `/shipments/${recordId}/cancel`, ready: '[data-testid="cancel-open"]', role: 'OPS_CSKH' },
  { at: '/dashboard', ready: '[data-testid="role-dashboard-ready"]', role: 'ACCOUNTANT' },
  { at: '/settings/users', ready: '[data-testid="users-empty-state"]', role: 'OWNER' },
  {
    at: '/reconciliation/bank-statements',
    ready: 'text=Chưa có bản nhập sao kê ngân hàng nào.',
    role: 'ACCOUNTANT',
  },
  { at: '/reports', ready: '[data-testid="carrier-performance-ready"]', role: 'WAREHOUSE' },
  { at: '/settings/notifications', ready: 'text=Bạn chưa có thông báo nào', role: 'WAREHOUSE' },
];

for (const { at, ready, role } of merchantScreens) {
  test(`${role} loads ${at}`, async ({ page }) => {
    const me = { ...ME_BODY.data, role };
    await page.evaluate((user) => localStorage.setItem('shipde_user', JSON.stringify(user)), me);
    await serve(
      page,
      (url) => {
        switch (url.pathname) {
          case '/api/v1/me':
            return { json: { ...ME_BODY, data: me } };
          case '/api/v1/roles':
            return roleResponse(role);
          case `/api/v1/shipments/${recordId}/tracking`:
            return trackingOk(tracking({ shipment_id: recordId }));
          case '/api/v1/exceptions':
            return list([item(1, { id: recordId })]);
          case '/api/v1/exceptions/summary':
            return summary();
          case '/api/v1/exceptions/assignees':
            return assignees();
          case '/api/v1/warehouses':
            return { json: { data: [] } };
          case `/api/v1/exceptions/${recordId}`:
            return detail(item(1, { id: recordId }), 1);
          case '/api/v1/reports/dashboard':
            return dashboardOk();
          // The overview redesign (FEAT-DASH-01, 2026-12-10) reads the permitted side sections.
          case '/api/v1/cod-ledger/dashboard':
            return codOk();
          case '/api/v1/shipments':
            return shipmentsOk();
          case '/api/v1/reports/carrier-performance':
            return reportOk([]);
          case '/api/v1/users':
            return { json: pageFor({}, 0) };
          case '/api/v1/invitations':
            return { json: { data: [], meta: { total: 0 } } };
          case '/api/v1/bank-statements/imports':
          case '/api/v1/notifications':
            return { json: { data: { items: [], next_cursor: null }, meta: {} } };
          case '/api/v1/notifications/unread-count':
            return { json: { data: { unread_count: 0 } } };
          default:
            throw new Error(`Unexpected request to ${url.pathname} on ${at}`);
        }
      },
      { at, match: /\/api\/v1\// }
    );
    await expect(page.locator(ready)).toBeVisible();
  });
}

for (const platform of [true, false]) {
  test(`profile warehouse picker for ${platform ? 'Platform Admin' : 'a merchant'}`, async ({
    page,
  }) => {
    const calls = screenCalls(page);
    if (platform) await signInAsPlatformAdmin(page);
    await serve(page, () => ({ json: { data: [] } }), {
      at: '/settings/profile',
      list: '/api/v1/warehouses',
      me: platform ? PLATFORM_ME : ME_BODY.data,
    });
    await expect(page.locator('form')).toBeVisible();
    if (platform) {
      await expect(page.getByText('Kho lấy hàng mặc định')).toHaveCount(0);
      expect(calls).toEqual([]);
    } else {
      await expect(page.getByTestId('profile-warehouses-empty')).toBeVisible();
      expect(calls).toContain('GET /api/v1/warehouses');
    }
  });
}

test('catalog readers can open the carrier catalog without reading carrier accounts', async ({
  page,
}) => {
  const calls = screenCalls(page);
  await serve(
    page,
    (url) => {
      if (url.pathname === '/api/v1/roles') return roleResponse('OPS_CSKH');
      return { json: { data: [], catalog_revision: 'catalog-1' } };
    },
    {
      at: '/settings/carriers',
      me: { role: 'OPS_CSKH' },
      match: /\/api\/v1\/(roles|carrier-catalog\/)/,
    }
  );
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
  expect(calls).toEqual([]);
  await page.getByTestId('tab-catalog').click();
  await expect(page.getByText('Chưa có hãng vận chuyển nào trong danh mục')).toBeVisible();
  expect(calls.sort()).toEqual([
    'GET /api/v1/carrier-catalog/carriers',
    'GET /api/v1/carrier-catalog/fee-components',
    'GET /api/v1/carrier-catalog/statuses',
  ]);
});
