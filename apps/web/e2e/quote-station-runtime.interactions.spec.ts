import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { problems, serve } from './cod-ledger-harness';
import {
  options,
  option,
  available,
  base,
  registerComparisonHarness,
} from './quote-comparison-fixtures';
import { mockStations, mockStationConfig, warehouses } from './quote-station-fixtures';

registerComparisonHarness();
test.beforeEach(async ({ page }) => {
  await warehouses(page);
  await mockStations(page);
});

test('runtime embed key enables a map only on demand; a station flag change shows locator', async ({
  page,
}) => {
  const browserKey = randomBytes(25).toString('hex');
  await mockStations(page, ['list', 'disabled']);
  await mockStationConfig(page, true, browserKey);
  await page.route('https://www.google.com/maps/embed/**', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<title>Map fixture</title>',
    })
  );
  await serve(
    page,
    () => ({ json: { data: { ...base, results: [available], options: [option] } } }),
    options
  );
  await page.getByRole('button', { name: 'So sánh', exact: true }).click();
  const choose = page.getByRole('button', { name: 'Chọn', exact: true });
  await choose.click();
  await expect(page.locator('iframe')).toHaveCount(0);
  const embedURL =
    'https://www.google.com/maps/embed/v1/place?key=' +
    browserKey +
    '&q=10,106&region=VN&language=vi&zoom=16';
  const frameRequest = page.waitForRequest(embedURL);
  await page.getByRole('button', { name: 'Xem bản đồ' }).first().click();
  expect((await frameRequest).url()).toBe(embedURL);
  await expect(page.locator('iframe')).toHaveAttribute('src', embedURL);

  // The harness rejects foreign requests by default. Consume exactly the one intercepted fake
  // embed request; any unrelated request or duplicate remains an error.
  await expect.poll(() => problems.get(page)!.list.includes('foreign: ' + embedURL)).toBe(true);
  const feedback = problems.get(page)!.list;
  feedback.splice(feedback.indexOf('foreign: ' + embedURL), 1);
  // Config is still on, but the backend switched off after the config GET.
  await page.getByRole('button', { name: 'Tự mang ra bưu cục', exact: true }).click();
  await choose.click();
  await expect(page.getByText('Tra cứu bưu cục đang tắt')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Tra cứu trên trang GHN' })).toBeVisible();
  await expect(page.locator('iframe')).toHaveCount(0);
});

test('off in UI config skips both address mapping and stations', async ({ page }) => {
  await mockStationConfig(page, false);
  const calls: string[] = [];
  page.on('request', (r) => {
    if (/carrier-address-mappings\/resolve|\/stations\?/.test(r.url())) calls.push(r.url());
  });
  await serve(
    page,
    () => ({ json: { data: { ...base, results: [available], options: [option] } } }),
    options
  );
  await page.getByRole('button', { name: 'So sánh', exact: true }).click();
  await page.getByRole('button', { name: 'Chọn', exact: true }).click();
  await expect(page.getByText('Tra cứu bưu cục đang tắt')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Tra cứu trên trang GHN' })).toHaveAttribute(
    'href',
    'https://ghn.vn/pages/diem-giao-nhan'
  );
  expect(calls).toEqual([]);
});
