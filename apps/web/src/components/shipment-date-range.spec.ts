import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { MASTER_SHIPMENTS } from '../services/unifiedDataStore';
import { shipmentCreationTime } from './ShipmentListTab';

// Run from apps/web against a local Next server:
// playwright test --config=src/components shipment-date-range.spec.ts --workers=1
const url = `http://127.0.0.1:${process.env.SHIPDE_A11Y_PORT || 3100}/?view=shipments`;
const codes = (rows: typeof MASTER_SHIPMENTS) => rows.map((row) => row.tracking_code);
const onAugust17 = MASTER_SHIPMENTS.filter((row) => row.created_at.startsWith('2026-08-17'));
const dateControl = (page: Page) =>
  page.locator('select').filter({ has: page.locator('option[value="today"]') });
const visibleCodes = (page: Page) =>
  page.locator('tbody tr td:first-child > span > span:first-child');

test.use({ timezoneId: 'America/Los_Angeles' });
test.setTimeout(90_000);
test.beforeEach(async ({ page }) => {
  page.on('pageerror', (error) => {
    throw error;
  });
  page.on('console', (message) => {
    if (message.type() === 'error') throw new Error(message.text());
  });
  await page.addInitScript(() => {
    localStorage.setItem(
      'shipde_user',
      JSON.stringify({ id: 'date-test-user', role: 'OWNER', full_name: 'Kiểm thử' })
    );
    localStorage.setItem(
      'shipde_merchant',
      JSON.stringify({ id: 'date-test-shop', name: 'Shop kiểm thử' })
    );
    localStorage.setItem('shipde_token', 'shipment-date-ui-fixture');
  });
  await page.route('**/api/**', async (route) => {
    expect(route.request().method()).toBe('GET');
    switch (new URL(route.request().url()).pathname) {
      case '/api/v1/me':
        return route.fulfill({ json: { data: { role: 'OWNER', custom_role_id: 'date-role' } } });
      case '/api/v1/roles':
        return route.fulfill({
          json: {
            data: {
              roles: [
                {
                  id: 'date-role',
                  code: null,
                  is_system: false,
                  permissions: [{ code: 'order:view' }],
                },
              ],
            },
          },
        });
      case '/api/shipments':
        return route.fulfill({ json: { data: [] } });
      default:
        throw new Error('Unexpected API request: ' + new URL(route.request().url()).pathname);
    }
  });
});

async function exportedCodes(page: Page) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Xuất CSV' }).click();
  const path = await (await download).path();
  const csv = await readFile(path!, 'utf8');
  return csv
    .split('\r\n')
    .slice(1)
    .map((row) => row.split(',')[0]);
}

