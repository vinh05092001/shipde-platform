import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { sep } from 'node:path';
import { describe, it } from 'node:test';
import {
  deriveBreadcrumbs,
  getAccountTargets,
  getNavigation,
  sectionDestination,
} from '../components/shell/navigation';

const ALL_PERMS = [
  'order:view',
  'order:view_create',
  'shipment:create_update',
  'shipment:quote_carrier',
  'shipment:track_exceptions',
  'shipment:receive_return',
  'reconciliation:run_review_audit',
  'reconciliation:view_audit',
  'reconciliation:view_contract_rates',
  'reconciliation:import_settlement_bank',
  'reconciliation:allocate_bank_receipt',
  'claim:verify_submit',
  'iam:shop_view',
  'iam:shop_config',
  'iam:manage_users',
  'iam:connect_observe_token',
  'support:request_read',
  'support:request_create',
  'audit:view',
] as const;

it('names every app page in the breadcrumb, including direct visits with an empty menu', () => {
  const files = readdirSync(new URL('../app/', import.meta.url), {
    recursive: true,
    encoding: 'utf8',
  });
  const routes = files
    .map((file) => file.split(sep))
    .filter((parts) => parts.at(-1) === 'page.tsx')
    .map(
      (parts) =>
        '/' +
        parts
          .slice(0, -1)
          .filter((part) => !part.startsWith('('))
          .join('/')
    );
  assert.ok(routes.includes('/settings/carriers'));

  for (const route of routes) {
    const path = route.replace(/\[[^/]+\]/g, 'record-123');
    const crumbs = deriveBreadcrumbs(path, '', []);
    assert.deepEqual(crumbs[0], { label: 'Ship Dễ', href: '/' }, route);
    assert.ok(crumbs.length >= 2, route);
    for (const { label, href } of crumbs.slice(1)) {
      assert.ok(label.trim(), route);
      assert.ok(!['Trang hiện tại', 'Không tìm thấy trang'].includes(label), route);
      assert.ok(!label.includes('record-123'), route);
      assert.equal(href, undefined, route);
    }
    if (path === route) assert.notEqual(crumbs.at(-1)?.label, 'Chi tiết', route);
  }
});

it('uses the carrier menu label on the canonical settings page', () => {
  assert.deepEqual(deriveBreadcrumbs('/settings/carriers', '', []), [
    { label: 'Ship Dễ', href: '/' },
    { label: 'Cấu hình' },
    { label: 'Tài khoản hãng' },
  ]);
});

it('names a legacy view from its destination and a shipment action from its page', () => {
  const labels = (path: string, query = '') =>
    deriveBreadcrumbs(path, query, []).map((c) => c.label);
  assert.deepEqual(labels('/', 'view=shipments&period=7d'), ['Ship Dễ', 'Đơn hàng', 'Vận đơn']);
  assert.deepEqual(labels('/shipments/record-123/carrier-switch'), [
    'Ship Dễ',
    'Đơn hàng',
    'Vận đơn',
    'Đổi hãng vận chuyển',
  ]);
});

