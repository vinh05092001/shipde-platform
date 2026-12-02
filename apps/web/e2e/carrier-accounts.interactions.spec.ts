import { test, expect, type Page } from '@playwright/test';
import {
  SECRET,
  SHOP,
  connect,
  dialog,
  err,
  expectSecretAbsent,
  expectSignedOut,
  fill,
  installApi,
  mount,
  type Api,
} from './carrier-accounts-fixtures';

// FEAT-CAR-02 Slice B (AC-CAR-02-13/14): the Accounts tab on stubbed A1 transport.
const apis = new WeakMap<Page, Api>();
test.beforeEach(async ({ page }) => {
  apis.set(page, await installApi(page));
});
test.afterEach(async ({ page }) => {
  expect(apis.get(page)!.problems).toEqual([]);
});

test('AC-CAR-02-13 connect two, reload, open catalog', async ({ page }) => {
  const api = apis.get(page)!;
  await expect(page.getByTestId('accounts-empty')).toBeVisible();
  await connect(page).click();
  await expect(dialog(page)).toContainText('Toàn cửa hàng: Cửa hàng Hoa Mai');
  await page.getByRole('button', { name: 'Kết nối', exact: true }).click();
  await expect(page.getByLabel('Tên gợi nhớ')).toBeFocused();
  await expect(page.getByLabel('API token GHN')).toHaveAttribute('aria-invalid', 'true');
  expect(api.posts).toHaveLength(0);
  for (const alias of ['GHN Kho Hà Nội', 'GHN Kho Sài Gòn']) {
    if (alias.endsWith('Gòn')) await connect(page).click();
    await fill(page, alias);
    await page.getByRole('button', { name: 'Kết nối', exact: true }).click();
    await expect(page.getByTestId('accounts-notice')).toContainText(
      `Đã ghi nhận yêu cầu kết nối "${alias}"`
    );
    await expect(dialog(page)).toHaveCount(0);
    await expect(connect(page)).toBeFocused();
  }
  const sent = api.posts.map((r) => r.postDataJSON());
  expect(sent[0]).toMatchObject({
    carrier_code: 'GHN',
    permission_profile: 'OBSERVE',
    environment: 'sandbox',
  });
  expect(sent[0].scope).toEqual({ shop_id: SHOP, warehouse_id: null });
  expect(new Set(api.posts.map((r) => r.headers()['idempotency-key'])).size).toBe(2);
  await expectSecretAbsent(page);
  await mount(page);
  const list = page.getByTestId('accounts-list');
  await expect(list).toContainText('GHN · GHN Kho Hà Nội');
  await expect(list).toContainText('GHN · GHN Kho Sài Gòn');
  await expect(list).toContainText('Đang chờ kiểm tra kết nối');
  await expect(list).toContainText('Chưa xác minh');
  await connect(page).click();
  await expect(page.getByLabel('API token GHN')).toHaveValue('');
  await page.getByRole('button', { name: 'Xem GHN trong danh mục' }).click();
  await expect(page.getByRole('dialog', { name: /Dịch vụ của Giao Hàng Nhanh/ })).toBeVisible();
  await expect(page.getByTestId('tab-catalog')).toHaveAttribute('aria-pressed', 'true');
  expect(new URL(page.url()).searchParams.get('carrier')).toBe('GHN');
  await page.getByRole('button', { name: 'Đóng danh sách dịch vụ' }).click();
  await page.getByTestId('tab-accounts').click();
  await expect(page.getByTestId('accounts-list')).toBeVisible();
  // The same link works again after the detail was closed.
  await connect(page).click();
  await page.getByRole('button', { name: 'Xem GHN trong danh mục' }).click();
  await expect(page.getByRole('dialog', { name: /Dịch vụ của Giao Hàng Nhanh/ })).toBeVisible();
  await page.getByRole('button', { name: 'Đóng danh sách dịch vụ' }).click();
  await page.getByTestId('tab-accounts').click();
  // The URL follows the tab, so a reload stays on Accounts.
  expect(new URL(page.url()).search).toBe('');
  await mount(page, new URL(page.url()).search);
  await expect(page.getByTestId('tab-accounts')).toHaveAttribute('aria-pressed', 'true');
});