for (const width of [1440, 390]) {
  test(`shipment list and CSV use the selected creation dates at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await page.clock.setFixedTime(new Date('2026-08-16T17:00:00Z'));
    await page.goto(width === 390 ? new URL('/shipments', url).href : url, {
      waitUntil: 'domcontentloaded',
    });
    const date = dateControl(page);
    const rows = visibleCodes(page);
    await expect(date).toHaveValue('30d');
    await date.selectOption('today');
    await expect(rows).toHaveText(codes(onAugust17));
    const today = await rows.allTextContents();
    await date.selectOption('90d');
    await expect(rows).toHaveText(codes(MASTER_SHIPMENTS.slice(0, 20)));
    await info.attach('range-comparison', {
      contentType: 'application/json',
      body: JSON.stringify({
        today,
        ninetyDays: await rows.allTextContents(),
        expectedToday: codes(onAugust17),
      }),
    });
    expect(today).toEqual(codes(onAugust17));
    await expect(date).toHaveAccessibleName('Khoảng ngày tạo vận đơn');
    await page.getByRole('button', { name: 'Trang Sau' }).click();
    await expect(rows).toHaveText(codes(MASTER_SHIPMENTS.slice(20, 40)));
    await date.selectOption('today');
    await expect(rows).toHaveText(codes(onAugust17));
    await expect(page.getByRole('button', { name: 'Trang Trước' })).toBeDisabled();
    await expect(page.getByText(`Hiển thị 1 – 1 trên tổng 1 bưu kiện`)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.getByRole('heading', { name: 'Vận đơn', exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({
      path: info.outputPath(`shipments-${width}.png`),
      mask: [page.locator('tbody td:nth-child(3)')],
      maskColor: '#e2e8f0',
    });

    const carrier = page.locator('select').filter({ has: page.locator('option[value="GHN"]') });
    const downloads: string[] = [];
    page.on('download', (download) => downloads.push(download.suggestedFilename()));
    await carrier.selectOption('GHN');
    await expect(page.getByText('Không có vận đơn phù hợp.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Xuất CSV' })).toBeDisabled();
    await page.getByRole('button', { name: 'Xóa bộ lọc', exact: true }).last().click();
    await expect(date).toHaveValue('30d');
    await expect(carrier).toHaveValue('ALL');
    await expect(rows).toHaveText(codes(MASTER_SHIPMENTS.slice(0, 20)));
    await date.selectOption('7d');
    await carrier.selectOption('GHN');
    const expected = MASTER_SHIPMENTS.filter(
      (row) =>
        row.carrier_code === 'GHN' &&
        row.created_at >= '2026-08-10T17:00:00Z' &&
        row.created_at < '2026-08-17T17:00:00Z'
    );
    await expect(rows).toHaveText(codes(expected.slice(0, 20)));
    await page.reload();
    await expect(date).toHaveValue('7d');
    await expect(carrier).toHaveValue('GHN');
    expect(await exportedCodes(page)).toEqual(codes(expected));
    await date.selectOption('90d');
    await carrier.selectOption('ALL');
    expect(await exportedCodes(page)).toEqual(codes(MASTER_SHIPMENTS));
    await page
      .getByRole('checkbox', { name: 'Chọn ' + MASTER_SHIPMENTS[0].tracking_code, exact: true })
      .check();
    const bulk = page.getByRole('region', { name: 'Thao tác hàng loạt' });
    await expect(bulk).toContainText('Đã chọn 1');
    const done = page.waitForEvent('download');
    await bulk.getByRole('button', { name: 'Xuất đã chọn' }).click();
    const content = await readFile((await (await done).path())!, 'utf8');
    expect(
      content
        .split('\r\n')
        .slice(1)
        .map((row) => row.split(',')[0])
    ).toEqual(codes(MASTER_SHIPMENTS.slice(0, 1)));
    await bulk.getByRole('button', { name: 'Bỏ chọn' }).click();
    await expect(bulk).toBeHidden();
    await page.goBack();
    await expect(carrier).toHaveValue('GHN');
    expect(downloads).toHaveLength(3);
  });
}

test('session creation times and stored instants identify the same shipment day', () => {
  for (const row of MASTER_SHIPMENTS) {
    const instant = new Date(row.created_at);
    const local = instant.toLocaleDateString('vi-VN') + ' ' + instant.toLocaleTimeString('vi-VN');
    expect(shipmentCreationTime(local)).toBe(instant.getTime());
    expect(shipmentCreationTime(row.created_at)).toBe(instant.getTime());
  }
  expect(shipmentCreationTime('')).toBeNull();
});

test('future fixture days stay outside the window until Vietnam midnight', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-07-31T16:59:00Z') });
  await page.clock.pauseAt(new Date('2026-07-31T16:59:59.999Z'));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  // The unfiltered empty state offers one action: widen the default 30 days to 90.
  await expect(page.getByText('Không có vận đơn phù hợp.')).toBeVisible();
  await page.getByRole('button', { name: 'Xem 90 ngày', exact: true }).click();
  await expect(dateControl(page)).toHaveValue('90d');
  await expect(page).toHaveURL(/period=90d/);
  await expect(page.getByText('Không có vận đơn phù hợp.')).toBeVisible();
  await page.clock.fastForward(1);
  const firstDay = MASTER_SHIPMENTS.filter((row) => row.created_at.startsWith('2026-08-01'));
  await expect(visibleCodes(page)).toHaveText(codes(firstDay));
});

for (const [range, lastDay] of [
  ['today', '2026-08-17'],
  ['7d', '2026-08-23'],
  ['30d', '2026-09-15'],
  ['90d', '2026-11-14'],
] as const) {
  test(`${range} expires at Vietnam midnight following its last included day`, async ({ page }) => {
    const midnight = Date.parse(`${lastDay}T17:00:00Z`);
    await page.clock.install({ time: new Date(midnight - 60_000) });
    await page.clock.pauseAt(new Date(midnight - 1));
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const date = dateControl(page);
    await date.selectOption(range);
    await expect(visibleCodes(page)).toHaveText(codes(onAugust17));
    await page.clock.fastForward(1);
    await expect(visibleCodes(page)).toHaveCount(0);
    await expect(page.getByText('Không có vận đơn phù hợp.')).toBeVisible();
  });
}

test('warehouse and period persist from a direct link, clear together and return on Back', async ({
  page,
}) => {
  await page.goto(new URL('/shipments?period=7d&warehouse=store_02', url).href);
  await expect(dateControl(page)).toHaveValue('7d');
  await page.getByRole('button', { name: 'Lọc thêm' }).click();
  const warehouse = page.getByRole('combobox', { name: 'Kho xuất' });
  await expect(warehouse).toHaveValue('store_02');
  await warehouse.selectOption('store_03');
  await expect(page).toHaveURL(/warehouse=store_03/);
  await page.reload();
  await page.getByRole('button', { name: 'Lọc thêm' }).click();
  await expect(warehouse).toHaveValue('store_03');
  await page.getByRole('button', { name: 'Xóa bộ lọc', exact: true }).first().click();
  await expect(dateControl(page)).toHaveValue('30d');
  await expect(warehouse).toHaveValue('ALL');
  await page.goBack();
  await expect(dateControl(page)).toHaveValue('7d');
  await expect(warehouse).toHaveValue('store_03');
});

test('every list control changes the visible rows, the URL or the selection', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-08-16T17:00:00Z') });
  await page.goto(new URL('/shipments?period=90d', url).href, { waitUntil: 'domcontentloaded' });
  const rows = visibleCodes(page);
  await expect(rows).toHaveText(codes(MASTER_SHIPMENTS.slice(0, 20)));
  // This role has no create-order navigation target, so no create button is offered.
  await expect(page.getByRole('button', { name: 'Tạo vận đơn' })).toHaveCount(0);

  // Refresh re-reads the clock: the check time moves only when the button is pressed.
  const checked = page.locator('header time');
  const shown = await checked.textContent();
  await page.clock.fastForward('02:00');
  await expect(checked).toHaveText(shown!);
  await page.getByRole('button', { name: 'Làm mới danh sách' }).click();
  await expect(checked).not.toHaveText(shown!);

  // Status, match and open-case filters each narrow the rows and land in the URL.
  const failed = MASTER_SHIPMENTS.filter((row) => row.status === 'delivery_fail');
  await page
    .getByRole('combobox', { name: 'Trạng thái', exact: true })
    .selectOption('delivery_fail');
  await expect(page).toHaveURL(/status=delivery_fail/);
  await expect(rows).toHaveText(codes(failed.slice(0, 20)));
  await page.getByRole('button', { name: 'Lọc thêm' }).click();
  await page.getByRole('combobox', { name: 'Ghép mã' }).selectOption('matched_exact');
  await expect(page).toHaveURL(/match=matched_exact/);
  const exact = failed.filter((row) => row.match_status === 'matched_exact');
  await expect(rows).toHaveText(codes(exact.slice(0, 20)));
  await page.getByRole('combobox', { name: 'Trạng thái', exact: true }).selectOption('ALL');
  await expect(page).not.toHaveURL(/status=/);
  await page.getByLabel('Hồ sơ mở').check();
  await expect(page).toHaveURL(/open=1/);
  const open = MASTER_SHIPMENTS.filter(
    (row) =>
      row.match_status === 'matched_exact' &&
      (row.has_open_exception || row.has_open_discrepancy || row.has_open_claim)
  );
  await expect(rows).toHaveText(codes(open.slice(0, 20)));
  await page.getByRole('button', { name: 'Xóa bộ lọc', exact: true }).first().click();
  await expect(page).not.toHaveURL(/match=|open=|period=/);

  // Search narrows to one shipment; its clear button restores the page.
  await page.getByRole('combobox', { name: 'Khoảng ngày tạo vận đơn' }).selectOption('90d');
  const search = page.getByRole('textbox', { name: 'Tìm vận đơn' });
  await search.fill(MASTER_SHIPMENTS[0].tracking_code);
  const term = MASTER_SHIPMENTS[0].tracking_code.toLowerCase();
  const found = MASTER_SHIPMENTS.filter(
    (row) =>
      row.tracking_code.toLowerCase().includes(term) || row.order_code.toLowerCase().includes(term)
  );
  expect(found.length).toBeLessThan(20);
  await expect(rows).toHaveText(codes(found));
  await page.getByRole('button', { name: 'Xóa tìm kiếm' }).click();
  await expect(search).toHaveValue('');
  await expect(rows).toHaveText(codes(MASTER_SHIPMENTS.slice(0, 20)));

  // Selecting the page shows the bulk bar; paging or a new page size clears the selection.
  const all = page.getByRole('checkbox', { name: 'Chọn cả trang' });
  const bulk = page.getByRole('region', { name: 'Thao tác hàng loạt' });
  await all.check();
  await expect(bulk).toContainText('Đã chọn 20');
  await expect(page.locator('tbody tr[data-selected="true"]')).toHaveCount(20);
  await page.getByRole('button', { name: 'Trang Sau' }).click();
  await expect(bulk).toBeHidden();
  await expect(rows).toHaveText(codes(MASTER_SHIPMENTS.slice(20, 40)));
  await all.check();
  await page.getByRole('button', { name: 'Trang Trước' }).click();
  await expect(bulk).toBeHidden();
  await all.check();
  await page.getByRole('combobox', { name: 'Dòng mỗi trang' }).selectOption('50');
  await expect(bulk).toBeHidden();
  await expect(rows).toHaveCount(Math.min(50, MASTER_SHIPMENTS.length));
  await all.uncheck();

  // Export reports its count in a toast that can be dismissed.
  const done = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Xuất CSV' }).click();
  await done;
  const toast = page.getByRole('status').filter({ hasText: 'Đã xuất' });
  await expect(toast).toContainText(`Đã xuất ${MASTER_SHIPMENTS.length} vận đơn.`);
  await toast.getByRole('button', { name: 'Đóng thông báo' }).click();
  await expect(toast).toBeHidden();
});
