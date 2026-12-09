import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  deriveBreadcrumbs,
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
      ['Ship Dễ', 'Đối soát', 'Bảng giá & chính sách', 'Chi tiết']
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
  assert.equal(destination('shipments', 'order:view'), '/orders');
  assert.equal(destination('shipments', 'shipment:print_handover'), '/shipments/labels');
  assert.equal(destination('shipments', 'shipment:track_exceptions'), undefined);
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
