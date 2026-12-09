import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { CarrierAccountCircuits } from '@shipde/contracts';
import { CARRIER_CIRCUITS_PATH } from '../src/features/carrier-isolation/carrier-isolation-api';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

const ACC_OPEN = '11111111-2222-4333-8444-555555555555';
const ACC_CLOSED = '22222222-3333-4444-8555-666666666666';

const options = { list: CARRIER_CIRCUITS_PATH, at: '/settings/carriers/isolation' };

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import CarrierIsolationPage from './src/app/settings/carriers/isolation/page';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><CarrierIsolationPage /></AppShell></AuthProvider>);
  };
`);

function sampleAccounts(): CarrierAccountCircuits[] {
  return [
    {
      carrier_account_id: ACC_OPEN,
      carrier_code: 'GHN',
      state: 'OPEN',
      circuits: [
        {
          capability: 'CREATE_SHIPMENT',
          state: 'OPEN',
          consecutive_failures: 5,
          in_flight: 0,
          retry_after_seconds: 22,
        },
      ],
    },
    {
      carrier_account_id: ACC_CLOSED,
      carrier_code: 'GHTK',
      state: 'CLOSED',
      circuits: [],
    },
  ];
}

const reply = (
  data: CarrierAccountCircuits[],
  page = 1,
  pageSize = 50,
  correlationId = 'isolation-ok'
) => ({
  status: 200,
  json: { data, meta: { correlation_id: correlationId, page, page_size: pageSize } },
});

test('displays tripped account isolated from healthy account and passes a11y', async ({ page }) => {
  await serve(page, () => reply(sampleAccounts()), options);

  await expect(page.getByTestId('isolation-total')).toHaveText('2');
  await expect(page.getByTestId('isolation-open')).toHaveText('1');
  await expect(page.getByTestId('isolation-closed')).toHaveText('1');
  await expect(page.getByTestId(`isolation-account-${ACC_OPEN}`)).toContainText('CREATE_SHIPMENT');
  await expect(page.getByTestId(`isolation-account-${ACC_OPEN}`)).toContainText('22 giây');
  await expect(page.getByTestId(`isolation-account-${ACC_CLOSED}`)).toContainText(
    'Mọi nghiệp vụ đều đang ở trạng thái bình thường'
  );

  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('shows empty state when scope has no carrier accounts', async ({ page }) => {
  await serve(page, () => reply([]), options);
  await expect(page.getByTestId('isolation-empty')).toBeVisible();
});

test('drops invalid OPEN account without circuits and recovers on retry', async ({ page }) => {
  let first = true;
  await serve(
    page,
    () => {
      if (first) {
        first = false;
        return reply([{ ...sampleAccounts()[0], circuits: [] }]);
      }
      return reply(sampleAccounts());
    },
    options
  );

  await expect(page.getByTestId('state-error')).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('isolation-open')).toHaveText('1');
});

test('403 shows forbidden panel without leaking detail', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), options);
  const panel = page.getByTestId('state-forbidden');
  await expect(panel).toBeVisible();
  await expect(panel).not.toContainText(SECRET);
});

test('401 ends session and shows sign-in recovery', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'UNAUTHORIZED'), options);
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});

test('keeps the page size in the address across Back and Forward', async ({ page }) => {
  const echo = (url: URL) => reply(sampleAccounts(), 1, Number(url.searchParams.get('page_size')));
  const seen = await serve(page, echo, {
    ...options,
    at: `${options.at}?tab=x&page_size=7`,
  });
  const size = page.getByLabel('Mỗi trang');
  await expect(page.getByTestId('isolation-total')).toHaveText('2');
  await expect(size).toHaveValue('50');
  await expect(page.getByRole('button', { name: 'Xóa bộ lọc' })).toHaveCount(0);

  await size.selectOption('20');
  await expect(page).toHaveURL(/\?tab=x&page_size=20$/);
  await expect(page.getByRole('button', { name: 'Xóa bộ lọc' })).toBeVisible();
  await page.goBack();
  await expect(size).toHaveValue('50');
  await page.goForward();
  await expect(size).toHaveValue('20');

  await page.getByRole('button', { name: 'Xóa bộ lọc' }).click();
  await expect(page).toHaveURL(/\?tab=x$/);
  await expect(size).toHaveValue('50');
  expect(seen.map((url) => url.searchParams.get('page_size'))).toEqual([
    '50',
    '20',
    '50',
    '20',
    '50',
  ]);
});

test('opens a page-size address with one scoped request', async ({ page }) => {
  const seen = await serve(page, () => reply(sampleAccounts(), 1, 100), {
    ...options,
    at: `${options.at}?page_size=100`,
  });
  await expect(page.getByTestId('isolation-total')).toHaveText('2');
  await expect(page.getByLabel('Mỗi trang')).toHaveValue('100');
  expect(seen.map((url) => url.search)).toEqual(['?page=1&page_size=100']);
});
