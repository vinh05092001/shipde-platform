import { test, expect, type Locator, type Page } from '@playwright/test';
import {
  AUTHOR,
  ORIGIN,
  allow,
  failure,
  list,
  policy,
  registerClaimsHarness,
  roles,
  serve,
} from './claim-policies-harness';

registerClaimsHarness();

// FEAT-CLP-01 Slice B2, review round 6 (D22): a held command is retried only under the token AND
// shop that created it, its discard returns to what the permission allows, and a 403 on retry
// keeps the earlier unknown outcome visible without offering a retry.
const TITLE = 'Tạo bản nháp chính sách khiếu nại';
const MAY_EXIST = 'có thể đã được tạo';
const FORBIDDEN = 'chưa được cấp quyền soạn biểu giá';

async function saveFilledForm(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Tạo bản nháp' }).click();
  const sheet = page.getByRole('dialog', { name: TITLE });
  await sheet.getByLabel('Hãng vận chuyển').selectOption('GHTK');
  await sheet.getByLabel('Loại khiếu nại').selectOption('LOST');
  await sheet.getByLabel('Bắt đầu tính hạn từ').selectOption('PICKED_UP');
  await sheet.getByLabel('Số ngày khiếu nại').fill('30');
  await sheet.getByLabel('Video đóng gói').check();
  await sheet.getByLabel('Nguồn chính sách').fill('Hợp đồng GHTK 2026, điều 7');
  await sheet.getByLabel('Hiệu lực từ ngày').fill('2026-12-01');
  await sheet.getByRole('button', { name: 'Lưu bản nháp' }).click();
  return sheet;
}

test.beforeEach(async ({ page }) => {
  await page.route(`${ORIGIN}/api/v1/roles`, (r) => r.fulfill({ json: roles(AUTHOR) }));
});

test('a retry after the stored shop changed under the same token sends nothing', async ({
  page,
}) => {
  allow(page, 503);
  const bodies: string[] = [];
  await serve(page, (_url, route) => {
    if (route.request().method() !== 'POST') return list([policy(1)]);
    bodies.push(route.request().postData() ?? '');
    return failure(503, 'SERVICE_UNAVAILABLE');
  });
  const sheet = await saveFilledForm(page);
  const outcome = sheet.getByTestId('draft-outcome');
  await expect(outcome).toContainText(MAY_EXIST);
  // Same token, another shop, and the old "Thử lại" handler runs before the form re-renders.
  await outcome.getByRole('button', { name: 'Thử lại' }).evaluate((button: HTMLElement) => {
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm2', name: 'Shop 2' }));
    button.click();
  });
  await expect(outcome).toContainText('lần đăng nhập khác');
  await expect(outcome.getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Lưu bản nháp' })).toBeDisabled();
  expect(bodies).toHaveLength(1);
});

test('discarding a held command under a list 403 closes the sheet and offers no new form', async ({
  page,
}) => {
  allow(page, 503, 403);
  let reads = 0;
  const bodies: string[] = [];
  await serve(page, (_url, route) => {
    if (route.request().method() === 'POST') {
      bodies.push(route.request().postData() ?? '');
      return failure(503, 'SERVICE_UNAVAILABLE');
    }
    reads += 1;
    return reads === 1 ? list([policy(1)]) : failure(403, 'FORBIDDEN');
  });
  const sheet = await saveFilledForm(page);
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
  await sheet.getByRole('button', { name: 'Bỏ qua, soạn bản nháp mới' }).click();
  await expect(page.getByRole('dialog', { name: TITLE })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Tạo bản nháp' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Lưu bản nháp' })).toHaveCount(0);
  expect(bodies).toHaveLength(1);
});

test('a 403 on retry keeps the unknown-outcome warning and offers no retry', async ({ page }) => {
  allow(page, 503, 403);
  const bodies: string[] = [];
  await serve(page, (_url, route) => {
    if (route.request().method() !== 'POST') return list([policy(1)]);
    bodies.push(route.request().postData() ?? '');
    return bodies.length === 1 ? failure(503, 'SERVICE_UNAVAILABLE') : failure(403, 'FORBIDDEN');
  });
  const sheet = await saveFilledForm(page);
  const outcome = sheet.getByTestId('draft-outcome');
  await outcome.getByRole('button', { name: 'Thử lại' }).click();
  await expect(outcome).toContainText(FORBIDDEN);
  await expect(outcome).toContainText(MAY_EXIST);
  await expect(outcome).toContainText('corr-403');
  await expect(outcome.getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
  await expect(outcome).not.toContainText('Thử lại');
  await page.keyboard.press('Escape');
  const pending = page.getByTestId('draft-pending');
  await expect(pending).toContainText(MAY_EXIST);
  await expect(pending).not.toContainText('thử lại');
  expect(bodies).toHaveLength(2);
});
