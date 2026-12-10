import { expect, test } from '@playwright/test';
import { registerLedgerHarness, serve } from './cod-ledger-harness';

registerLedgerHarness(`import React from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider } from './src/context/AuthContext';
import Page from './src/app/admin/page';
window.mountLedger = () => {
  history.replaceState(null, '', '/admin');
  createRoot(document.getElementById('root')).render(<AuthProvider><Page /></AuthProvider>);
};`);

test('registration periods retain zero counts and clearing filters restores the default window', async ({
  page,
}) => {
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ role: 'PLATFORM_ADMIN' }));
    localStorage.setItem('shipde_merchant', 'null');
  });
  const seen = await serve(
    page,
    (url) => ({
      json: {
        data: {
          shops_by_status: { active: 3 },
          users_by_role: { OWNER: 3 },
          registrations: [
            { start: '2026-12-01', count: 0 },
            { start: '2026-12-08', count: 3 },
          ],
          shops: [
            url.searchParams.has('after')
              ? { id: 'shop-b', name: 'Cửa hàng B', users_by_role: { OWNER: 1 } }
              : { id: 'shop-a', name: 'Cửa hàng A', users_by_role: { OWNER: 2 } },
          ],
          next_after: url.searchParams.has('after') ? null : 'shop-a',
        },
      },
    }),
    { list: '/api/v1/admin/overview' }
  );
  await expect(page.getByRole('img', { name: /đăng ký theo kỳ/i })).toBeVisible();
  await page.getByRole('button', { name: 'Chi tiết đăng ký theo kỳ' }).click();
  await expect(page.getByRole('row', { name: '01/12/2026 0' })).toBeVisible();
  await expect(page.getByRole('row', { name: '08/12/2026 3' })).toBeVisible();
  await page.getByRole('button', { name: 'Chi tiết đăng ký theo kỳ' }).click();
  await expect(page.getByRole('table', { name: 'Chi tiết đăng ký theo kỳ' })).toBeHidden();
  await page.getByRole('button', { name: 'Trang tiếp' }).click();
  await expect(page.getByRole('rowheader', { name: 'Cửa hàng B' })).toBeVisible();
  await page.getByLabel('Kỳ đăng ký', { exact: true }).selectOption('7');
  await expect(page.getByRole('rowheader', { name: 'Cửa hàng A' })).toBeVisible();
  await page.getByLabel('Nhóm theo', { exact: true }).selectOption('day');
  await expect(page.getByRole('list', { name: 'Bộ lọc đang áp dụng' })).toContainText(
    '7 ngày gần nhất'
  );
  await page.getByRole('button', { name: 'Trang tiếp' }).click();
  await expect(page.getByRole('rowheader', { name: 'Cửa hàng B' })).toBeVisible();
  await page.getByRole('button', { name: 'Xóa lọc' }).click();
  await expect(page.getByRole('rowheader', { name: 'Cửa hàng A' })).toBeVisible();
  await expect.poll(() => seen.at(-1)?.searchParams.get('group')).toBe('week');
  const query = seen.at(-1)!.searchParams;
  expect(Date.parse(query.get('to')!) - Date.parse(query.get('from')!)).toBe(29 * 86400000);
  await expect(page.getByRole('button', { name: 'Xóa lọc' })).toHaveCount(0);
});