describe('AppShell navigation targets (FEAT-DASH-01 Slice B2)', () => {
  it('exposes unique ids and hrefs across all permitted targets', () => {
    const items = getNavigation(ALL_PERMS, 'OWNER');
    const ids = items.map((t) => t.id);
    const hrefs = items.map((t) => t.href);
    assert.equal(new Set(ids).size, ids.length, 'duplicate navigation id');
    assert.equal(new Set(hrefs).size, hrefs.length, 'duplicate navigation href');
  });

  it('surfaces newly wired operational, reconciliation, and settings routes with proper RBAC gating', () => {
    const orderItems = getNavigation(['order:view_create']).map((t) => t.href);
    assert.ok(orderItems.includes('/orders/ingestions'));
    assert.ok(orderItems.includes('/orders/source-imports'));
    assert.ok(orderItems.includes('/orders/validate'));

    const quoteItems = getNavigation(['shipment:quote_carrier']).map((t) => t.href);
    assert.ok(quoteItems.includes('/shipping-options/quotes'));
    assert.ok(quoteItems.includes('/shipping-options/routing-decision'));
    assert.ok(quoteItems.includes('/shipping-options/recommendation-breakdown'));

    const reconItems = getNavigation(['reconciliation:run_review_audit']).map((t) => t.href);
    assert.ok(reconItems.includes('/reconciliation/rates'));
    assert.ok(reconItems.includes('/reconciliation/settlement-periods'));
    assert.ok(!reconItems.includes('/reconciliation/periods'));
    assert.ok(reconItems.includes('/reconciliation/settlement-thresholds'));
    assert.ok(reconItems.includes('/reconciliation/waybill-matches'));

    const auditOnlyItems = getNavigation(['reconciliation:view_audit']).map((t) => t.href);
    assert.ok(!auditOnlyItems.includes('/reconciliation/settlement-periods'));

    const cfgItems = getNavigation(['iam:shop_config']).map((t) => t.href);
    assert.ok(cfgItems.includes('/settings/address-mappings'));
    assert.ok(cfgItems.includes('/settings/privacy'));
    assert.ok(cfgItems.includes('/settings/support-access'));
  });

  it('derives accurate breadcrumbs for newly linked routes and nested subroutes', () => {
    const permitted = getNavigation(ALL_PERMS, 'OWNER');
    const trackingCrumbs = deriveBreadcrumbs('/tracking', '', permitted);
    assert.deepEqual(
      trackingCrumbs.map((c) => c.label),
      ['Ship Dễ', 'Đơn hàng', 'Tra cứu vận đơn']
    );

    const nestedCrumbs = deriveBreadcrumbs('/reconciliation/rates/documents/doc-1', '', permitted);
    assert.deepEqual(
      nestedCrumbs.map((c) => c.label),
      [
        'Ship Dễ',
        'Đối soát',
        'Bảng giá & chính sách',
        'Tài liệu hợp đồng cước vận chuyển',
        'Chi tiết',
      ]
    );

    const periodsCrumbs = deriveBreadcrumbs('/reconciliation/settlement-periods', '', permitted);
    assert.deepEqual(
      periodsCrumbs.map((c) => c.label),
      ['Ship Dễ', 'Đối soát', 'Đóng / mở kỳ đối soát']
    );
  });
});

it('resolves section indexes using only destinations permitted by the shell', () => {
  const destination = (
    section: Parameters<typeof sectionDestination>[0],
    ...permissions: string[]
  ) => sectionDestination(section, getNavigation(permissions));
  assert.equal(destination('orders', 'order:view_create'), '/orders/new');
  assert.equal(destination('orders', 'order:view'), '/orders');
  // No shipment list read exists: the shipment section never opens the order list (10/12).
  assert.equal(destination('shipments', 'order:view'), undefined);
  assert.equal(destination('shipments', 'shipment:print_handover'), '/shipments/labels');
  assert.equal(destination('shipments', 'shipment:track_exceptions'), '/tracking');
  assert.equal(
    destination('shipments', 'order:view', 'shipment:print_handover', 'shipment:track_exceptions'),
    '/tracking'
  );
  assert.equal(destination('returns', 'shipment:receive_return'), '/returns/expected');
  assert.equal(
    destination('reconciliation', 'reconciliation:run_review_audit'),
    '/reconciliation/cod-dashboard'
  );
  assert.equal(
    destination('reconciliation', 'reconciliation:view_audit'),
    '/reconciliation/audit-dashboard'
  );
  for (const section of ['orders', 'shipments', 'returns', 'reconciliation'] as const)
    assert.equal(destination(section, 'iam:manage_users'), undefined);
});

