import { test, expect, type Page } from '@playwright/test';
import {
  SECRET,
  SHOP,
  connect,
  dialog,
  err,
  expectSignedOut,
  fill,
  holdPosts,
  installApi,
  meta,
  mount,
  submit,
  type Api,
} from './carrier-accounts-fixtures';

// FEAT-CAR-02 Slice B (AC-CAR-02-14): B4 recovery when an outcome is unknown or misreported.
const apis = new WeakMap<Page, Api>();
test.beforeEach(async ({ page }) => {
  apis.set(page, await installApi(page));
});
test.afterEach(async ({ page }) => {
  expect(apis.get(page)!.problems).toEqual([]);
});

const alias = (page: Page) => page.getByLabel('Tên gợi nhớ');
const items = (page: Page) => page.getByTestId('accounts-list').locator('tbody');

test('carrier settings exposes one main landmark around the accounts tab', async ({ page }) => {
  await mount(page);
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(page.getByRole('main').getByTestId('carrier-accounts-tab')).toBeVisible();
});

test('accepted ACTION displays an account still waiting for connection verification', async ({
  page,
}) => {
  const api = apis.get(page)!;
  await connect(page).click();
  await page.getByRole('radio', { name: 'Cho phép thao tác' }).check();
  await expect(dialog(page).getByText('Cần quyền cấp phép', { exact: false })).toBeVisible();
  await fill(page, 'GHN Chờ kiểm tra');
  await submit(page).click();
  const account = items(page).filter({ hasText: 'GHN Chờ kiểm tra' });
  await expect(account).toContainText('Đang chờ kiểm tra kết nối');
  await account.getByRole('button', { name: 'Quản lý GHN Chờ kiểm tra' }).click();
  await expect(account.getByText(/lệnh gửi hãng vẫn bị chặn/)).toBeVisible();
  expect(api.accounts[0].permission_profile).toBe('ACTION');
});

test('direct ACTION waits for verification and a fresh MFA rejection clears the token', async ({
  page,
}) => {
  const api = apis.get(page)!;
  api.next.push(err(403, 'MFA_FRESH_AUTH_REQUIRED'));
  await connect(page).click();
  await expect(page.getByRole('radio', { name: 'Chỉ theo dõi' })).toBeChecked();
  await page.getByRole('radio', { name: 'Cho phép thao tác' }).check();
  await fill(page, 'GHN Thao tác');
  await submit(page).click();
  const alert = dialog(page).getByRole('alert');
  await expect(alert).toContainText('Cần xác thực lại hai yếu tố');
  await expect(alert).toContainText('Chưa có gì được lưu');
  await expect(page.getByLabel('API token GHN')).toHaveValue('');
  expect(api.posts.map((request) => request.postDataJSON().permission_profile)).toEqual(['ACTION']);
  expect(api.accounts).toHaveLength(0);
  await alert.getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expectSignedOut(page);
});

