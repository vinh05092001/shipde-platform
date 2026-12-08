import { expect, test } from '@playwright/test';
import { registerLedgerHarness, serve } from './cod-ledger-harness';

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { AuthProvider } from './src/context/AuthContext';
  import { Overview } from './src/features/admin-overview/Overview';
  window.mountLedger = () => createRoot(document.getElementById('root')).render(
    <AuthProvider><Overview token="session-token" /></AuthProvider>
  );
`);

test('account total links to the platform role counts even when the shop page is empty', async ({
  page,
}) => {
  await serve(
    page,
    () => ({
      json: {
        data: {
          shops_by_status: {},
          users_by_role: { OWNER: 4, PLATFORM_ADMIN: 1, OPS_CSKH: 12, WAREHOUSE: 3, ACCOUNTANT: 2 },
          registrations: [{ start: '2026-12-01', count: 0 }],
          shops: [],
          next_after: null,
        },
      },
    }),
    { list: '/api/v1/admin/overview' }
  );
  await expect(page.getByText('Tài khoản', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tổng quan');
  const total = page.getByRole('link', { name: '22 tài khoản' });
  await total.click();
  await expect(page).toHaveURL(/#accounts-by-shop$/);
  const roles = page.getByRole('row', { name: /Toàn nền tảng/ });
  await expect(roles).toContainText('Quản trị nền tảng · 1');
  await expect(roles).toContainText('CSKH / Vận hành · 12');
  await expect(page.getByText('Chưa có cửa hàng đăng ký.')).toBeVisible();
});