describe('QA 09/12 navigation fixes', () => {
  const WAREHOUSE = [
    'support:request_read',
    'support:request_create',
    'order:view',
    'order:view_create',
    'shipment:print_handover',
    'shipment:receive_return',
    'shipment:track_exceptions',
  ];
  const ACCOUNTANT = [
    'support:request_read',
    'order:view',
    'shipment:quote_carrier',
    'reconciliation:view_contract_rates',
    'reconciliation:import_settlement_bank',
    'reconciliation:run_review_audit',
    'reconciliation:allocate_bank_receipt',
    'claim:verify_submit',
    'audit:view',
  ];
  const hrefs = (...args: Parameters<typeof getNavigation>) =>
    getNavigation(...args).map((t) => t.href);

  it('gives the warehouse pickups and return scan entries with real breadcrumbs (P1)', () => {
    const items = getNavigation(WAREHOUSE, 'WAREHOUSE');
    assert.ok(items.some((t) => t.href === '/pickups'));
    assert.ok(items.some((t) => t.href === '/returns/scan'));
    assert.ok(!hrefs(['order:view']).includes('/pickups'));
    assert.ok(!hrefs(['order:view']).includes('/returns/scan'));
    const labels = (path: string) => deriveBreadcrumbs(path, '', items).map((c) => c.label);
    assert.deepEqual(labels('/pickups'), ['Ship Dễ', 'Vận hành giao hàng', 'Yêu cầu lấy hàng']);
    assert.deepEqual(labels('/pickups/new'), [
      'Ship Dễ',
      'Vận hành giao hàng',
      'Yêu cầu lấy hàng',
      'Tạo yêu cầu lấy hàng',
    ]);
    assert.deepEqual(labels('/pickups/p-1/handover').at(-2), 'Yêu cầu lấy hàng');
    assert.deepEqual(labels('/returns/scan'), ['Ship Dễ', 'Vận hành giao hàng', 'Quét hàng hoàn']);
    for (const path of ['/pickups', '/pickups/new', '/returns/scan'])
      assert.ok(!labels(path).includes('Trang hiện tại'), path);
  });

  it('hides shop-wide entries from a scoped member and keeps them for a shop-wide one (P2)', () => {
    const scoped = { customRoleId: null, storeScopes: ['b-1'], warehouseScopes: ['w-1'] };
    const allStores = { customRoleId: null, storeScopes: ['*'], warehouseScopes: ['w-1'] };
    const shopWide = { customRoleId: null, storeScopes: ['*'], warehouseScopes: ['*'] };

    const scopedItems = hrefs(ACCOUNTANT, 'ACCOUNTANT', null, scoped);
    assert.ok(!scopedItems.includes('/settings/billing'));
    assert.ok(!scopedItems.includes('/admin/audit'));
    assert.ok(!scopedItems.includes('/settings/exports'));
    assert.ok(scopedItems.includes('/reconciliation/cod-ledger'));

    const branchItems = hrefs(ACCOUNTANT, 'ACCOUNTANT', null, allStores);
    assert.ok(!branchItems.includes('/settings/billing'), 'billing also needs every warehouse');
    assert.ok(branchItems.includes('/admin/audit'));
    assert.ok(branchItems.includes('/settings/exports'));

    const wideItems = hrefs(ACCOUNTANT, 'ACCOUNTANT', null, shopWide);
    for (const href of ['/settings/billing', '/admin/audit', '/settings/exports'])
      assert.ok(wideItems.includes(href), href);

    // The system owner passes whatever the scope columns hold; a custom-role owner is not billing's.
    const owner = hrefs(ALL_PERMS, 'OWNER', null, { customRoleId: null, storeScopes: [] });
    assert.ok(owner.includes('/settings/billing') && owner.includes('/admin/audit'));
    const customOwner = hrefs(ALL_PERMS, 'OWNER', null, { customRoleId: 'r-1', storeScopes: [] });
    assert.ok(!customOwner.includes('/settings/billing'));
    assert.ok(customOwner.includes('/admin/audit'));

    // Export history still opens for a scoped user manager: only the audit-log share needs `*`.
    const manager = hrefs(['iam:manage_users'], 'OPS_CSKH', null, scoped);
    assert.ok(manager.includes('/settings/exports'));

    // FEAT-ADM-06 capability hiding still applies on top of the scope rule.
    assert.ok(
      !hrefs(ACCOUNTANT, 'ACCOUNTANT', { DATA_EXPORT: false }, shopWide).includes(
        '/settings/exports'
      )
    );
    assert.ok(
      hrefs(ACCOUNTANT, 'ACCOUNTANT', { DATA_EXPORT: true }, shopWide).includes('/settings/exports')
    );
    assert.ok(
      !hrefs(ACCOUNTANT, 'ACCOUNTANT', { DATA_EXPORT: true }, scoped).includes('/settings/exports')
    );

    // Without a context the menu follows permissions only, as before.
    assert.ok(hrefs(ACCOUNTANT, 'ACCOUNTANT').includes('/settings/billing'));
  });

  it('keeps the onboarding wizard and the notification center to the roles that can use them', () => {
    const account = (role?: string) => getAccountTargets(role).map((t) => t.href);
    assert.ok(account('OWNER').includes('/onboarding'));
    for (const role of [
      'OPS_CSKH',
      'WAREHOUSE',
      'ACCOUNTANT',
      'FINANCE',
      'PLATFORM_ADMIN',
      undefined,
    ])
      assert.ok(!account(role).includes('/onboarding'), String(role));
    assert.ok(!account('PLATFORM_ADMIN').includes('/settings/notifications'));
    assert.ok(account('WAREHOUSE').includes('/settings/notifications'));
    assert.ok(!hrefs([], 'PLATFORM_ADMIN').includes('/settings/notifications'));
  });

  it('offers search to members who can read what it returns (P3)', () => {
    assert.ok(hrefs(WAREHOUSE, 'WAREHOUSE').includes('/search'));
    assert.ok(hrefs(ACCOUNTANT, 'ACCOUNTANT').includes('/search'));
    assert.ok(hrefs(['search:tenant_wide']).includes('/search'));
    assert.ok(!hrefs(['iam:manage_users']).includes('/search'));
    assert.ok(!hrefs([], 'PLATFORM_ADMIN').includes('/search'));
  });
});
