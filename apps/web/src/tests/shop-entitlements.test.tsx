import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BranchManagementView } from '@/components/BranchManagementView';
import { WarehouseManagementView } from '@/components/WarehouseManagementView';
import { getNavigation } from '@/components/shell/navigation';
import { FAILURE_TEXT } from '@/features/carriers/accounts/form';
import {
  inactiveShopMessage,
  isCapability,
  sourceText,
  usageText,
} from '@/features/shop-entitlements/admin-labels';
import {
  capabilityOn,
  entitlementsOf,
  limitMessage,
  ShopEntitlementsContext,
  UNKNOWN_ENTITLEMENTS,
  type ShopEntitlements,
} from '@/features/shop-entitlements/shop-entitlements';

// FEAT-ADM-06: console hiding of disabled capabilities and the reached-limit message.
const ALL = [
  'order:view_create',
  'shipment:track_exceptions',
  'reconciliation:import_settlement_bank',
  'iam:shop_config',
  'iam:manage_users',
];

describe('FEAT-ADM-06 /me entitlements', () => {
  it('keeps only well-formed capabilities and limits; anything else is unknown', () => {
    assert.deepEqual(entitlementsOf(null), UNKNOWN_ENTITLEMENTS);
    assert.deepEqual(
      entitlementsOf({ capabilities: null, shop_limits: null }),
      UNKNOWN_ENTITLEMENTS
    );
    const e = entitlementsOf({
      capabilities: { BULK_IMPORT: false, CLAIMS: 'no', DATA_EXPORT: true },
      shop_limits: {
        max_branches: { limit: 2, used: 2, reached: true },
        max_warehouses: { limit: -1, used: 0, reached: false },
      },
    });
    assert.deepEqual(e.capabilities, { BULK_IMPORT: false, DATA_EXPORT: true });
    assert.deepEqual(e.limits, { max_branches: { limit: 2, used: 2, reached: true } });
    // Only an explicit false hides; unknown or missing capabilities show.
    assert.equal(capabilityOn(e, 'BULK_IMPORT'), false);
    assert.equal(capabilityOn(e, 'CLAIMS'), true);
    assert.equal(capabilityOn(UNKNOWN_ENTITLEMENTS, 'BULK_IMPORT'), true);
    assert.equal(
      limitMessage(e, 'max_branches'),
      'Đã đạt hạn mức 2 chi nhánh. Liên hệ quản trị nền tảng để nâng hạn mức.'
    );
    assert.equal(limitMessage(e, 'max_warehouses'), null);
  });

  it('hides the nav entry of each disabled capability and nothing else', () => {
    const hrefs = (caps?: Parameters<typeof getNavigation>[2]) =>
      getNavigation(ALL, 'OWNER', caps).map((t) => t.href);
    const full = hrefs();
    for (const href of [
      '/orders/source-imports',
      '/settings/imports',
      '/settings/exports',
      '/settings/routing-policy',
      '/reports',
      '/reconciliation/bank-statements',
    ])
      assert.ok(full.includes(href), href);
    assert.deepEqual(hrefs(null), full);
    const off = hrefs({
      BULK_IMPORT: false,
      DATA_EXPORT: false,
      AUTO_ROUTING: false,
      CARRIER_PERFORMANCE_READ: false,
      COD_BANK_RECONCILIATION: false,
      CLAIMS: false,
    });
    assert.deepEqual(full.filter((h) => !off.includes(h)).sort(), [
      '/orders/source-imports',
      '/reconciliation/bank-statements',
      '/reports',
      '/settings/exports',
      '/settings/imports',
      '/settings/routing-policy',
    ]);
  });

  it('a reached limit disables the create buttons and shows the limit message', () => {
    const reached: ShopEntitlements = {
      capabilities: null,
      limits: {
        max_branches: { limit: 1, used: 1, reached: true },
        max_warehouses: { limit: 3, used: 4, reached: true },
      },
    };
    const render = (el: React.ReactElement, value: ShopEntitlements) =>
      renderToStaticMarkup(
        <ShopEntitlementsContext.Provider value={value}>{el}</ShopEntitlementsContext.Provider>
      );
    const branches = render(<BranchManagementView canEdit branches={[]} />, reached);
    assert.match(branches, /Đã đạt hạn mức 1 chi nhánh\./);
    assert.match(branches, /data-testid="create-branch-button"[^>]*disabled=""/);
    const warehouses = render(<WarehouseManagementView canEdit warehouses={[]} />, reached);
    assert.match(warehouses, /Đã đạt hạn mức 3 kho\./);
    assert.match(warehouses, /data-testid="create-warehouse-button"[^>]*disabled=""/);
    const open = render(<BranchManagementView canEdit branches={[]} />, UNKNOWN_ENTITLEMENTS);
    assert.doesNotMatch(open, /shop-limit-message/);
    assert.doesNotMatch(open, /data-testid="create-branch-button"[^>]*disabled=""/);
  });

  it('a carrier-account limit refusal has its own fixed text', () => {
    assert.match(FAILURE_TEXT.limit_reached, /hạn mức tài khoản hãng/);
  });
});

describe('FEAT-ADM-06 admin page helpers', () => {
  const base = {
    capability_id: 'CLAIMS' as const,
    enabled: false,
    default_enabled: true,
    source: 'explicit' as const,
    version: 2,
    override: { enabled: false, effective_until: null, lapsed: false },
  };

  it('validates a capability state and describes its source', () => {
    assert.ok(isCapability(base, 'CLAIMS'));
    assert.ok(!isCapability(base, 'BULK_IMPORT'));
    assert.ok(!isCapability({ ...base, override: null }, 'CLAIMS'));
    assert.ok(!isCapability({ ...base, version: -1 }, 'CLAIMS'));
    assert.equal(sourceText(base), 'Đặt riêng, không thời hạn');
    assert.equal(
      sourceText({ ...base, source: 'default', version: 0, override: null, enabled: true }),
      'Mặc định (mở)'
    );
    assert.match(
      sourceText({
        ...base,
        override: { ...base.override, effective_until: '2027-01-01T00:00:00Z' },
      }),
      /^Đặt riêng đến /
    );
    assert.match(
      sourceText({
        ...base,
        source: 'default',
        enabled: true,
        override: { enabled: false, effective_until: '2026-01-01T00:00:00Z', lapsed: true },
      }),
      /^Đặt riêng đã hết hạn .*đang theo mặc định \(mở\)$/
    );
  });

  it('shows usage next to each limit', () => {
    assert.equal(usageText(3, 5), 'đang dùng 3 / hạn mức 5');
    assert.equal(usageText(3, null), 'đang dùng 3 / không giới hạn');
  });

  it('names only a verified inactive lifecycle state in the refusal', () => {
    assert.match(inactiveShopMessage('CLOSED'), /Đã đóng/);
    assert.match(inactiveShopMessage('SUSPENDED'), /Tạm khóa/);
    assert.match(inactiveShopMessage('RESTRICTED'), /Hạn chế/);
    for (const state of [undefined, 'ACTIVE', 'unexpected server text']) {
      assert.equal(
        inactiveShopMessage(state),
        'Không thể xem hoặc thay đổi quyền và hạn mức của cửa hàng.'
      );
    }
  });
});
