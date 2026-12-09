import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { DASHBOARD_APP } from './cod-dashboard-harness';
import { allow, entry, failure, list, registerLedgerHarness, serve } from './cod-ledger-harness';

// FEAT-COD-01: the ledger's carrier and delivery period live in the address. The dashboard bundle
// is used because its mount takes an address with a query (it routes /reconciliation/cod-ledger).
registerLedgerHarness(DASHBOARD_APP);
const LEDGER = '/reconciliation/cod-ledger';

/** Each request's filters, without the paging parameters. */
const filtersOf = (seen: URL[]) =>
  seen.map((url) =>
    ['carrier_code', 'from', 'to']
      .filter((key) => url.searchParams.has(key))
      .map((key) => `${key}=${url.searchParams.get(key)}`)
      .join('&')
  );

test('carrier and period are written to the URL and restored by Back and Forward', async ({
  page,
}) => {
  const seen = await serve(page, () => list([entry(1)]), { at: LEDGER });
  const form = page.getByRole('form', { name: 'Lọc sổ COD' });
  await expect(page.getByTestId('ledger-table')).toBeVisible();
  await expect(form.getByRole('button', { name: 'Xóa bộ lọc' })).toHaveCount(0);

  await form.getByLabel('Hãng vận chuyển').selectOption('GHN');
  await expect(page).toHaveURL(/\/reconciliation\/cod-ledger\?carrier_code=GHN$/);
  await form.getByLabel('Giao từ').fill('2026-11-01');
  await form.getByLabel('Giao đến').fill('2026-11-30');
  await page.getByTestId('cod-period-apply').click();
  await expect(page).toHaveURL(/\?carrier_code=GHN&from=2026-11-01&to=2026-11-30$/);
  await expect(page.getByTestId('ledger-table')).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\?carrier_code=GHN$/);
  await expect(form.getByLabel('Giao từ')).toHaveValue('');
  await expect(form.getByLabel('Hãng vận chuyển')).toHaveValue('GHN');
  await expect(page.getByTestId('ledger-table')).toBeVisible();
  await page.goBack();
  await expect(form.getByLabel('Hãng vận chuyển')).toHaveValue('');
  await expect(page.getByTestId('ledger-table')).toBeVisible();
  // Let the first Forward be answered, so the second does not abort its request.
  const carrierOnly = page.waitForResponse((r) => r.url().endsWith('carrier_code=GHN'));
  await page.goForward();
  await carrierOnly;
  await page.goForward();
  await expect(form.getByLabel('Giao từ')).toHaveValue('2026-11-01');
  await expect(form.getByLabel('Giao đến')).toHaveValue('2026-11-30');
  await expect(form.getByLabel('Hãng vận chuyển')).toHaveValue('GHN');
  await expect(page.getByTestId('ledger-table')).toBeVisible();

  await form.getByRole('button', { name: 'Xóa bộ lọc' }).click();
  await expect(page).toHaveURL(/\/reconciliation\/cod-ledger$/);
  await expect(page.getByTestId('ledger-table')).toBeVisible();
  await expect(form.getByLabel('Giao từ')).toHaveValue('');
  expect(filtersOf(seen).at(-1)).toBe('');
  expect(filtersOf(seen)).toContain('carrier_code=GHN&from=2026-11-01&to=2026-11-30');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('a ledger URL opens with its filters, keeps unrelated parameters and drops invalid ones', async ({
  page,
}) => {
  const seen = await serve(page, () => list([entry(1)]), {
    at: `${LEDGER}?merchant_id=other-shop&carrier_code=GHN&from=2026-11-01&to=2026-11-30`,
  });
  const form = page.getByRole('form', { name: 'Lọc sổ COD' });
  await expect(page.getByTestId('ledger-table')).toBeVisible();
  await expect(form.getByLabel('Hãng vận chuyển')).toHaveValue('GHN');
  await expect(form.getByLabel('Giao từ')).toHaveValue('2026-11-01');
  await expect(form.getByLabel('Giao đến')).toHaveValue('2026-11-30');
  expect(filtersOf(seen)).toEqual(['carrier_code=GHN&from=2026-11-01&to=2026-11-30']);
  await form.getByLabel('Hãng vận chuyển').selectOption('');
  await expect(page).toHaveURL(/\?merchant_id=other-shop&from=2026-11-01&to=2026-11-30$/);
});

test('an unknown carrier or a half period in the URL opens the whole ledger', async ({ page }) => {
  const seen = await serve(page, () => list([entry(1)]), {
    at: `${LEDGER}?carrier_code=VTP&from=2026-11-01`,
  });
  await expect(page.getByTestId('ledger-table')).toBeVisible();
  expect(filtersOf(seen)).toEqual(['']);
});

test('a carrier change keeps typed dates as a draft and applies only the applied period', async ({
  page,
}) => {
  const seen = await serve(page, () => list([entry(1)]), { at: LEDGER });
  const form = page.getByRole('form', { name: 'Lọc sổ COD' });
  await expect(page.getByTestId('ledger-table')).toBeVisible();
  await form.getByLabel('Giao từ').fill('2026-11-01');
  await form.getByLabel('Hãng vận chuyển').selectOption('GHTK');
  await expect(page).toHaveURL(/\?carrier_code=GHTK$/);
  await expect(form.getByLabel('Giao từ')).toHaveValue('2026-11-01');
  expect(filtersOf(seen)).toEqual(['', 'carrier_code=GHTK']);
});

test('a filter answered only after a retry is still written to the URL', async ({ page }) => {
  allow(page, 503);
  let ghn = 0;
  await serve(
    page,
    (url) => {
      if (url.searchParams.get('carrier_code') !== 'GHN') return list([entry(1)]);
      ghn += 1;
      return ghn === 1 ? failure(503, 'SERVICE_UNAVAILABLE') : list([entry(2)]);
    },
    { at: LEDGER }
  );
  await expect(page.getByTestId('ledger-table')).toBeVisible();
  await page.getByLabel('Hãng vận chuyển').selectOption('GHN');
  await page.getByRole('button', { name: /Thử lại/ }).click();
  await expect(page.getByTestId('ledger-table')).toBeVisible();
  await expect(page).toHaveURL(/\/reconciliation\/cod-ledger\?carrier_code=GHN$/);
});
