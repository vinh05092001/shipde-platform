import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const API_MATCH = /\/api\/v1\/carrier-address-mappings\/resolve/;

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { CarrierAddressMappingsPanel } from './src/features/carrier-address-mappings/CarrierAddressMappingsPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState(null, '', '/settings/address-mappings');
  createRoot(document.getElementById('root')).render(
    <AuthProvider><AppShell defaultOpen><CarrierAddressMappingsPanel /></AppShell></AuthProvider>
  );
};`;

registerLedgerHarness(APP);

test('resolves MAPPED and NOT_MAPPED carrier address identifiers cleanly and passes axe', async ({
  page,
}) => {
  await serve(
    page,
    (url) => {
      const ward = url.searchParams.get('ward_code');
      if (ward === '99999') {
        return {
          status: 200,
          json: {
            data: {
              status: 'NOT_MAPPED',
              reason: 'CODE_NOT_MAPPED',
              unmapped_level: 'WARD',
              carrier_code: 'GHN',
              mapping_version: 'GHN-2026-12-01',
              effective_from: '2026-12-01T00:00:00.000Z',
              effective_to: null,
              source: 'GHN master-data snapshot',
              resolved_at: '2026-12-06T02:00:00.000Z',
              province: { canonical_code: '79', carrier_identifier: '202' },
              district: { canonical_code: '760', carrier_identifier: '1442' },
              ward: { canonical_code: '99999', carrier_identifier: null },
            },
            meta: { correlation_id: 'corr-adr02-unmapped' },
          },
        };
      }
      return {
        status: 200,
        json: {
          data: {
            status: 'MAPPED',
            reason: null,
            unmapped_level: null,
            carrier_code: 'GHN',
            mapping_version: 'GHN-2026-12-01',
            effective_from: '2026-12-01T00:00:00.000Z',
            effective_to: null,
            source: 'GHN master-data snapshot',
            resolved_at: '2026-12-06T02:00:00.000Z',
            province: { canonical_code: '79', carrier_identifier: '202' },
            district: { canonical_code: '760', carrier_identifier: '1442' },
            ward: { canonical_code: '26734', carrier_identifier: '20101' },
          },
          meta: { correlation_id: 'corr-adr02-mapped' },
        },
      };
    },
    { match: API_MATCH }
  );

  await page.getByLabel('Mã tỉnh/thành (bắt buộc)').fill('79');
  await page.getByLabel('Mã quận/huyện (tùy chọn)').fill('760');
  await page.getByLabel('Mã phường/xã (tùy chọn)').fill('26734');
  await page.getByRole('button', { name: 'Tra cứu định danh hãng' }).click();

  await expect(page.getByText('Đã ánh xạ đầy đủ')).toBeVisible();
  await expect(page.getByText(/\bMAPPED\b/)).toHaveCount(0);
  await expect(page.getByText('20101')).toBeVisible();

  await page.getByLabel('Mã phường/xã (tùy chọn)').fill('99999');
  await page.getByRole('button', { name: 'Tra cứu định danh hãng' }).click();
  await expect(page.getByText(/Chưa ánh xạ: Mã địa chỉ chưa được ánh xạ/)).toBeVisible();
  await expect(page.getByText(/NOT_MAPPED|CODE_NOT_MAPPED/)).toHaveCount(0);

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });
  await page.getByLabel('Mã tỉnh/thành (bắt buộc)').fill('79');
  await page.getByRole('button', { name: 'Tra cứu định danh hãng' }).click();

  await expect(page.getByText(/order:view_create/i)).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });
  await page.getByLabel('Mã tỉnh/thành (bắt buộc)').fill('79');
  await page.getByRole('button', { name: 'Tra cứu định danh hãng' }).click();

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('shows only the links the role can open (event audit 08/12)', async ({ page }) => {
  await serve(page, () => undefined, {
    match: API_MATCH,
    permissions: ['iam:shop_config', 'order:view_create'],
  });
  await expect(page.getByRole('link', { name: 'Tạo đơn hàng' })).toHaveAttribute(
    'href',
    '/orders/new'
  );
  await expect(page.getByRole('link', { name: 'Tài khoản hãng vận chuyển' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Năng lực hãng vận chuyển' })).toHaveCount(0);
});

test('a role with carrier access also sees the carrier links', async ({ page }) => {
  await serve(page, () => undefined, {
    match: API_MATCH,
    permissions: ['iam:connect_observe_token', 'order:view_create'],
  });
  await expect(page.getByRole('link', { name: 'Tài khoản hãng vận chuyển' })).toHaveAttribute(
    'href',
    '/settings/carriers'
  );
  await expect(page.getByRole('link', { name: 'Năng lực hãng vận chuyển' })).toHaveAttribute(
    'href',
    '/settings/carriers/capabilities'
  );
});