test('AC-CAR-02-14 lost ack replays one command', async ({ page }) => {
  const api = apis.get(page)!;
  api.next.push(err(409, 'CARRIER_ACCOUNT_ALIAS_CONFLICT'), 'commit-then-503');
  await connect(page).click();
  await fill(page, 'Trùng tên');
  await page.getByRole('button', { name: 'Kết nối', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Tên gợi nhớ đã được dùng');
  await expect(page.getByLabel('Tên gợi nhớ')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Mã cửa hàng GHN (Shop ID)')).toHaveValue('885123');
  await page.getByLabel('Tên gợi nhớ').fill('GHN Kho Đà Nẵng');
  await page.getByRole('button', { name: 'Kết nối', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Chưa xác nhận được kết quả');
  await expect(page.getByRole('alert')).toContainText('corr-car02-b');
  await expect(page.getByRole('alert')).not.toContainText('server text');
  await expect(page.getByLabel('Tên gợi nhớ')).toHaveAttribute('readonly', '');
  await page.getByRole('button', { name: 'Gửi lại yêu cầu' }).click();
  await expect(page.getByTestId('accounts-notice')).toContainText('GHN Kho Đà Nẵng');
  const keys = api.posts.map((r) => r.headers()['idempotency-key']);
  expect(keys[1]).not.toBe(keys[0]);
  expect(keys[2]).toBe(keys[1]);
  expect(api.posts[2].postData()).toBe(api.posts[1].postData());
  await expect(page.getByTestId('accounts-list').getByRole('listitem')).toHaveCount(1);
});

test('AC-CAR-02-14 connect failures and secret', async ({ page }) => {
  const api = apis.get(page)!;
  api.next.push(
    err(400, 'VALIDATION_ERROR', {
      fields: [{ field: 'external_account_ref' }, { field: 'scope.shop_id' }],
    }),
    err(503, 'CARRIER_VERIFICATION_UNAVAILABLE'),
    err(403, 'FORBIDDEN'),
    err(401, 'UNAUTHORIZED')
  );
  await connect(page).click();
  await fill(page, 'GHN Kho Huế');
  const submit = page.getByRole('button', { name: 'Kết nối', exact: true });
  await submit.click();
  await expect(page.getByLabel('Mã cửa hàng GHN (Shop ID)')).toHaveAttribute(
    'aria-invalid',
    'true'
  );
  await expect(page.getByRole('alert')).toContainText('ngoài các trường trên');
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('chưa hoạt động cho môi trường này');
  await expect(page.getByLabel('API token GHN')).toHaveValue(SECRET);
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('không có quyền kết nối');
  await expect(page.getByLabel('API token GHN')).toHaveValue('');
  await expect(page.getByLabel('Tên gợi nhớ')).toHaveValue('GHN Kho Huế');
  await page.getByLabel('API token GHN').fill(SECRET);
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('Phiên đăng nhập đã hết hạn');
  await page.getByRole('button', { name: 'Huỷ' }).click();
  await expect(connect(page)).toBeFocused();
  await connect(page).click();
  await expect(page.getByLabel('Tên gợi nhớ')).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await connect(page).click();
  await page.getByRole('button', { name: 'Đóng' }).click();
  await expect(connect(page)).toBeFocused();
  await expectSecretAbsent(page);
});

test('AC-CAR-02-14 list error, forbidden, expired', async ({ page }) => {
  const api = apis.get(page)!;
  api.list.push(err(500, 'INTERNAL'), err(403, 'FORBIDDEN'), err(401, 'UNAUTHORIZED'));
  await mount(page);
  await expect(page.getByTestId('accounts-error')).toContainText('corr-car02-b');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('accounts-forbidden')).toContainText('không có quyền xem');
  await expect(connect(page)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Về trang Thông báo' })).toHaveAttribute(
    'href',
    '/settings/notifications'
  );
  await mount(page);
  await expect(page.getByTestId('accounts-expired')).toContainText('Phiên đăng nhập đã hết hạn');
  await page.getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expectSignedOut(page);
});