test('an uncertain ACTION request replays the same profile and stays uncertain after MFA denial', async ({
  page,
}) => {
  const api = apis.get(page)!;
  api.next.push('commit-then-503', err(403, 'MFA_FRESH_AUTH_REQUIRED'));
  await connect(page).click();
  await page.getByRole('radio', { name: 'Cho phép thao tác' }).check();
  await fill(page, 'GHN Đã lưu');
  await submit(page).click();
  await expect(dialog(page).getByRole('alert')).toContainText('Chưa xác nhận được kết quả');
  await expect(page.getByRole('radio', { name: 'Chỉ theo dõi' })).toBeDisabled();
  await page.getByRole('button', { name: 'Gửi lại yêu cầu' }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('Chưa rõ yêu cầu trước đã được lưu');
  await expect(page.getByLabel('API token GHN')).toHaveValue('');
  expect(api.posts[1].headers()['idempotency-key']).toBe(api.posts[0].headers()['idempotency-key']);
  expect(api.posts[1].postData()).toBe(api.posts[0].postData());
  await dialog(page).getByRole('button', { name: 'Huỷ' }).click();
  await expect(items(page)).toHaveCount(1);
});

test('replay resends the frozen command after edits while pending', async ({ page }) => {
  const api = apis.get(page)!;
  api.next.push('commit-then-503');
  const release = holdPosts(api);
  await connect(page).click();
  await fill(page, 'GHN Kho A');
  await submit(page).click();
  await expect(alias(page)).toHaveAttribute('readonly', '');
  await alias(page).focus();
  await page.keyboard.type(' B');
  await expect(alias(page)).toHaveValue('GHN Kho A');
  release();
  await expect(page.getByRole('alert')).toContainText('Chưa xác nhận được kết quả');
  await page.getByRole('button', { name: 'Gửi lại yêu cầu' }).click();
  await expect(page.getByTestId('accounts-notice')).toContainText('"GHN Kho A"');
  expect(api.posts[1].headers()['idempotency-key']).toBe(api.posts[0].headers()['idempotency-key']);
  expect(api.posts[1].postData()).toBe(api.posts[0].postData());
  await expect(items(page)).toHaveCount(1);
});

test('a dismissed request refreshes the list and never touches a new dialog', async ({ page }) => {
  const api = apis.get(page)!;
  api.next.push('commit-then-503');
  let release = holdPosts(api);
  await connect(page).click();
  await fill(page, 'GHN Kho Lost');
  await submit(page).click();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  const before = api.gets;
  release();
  await expect(items(page)).toHaveCount(1);
  expect(api.gets).toBeGreaterThan(before);
  // A late 202 for a dismissed request leaves the next dialog and its draft alone.
  release = holdPosts(api);
  await connect(page).click();
  await fill(page, 'GHN Kho Late');
  await submit(page).click();
  await page.getByRole('button', { name: 'Huỷ' }).click();
  await connect(page).click();
  await alias(page).fill('Bản nháp mới');
  release();
  await expect(items(page)).toHaveCount(2);
  await expect(dialog(page)).toBeVisible();
  await expect(alias(page)).toHaveValue('Bản nháp mới');
  await expect(page.getByTestId('accounts-notice')).toHaveText('');
  // Settling after a tab switch refreshes the panel that is mounted now.
  await dialog(page).getByRole('button', { name: 'Đóng', exact: true }).click();
  release = holdPosts(api);
  await connect(page).click();
  await fill(page, 'GHN Kho Tab');
  await submit(page).click();
  await page.getByRole('button', { name: 'Huỷ' }).click();
  await page.getByTestId('tab-catalog').click();
  await page.getByTestId('tab-accounts').click();
  await expect(items(page)).toHaveCount(2);
  release();
  await expect(items(page)).toHaveCount(3);
});

test('invalid success bodies and definite 4xx are not acknowledgements', async ({ page }) => {
  const api = apis.get(page)!;
  // A proxy page, then a row whose scope and permission the UI cannot explain.
  const row = { id: SHOP, carrier_code: 'GHN', alias: 'Lạ', environment: 'sandbox' };
  const vague = { ...row, permission_profile: 'UNKNOWN', scope: {}, status: 'TESTING' };
  const bad = { ...vague, health: 'UNKNOWN', created_at: '2026-12-02T00:00:00.000Z' };
  api.list.push(
    { status: 200, body: '<html>proxy</html>' },
    { status: 200, body: { data: [bad], meta } }
  );
  await mount(page);
  await expect(page.getByTestId('accounts-error')).toBeVisible();
  await expect(connect(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('accounts-error')).toBeVisible();
  await expect(page.getByText('Toàn cửa hàng')).toHaveCount(0);
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('accounts-empty')).toBeVisible();
  // 200 instead of A1's 202: not an acknowledgement, even with a well-formed body.
  const ack = { command_id: SHOP, resource_id: SHOP, status: 'PENDING' };
  api.next.push({ status: 200, body: { data: ack, meta } }, err(404, 'NOT_FOUND'));
  api.next.push(err(409, 'CARRIER_ACCOUNT_ALIAS_CONFLICT'));
  await connect(page).click();
  await fill(page, 'GHN Kho Proxy');
  await submit(page).click();
  await expect(page.getByRole('alert')).toContainText('Chưa xác nhận được kết quả');
  await expect(page.getByTestId('accounts-notice')).toHaveText('');
  await page.getByRole('button', { name: 'Gửi lại yêu cầu' }).click();
  // 404 on the replay: definite, but the first attempt may still have been saved.
  await expect(page.getByRole('alert')).toContainText('Chưa rõ yêu cầu trước đã được lưu');
  // A fresh-key submit in the same dialog still cannot claim that nothing was saved.
  await alias(page).fill('GHN Kho Proxy 2');
  await submit(page).click();
  await expect(page.getByRole('alert')).toContainText('Chưa rõ yêu cầu trước đã được lưu');
  await expect(page.getByRole('alert')).not.toContainText('Chưa có gì được lưu');
  await page.getByRole('button', { name: 'Huỷ' }).click();
  api.next.push(err(404, 'NOT_FOUND'));
  await connect(page).click();
  await fill(page, 'GHN Kho 404');
  await submit(page).click();
  await expect(page.getByRole('alert')).toContainText('Máy chủ từ chối yêu cầu');
  await expect(alias(page)).not.toHaveAttribute('readonly', '');
  await submit(page).click();
  await expect(page.getByTestId('accounts-notice')).toContainText('"GHN Kho 404"');
  const keys = api.posts.map((r) => r.headers()['idempotency-key']);
  expect(keys[4]).not.toBe(keys[3]);
});

test('auth failure on replay reports an unknown outcome and signs out', async ({ page }) => {
  const api = apis.get(page)!;
  api.next.push('commit-then-503', err(401, 'SESSION_INVALID'));
  await connect(page).click();
  await fill(page, 'GHN Kho Phiên');
  await submit(page).click();
  await page.getByRole('button', { name: 'Gửi lại yêu cầu' }).click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('Chưa rõ yêu cầu trước đã được lưu hay chưa');
  await expect(alert).toContainText('kiểm tra danh sách tài khoản');
  await expect(alert).not.toContainText('Chưa có gì được lưu');
  await expect(page.getByLabel('API token GHN')).toHaveValue('');
  await page.getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expectSignedOut(page);
});

test('keyboard-only connect and recovery on a 360px screen', async ({ page }) => {
  const api = apis.get(page)!;
  api.next.push('commit-then-503');
  await page.setViewportSize({ width: 360, height: 740 });
  await mount(page);
  await expect(page.getByTestId('accounts-empty')).toBeVisible();
  await connect(page).focus();
  await page.keyboard.press('Enter');
  await expect(dialog(page)).toBeVisible();
  // The app stylesheet is applied: the dialog is a fixed overlay.
  expect(await dialog(page).evaluate((d) => getComputedStyle(d).position)).toBe('fixed');
  const tabTo = async (target: ReturnType<Page['locator']>) => {
    for (let i = 0; i < 12; i += 1) {
      if (await target.evaluate((element) => element === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(target).toBeFocused();
  };
  await tabTo(dialog(page).getByRole('radio', { name: 'GHN', exact: true }));
  await tabTo(dialog(page).getByRole('button', { name: 'Chọn kho' }));
  await tabTo(alias(page));
  await page.keyboard.type('Kho điện thoại');
  await tabTo(page.getByRole('radio', { name: 'Chỉ theo dõi' }));
  await tabTo(page.getByText('Nâng cao', { exact: true }));
  await page.keyboard.press('Space');
  await tabTo(page.getByRole('radio', { name: 'Thực tế' }));
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByLabel('Thử nghiệm')).toBeChecked();
  await tabTo(page.getByLabel('Mã cửa hàng GHN'));
  await page.keyboard.type('42');
  await page.keyboard.press('Tab');
  await page.keyboard.type(SECRET);
  await page.keyboard.press('Enter');
  const retry = page.getByRole('button', { name: 'Gửi lại yêu cầu' });
  await expect(page.getByRole('alert')).toContainText('corr-car02-b');
  // With the recovery state open, nothing overflows and every control fits the viewport.
  for (const control of [
    page.getByRole('alert'),
    retry,
    page.getByRole('button', { name: 'Huỷ' }),
  ]) {
    await control.scrollIntoViewIfNeeded();
    await expect(control).toBeInViewport({ ratio: 1 });
  }
  const box = await dialog(page).locator('form').boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(360);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect(items(page)).toHaveCount(1);
  await expect(page.getByTestId('accounts-list')).toContainText('Kho điện thoại');
  await expect(connect(page)).toBeFocused();
});
