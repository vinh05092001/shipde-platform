import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { ExpectedReturn } from '@shipde/contracts';
import { EXPECTED_RETURNS_PATH } from '../src/features/expected-returns/expected-returns-api';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

const options = { list: EXPECTED_RETURNS_PATH, at: '/returns/expected' };

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import ExpectedReturnsPage from './src/app/returns/expected/page';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><ExpectedReturnsPage /></AppShell></AuthProvider>);
  };
`);

function item(n: number, over: Partial<ExpectedReturn> = {}): ExpectedReturn {
  return {
    shipment_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    order_id: `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    order_code: `DH-${1000 + n}`,
    carrier_code: n % 2 === 0 ? 'GHTK' : 'GHN',
    tracking_code: `RET${String(n).padStart(6, '0')}`,
    current_status: n % 2 === 0 ? 'RETURNED' : 'RETURNING',
    warehouse_id: 'WH-HCM-01',
    branch_id: 'BR-HCM',
    returning_since: '2026-12-03T08:00:00.000Z',
    return_record_id: null,
    expected_return_at: '2026-12-06T08:00:00.000Z',
    ...over,
  };
}

const pageReply = (
  data: ExpectedReturn[],
  page: number,
  pageSize: number,
  total: number,
  correlationId = 'returns-ok'
) => ({
  status: 200,
  json: { data, meta: { correlation_id: correlationId, page, page_size: pageSize, total } },
});

test('renders expected returns queue, paginates cleanly and passes a11y', async ({ page }) => {
  const seen = await serve(
    page,
    (url) => {
      const p = Number(url.searchParams.get('page') || '1');
      const ps = Number(url.searchParams.get('page_size') || '50');
      return pageReply(p === 1 ? [item(1), item(2)] : [item(3)], p, ps, 55);
    },
    options
  );

  await expect(page.getByTestId('expected-returns-summary')).toHaveText(
    'Trang 1/2 · 55 kiện chờ nhập hoàn'
  );
  await expect(page.getByRole('row', { name: /RET000001/ })).toContainText('Đang chuyển hoàn');
  await expect(page.getByRole('row', { name: /RET000002/ })).toContainText('Hãng báo đã hoàn');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.getByTestId('expected-returns-summary')).toHaveText(
    'Trang 2/2 · 55 kiện chờ nhập hoàn'
  );
  await expect(page.getByRole('row', { name: /RET000003/ })).toBeVisible();
  await expect(page).toHaveURL(/\?page=2$/);
  await page.goBack();
  await expect(page.getByTestId('expected-returns-summary')).toHaveText(
    'Trang 1/2 · 55 kiện chờ nhập hoàn'
  );
  expect(seen.map((u) => u.search)).toEqual([
    '?page=1&page_size=50',
    '?page=2&page_size=50',
    '?page=1&page_size=50',
  ]);
});

test('shows empty state when queue has zero parcels', async ({ page }) => {
  await serve(page, () => pageReply([], 1, 50, 0), options);
  const empty = page.getByTestId('expected-returns-empty');
  await expect(empty).toBeVisible();
  await expect(empty.getByRole('link', { name: 'Quét hàng hoàn' })).toHaveCount(0);
});

test('offers scanning when the session grants shipment:receive_return', async ({ page }) => {
  await serve(page, () => pageReply([], 1, 50, 0), {
    ...options,
    permissions: ['shipment:receive_return'],
  });
  await expect(
    page.getByTestId('expected-returns-empty').getByRole('link', { name: 'Quét hàng hoàn' })
  ).toHaveAttribute('href', '/returns/scan');
});

test('drops malformed row and recovers cleanly on retry', async ({ page }) => {
  let first = true;
  await serve(
    page,
    () => {
      if (first) {
        first = false;
        return pageReply([item(1, { current_status: 'DELIVERED' as 'RETURNING' })], 1, 50, 1);
      }
      return pageReply([item(1)], 1, 50, 1);
    },
    options
  );

  await expect(page.getByTestId('state-error')).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByRole('row', { name: /RET000001/ })).toBeVisible();
});

test('403 shows forbidden panel without leaking server detail', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), options);
  const panel = page.getByTestId('state-forbidden');
  await expect(panel).toBeVisible();
  await expect(panel).not.toContainText(SECRET);
});

test('401 ends session and displays sign-in recovery', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'UNAUTHORIZED'), options);
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});
