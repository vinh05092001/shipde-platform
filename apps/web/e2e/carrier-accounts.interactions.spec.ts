import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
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

const WAREHOUSE = 'bbf85d12-ebab-4697-82c9-b300e8f844e0';
const WAREHOUSE_LIST = '**/api/v1/warehouses';
const warehouse = { id: WAREHOUSE, merchant_id: SHOP, name: 'Kho Hà Nội', code: 'HN' };
const warehouseEnvelope = (data: (typeof warehouse)[]) => ({
  success: true,
  data,
  meta: { correlation_id: 'warehouse-fixture' },
});

for (const width of [1440, 390]) {
  test(`credential expiry and the untracked state read clearly at ${width}px`, async ({
    page,
  }, info) => {
    const expiry = '2027-01-02T21:30:00.000Z';
    const dated = {
      id: randomUUID(),
      key: '',
      alias: 'Kho Hà Nội',
      credential_expires_at: expiry,
      warehouse_id: WAREHOUSE,
    };
    const undated = { id: randomUUID(), key: '', alias: 'Kho Đà Nẵng' };
    apis.get(page)!.accounts = [dated, undated];
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await mount(page);
    const time = page.getByTestId(`carrier-account-${dated.id}`).locator('time');
    await expect(page.getByTestId(`carrier-account-${dated.id}`)).toContainText(
      'Kho được chỉ định'
    );
    await expect(page.getByTestId('accounts-list')).not.toContainText(WAREHOUSE);
    await expect(time).toHaveAttribute('datetime', expiry);
    await expect(time).toHaveText(/Hạn dùng:.*03\/01\/2027/);
    await expect(page.getByTestId(`carrier-account-${undated.id}`)).toContainText(
      'Hạn dùng: chưa theo dõi'
    );
    const list = page.getByTestId('accounts-list');
    const summary = page.getByTestId(`carrier-account-${dated.id}`).locator('tr').first();
    await expect(summary).toHaveCSS('display', width === 390 ? 'grid' : 'table-row');
    const manage = summary.getByRole('button', { name: 'Quản lý Kho Hà Nội' });
    await manage.scrollIntoViewIfNeeded();
    await expect(manage).toBeInViewport();
    expect(await list.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    ).toBe(true);
    expect(
      (await new AxeBuilder({ page }).include('[data-testid="carrier-accounts-tab"]').analyze())
        .violations
    ).toEqual([]);
    await page.screenshot({ path: info.outputPath(`carrier-credential-expiry-${width}.png`) });
  });
}

const catalogList = (codes: string[]) => ({
  catalog_revision: 'CATALOG-2026-10-31',
  data: codes.map((code) => ({ id: code, code, name: code, is_active: true })),
});

test('account filters and row actions work on the current page', async ({ page }) => {
  const api = apis.get(page)!;
  api.accounts = ['Kho Hà Nội', 'Kho Huế'].map((alias) => ({ id: randomUUID(), key: '', alias }));
  await mount(page);
  const list = page.getByRole('table', { name: 'Danh sách tài khoản hãng' });
  const first = list.getByTestId(`carrier-account-${api.accounts[0].id}`);
  const second = list.getByTestId(`carrier-account-${api.accounts[1].id}`);
  await expect(first).toBeVisible();
  await page.getByRole('button', { name: 'Đang chờ kiểm tra kết nối 2' }).click();
  const search = page.getByRole('textbox', { name: 'Tên tài khoản' });
  await page.getByLabel('Môi trường', { exact: true }).selectOption('production');
  await expect(page.getByRole('heading', { name: 'Không tìm thấy tài khoản' })).toBeVisible();
  await page.getByRole('button', { name: 'Bỏ lọc Môi trường: Thực tế' }).click();
  await search.fill('Huế');
  await search.press('Tab');
  await expect(first).toBeVisible();
  await search.focus();
  await search.press('Enter');
  await expect(first).toBeHidden();
  await expect(second).toBeVisible();
  await search.fill('Chưa áp dụng');
  const clear = page.getByRole('button', { name: 'Xóa lọc', exact: true });
  await clear.focus();
  await clear.press('Enter');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();

  // Clear a draft even when the committed search is already empty.
  await page.getByLabel('Môi trường', { exact: true }).selectOption('production');
  await search.fill('Bản nháp');
  const showAll = page.getByRole('button', { name: 'Hiện tất cả tài khoản' });
  await showAll.focus();
  await showAll.press('Enter');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
  const actions = first.getByRole('button', { name: 'Quản lý Kho Hà Nội' });
  await expect(actions).toHaveAttribute('aria-expanded', 'false');
  await actions.focus();
  await actions.press('Enter');
  await expect(first.getByRole('button', { name: /Kiểm tra kết nối/ })).toBeVisible();
});

test('a verified account displays its active state without an unverified label', async ({
  page,
}) => {
  const id = randomUUID();
  apis.get(page)!.accounts = [{ id, key: '', alias: 'Kho đã kiểm tra', status: 'ACTIVE' }];
  await mount(page);
  const row = page.getByTestId(`carrier-account-${id}`);
  await expect(row.getByText('Đang hoạt động', { exact: true })).toBeVisible();
  await expect(row.getByText('Chưa xác minh', { exact: true })).toHaveCount(0);
});

test('the first-account dialog returns keyboard focus to its empty-state action', async ({
  page,
}) => {
  await mount(page);
  const opener = page.getByRole('button', { name: 'Thêm tài khoản đầu tiên' });
  await opener.focus();
  await opener.press('Enter');
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(opener).toBeFocused();
});

test('capability links open only carriers the live catalog lists', async ({ page }) => {
  // An unseeded live revision lists no carriers, so no link may lead to a detail 404.
  await mount(page);
  const guidance = page.getByRole('region', { name: 'Thiết lập và khả năng của hãng' });
  await guidance.getByRole('button', { name: 'Hướng dẫn thiết lập' }).click();
  await expect(
    guidance.getByText('Chọn GHTK trong cửa sổ kết nối để tự kiểm tra token.')
  ).toBeVisible();
  await expect(guidance.getByRole('button', { name: /^Xem khả năng của/ })).toHaveCount(0);
  // With GHTK published, only GHTK gets the link.
  await page.route('**/carrier-catalog/carriers', (route) =>
    route.fulfill({ json: catalogList(['GHN', 'GHTK']) })
  );
  await mount(page);
  await guidance.getByRole('button', { name: 'Hướng dẫn thiết lập' }).click();
  await expect(guidance.getByRole('button', { name: 'Xem khả năng của GHTK' })).toBeVisible();
  await expect(guidance.getByRole('button', { name: /^Xem khả năng của/ })).toHaveCount(1);
});

test('other carriers show their available setup paths without collecting credentials', async ({
  page,
}) => {
  await page.route('**/carrier-catalog/carriers', (route) =>
    route.fulfill({ json: catalogList(['GHN', 'GHTK', 'VIETTEL_POST', 'JT']) })
  );
  await mount(page);
  const guidance = page.getByRole('region', { name: 'Thiết lập và khả năng của hãng' });
  await guidance.getByRole('button', { name: 'Hướng dẫn thiết lập' }).focus();
  await page.keyboard.press('Enter');
  await expect(
    guidance.getByText('Chọn GHTK trong cửa sổ kết nối để tự kiểm tra token.')
  ).toBeVisible();
  await expect(guidance.getByText('Chờ hãng xác nhận', { exact: true })).toHaveCount(2);
  await expect(
    guidance.getByText('Viettel Post và J&T Express cần hãng xác nhận quyền kết nối.')
  ).toBeVisible();
  await expect(guidance.getByRole('textbox')).toHaveCount(0);
  for (const [name, carrier] of [
    ['GHTK', 'GHTK'],
    ['Viettel Post', 'VIETTEL_POST'],
    ['J&T Express', 'JT'],
  ]) {
    await page.route(`**/carrier-catalog/carriers/${carrier}`, (route) =>
      route.fulfill({ json: { data: { code: carrier, name, services: [] } } })
    );
    await guidance.getByRole('button', { name: `Xem khả năng của ${name}` }).click();
    await expect(page).toHaveURL(new RegExp(`[?&]carrier=${carrier}(?:&|$)`));
    await expect(page.getByTestId('tab-catalog')).toHaveAttribute('aria-pressed', 'true');
    const services = page.getByRole('dialog', { name: `Dịch vụ của ${name} (${carrier})` });
    await expect(services).toBeVisible();
    await services.getByRole('button', { name: 'Đóng danh sách dịch vụ' }).click();
    await page.getByTestId('tab-accounts').click();
    await guidance.getByRole('button', { name: 'Hướng dẫn thiết lập' }).click();
  }
  expect(apis.get(page)!.posts).toHaveLength(0);
});

test('account pages preserve server order and let the operator return to the first page', async ({
  page,
}) => {
  const api = apis.get(page)!;
  api.accounts = Array.from({ length: 50 }, (_, index) => ({
    id: randomUUID(),
    key: '',
    alias: `Điểm gửi ${index + 1}`,
  }));
  const later = {
    id: randomUUID(),
    alias: 'Điểm gửi 51',
    carrier_code: 'GHN',
    environment: 'sandbox',
    permission_profile: 'OBSERVE',
    scope: { shop_id: SHOP, warehouse_id: null },
    status: 'TESTING',
    health: 'UNKNOWN',
    created_at: '2026-12-06T00:00:00Z',
  };
  let nextRequests = 0;
  await page.route('**/api/v1/carrier-accounts?page=2&page_size=50', (route) => {
    nextRequests += 1;
    return route.fulfill({ json: { data: [later], meta: { correlation_id: 'page-2' } } });
  });
  await mount(page);
  const previous = page.getByRole('button', { name: 'Trang trước' });
  const next = page.getByRole('button', { name: 'Trang sau' });
  const lastOnFirst = page.getByText('GHN · Điểm gửi 50', { exact: true });
  await expect(lastOnFirst).toBeVisible();
  await expect(previous).toBeDisabled();
  await next.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId(`carrier-account-${later.id}`)).toBeVisible();
  await expect(lastOnFirst).toHaveCount(0);
  await expect(next).toBeDisabled();
  await expect(next).toBeFocused();
  await previous.click();
  await expect(lastOnFirst).toBeVisible();
  await expect(page.getByTestId(`carrier-account-${later.id}`)).toHaveCount(0);
  expect(nextRequests).toBe(1);
});

test('a failed page can retry the same request and an empty final page can return', async ({
  page,
}) => {
  const api = apis.get(page)!;
  api.accounts = Array.from({ length: 50 }, (_, index) => ({
    id: randomUUID(),
    key: '',
    alias: `Điểm gửi ${index + 1}`,
  }));
  let calls = 0;
  await page.route('**/api/v1/carrier-accounts?page=2&page_size=50', (route) => {
    if (++calls === 1) {
      const reply = err(503, 'SERVICE_UNAVAILABLE');
      return route.fulfill({ status: reply.status, json: reply.body });
    }
    return route.fulfill({ json: { data: [], meta: { correlation_id: 'end-of-list' } } });
  });
  await mount(page);
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.getByTestId('accounts-error')).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại', exact: true }).click();
  await expect(page.getByText('Không còn tài khoản hãng ở trang này.')).toBeVisible();
  await expect(page.getByTestId('accounts-empty')).toHaveCount(0);
  await page.getByRole('button', { name: 'Trang trước' }).click();
  await expect(page.getByText('GHN · Điểm gửi 50', { exact: true })).toBeVisible();
  expect(calls).toBe(2);
});

test('AC-CAR-02-13: warehouse scope survives an uncertain submit and exact retry', async ({
  page,
}) => {
  const api = apis.get(page)!;
  await page.route(WAREHOUSE_LIST, (route) =>
    route.fulfill({ json: warehouseEnvelope([warehouse]) })
  );
  await connect(page).click();
  const chooser = dialog(page).getByRole('button', { name: 'Chọn kho' });
  await chooser.focus();
  await page.keyboard.press('Enter');
  const scope = dialog(page).getByLabel('Phạm vi kết nối');
  await expect(scope).toBeFocused();
  await scope.selectOption(WAREHOUSE);
  await expect(dialog(page)).toContainText('Kho: Kho Hà Nội');
  await fill(page, 'GHN theo kho');
  api.next.push('commit-then-503');
  await dialog(page).getByRole('button', { name: 'Kết nối', exact: true }).click();
  await expect(scope).toBeDisabled();
  await dialog(page).getByRole('button', { name: 'Gửi lại yêu cầu' }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(api.posts).toHaveLength(2);
  expect(api.posts[0].postDataJSON().scope).toEqual({ shop_id: SHOP, warehouse_id: WAREHOUSE });
  expect(api.posts[1].postDataJSON()).toEqual(api.posts[0].postDataJSON());
  expect(api.posts[1].headers()['idempotency-key']).toBe(api.posts[0].headers()['idempotency-key']);
});

test('warehouse lookup retries a malformed scope and reports an empty list without sending', async ({
  page,
}) => {
  const api = apis.get(page)!;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  await page.route(WAREHOUSE_LIST, async (route) => {
    if (++calls === 1) {
      await held;
      return route.fulfill({ json: warehouseEnvelope([{ ...warehouse, merchant_id: WAREHOUSE }]) });
    }
    return route.fulfill({ json: warehouseEnvelope([]) });
  });
  await connect(page).click();
  await dialog(page).getByRole('button', { name: 'Chọn kho' }).click();
  await expect(dialog(page).getByRole('status')).toContainText('Đang tải danh sách kho');
  await expect(dialog(page).getByRole('button', { name: 'Kết nối', exact: true })).toBeDisabled();
  release();
  await expect(dialog(page).getByRole('status')).toContainText('Chưa tải được danh sách kho');
  await expect(dialog(page).getByText('Kho Hà Nội')).toHaveCount(0);
  await dialog(page).getByRole('button', { name: 'Thử tải lại danh sách kho' }).click();
  await expect(dialog(page).getByRole('status')).toContainText('Không có kho nào trong phạm vi');
  await expect(dialog(page)).toContainText('Toàn cửa hàng: Cửa hàng Hoa Mai');
  expect(api.posts).toHaveLength(0);
});

test('a forbidden warehouse lookup preserves the independently authorized shop flow', async ({
  page,
}) => {
  const api = apis.get(page)!;
  await page.route(WAREHOUSE_LIST, (route) => route.fulfill({ status: 403, json: {} }));
  await connect(page).click();
  await dialog(page).getByRole('button', { name: 'Chọn kho' }).click();
  await expect(dialog(page).getByRole('status')).toContainText(
    'Bạn không có quyền xem danh sách kho'
  );
  await fill(page, 'GHN toàn cửa hàng');
  await dialog(page).getByRole('button', { name: 'Kết nối', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(api.posts[0].postDataJSON().scope).toEqual({ shop_id: SHOP, warehouse_id: null });
});

test('a warehouse lookup that expires the session clears the credential and blocks connecting', async ({
  page,
}) => {
  const api = apis.get(page)!;
  await page.route(WAREHOUSE_LIST, (route) => route.fulfill({ status: 401, json: {} }));
  await connect(page).click();
  await fill(page, 'GHN hết phiên');
  await dialog(page).getByRole('button', { name: 'Chọn kho' }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('Phiên đăng nhập đã hết hạn');
  await expect(dialog(page).getByLabel('API token GHN')).toHaveValue('');
  await expect(dialog(page).getByRole('button', { name: 'Kết nối', exact: true })).toBeDisabled();
  await dialog(page).getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expectSignedOut(page);
  expect(api.posts).toHaveLength(0);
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
  await expect(list.getByText('Đang chờ kiểm tra kết nối', { exact: true })).toHaveCount(2);
  await expect(list.getByText('Đang hoạt động', { exact: true })).toHaveCount(0);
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
  await expect(page.getByLabel('Mã cửa hàng GHN')).toHaveValue('885123');
  await page.getByLabel('Tên gợi nhớ').fill('GHN Kho Đà Nẵng');
  await page.getByRole('button', { name: 'Kết nối', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Chưa xác nhận được kết quả');
  const reference = dialog(page).getByText('corr-car02-b', { exact: true });
  await expect(reference).toBeHidden();
  await dialog(page).getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(reference).toBeVisible();
  await expect(page.getByRole('alert')).not.toContainText('server text');
  await expect(page.getByLabel('Tên gợi nhớ')).toHaveAttribute('readonly', '');
  await page.getByRole('button', { name: 'Gửi lại yêu cầu' }).click();
  await expect(page.getByTestId('accounts-notice')).toContainText('GHN Kho Đà Nẵng');
  const keys = api.posts.map((r) => r.headers()['idempotency-key']);
  expect(keys[1]).not.toBe(keys[0]);
  expect(keys[2]).toBe(keys[1]);
  expect(api.posts[2].postData()).toBe(api.posts[1].postData());
  await expect(page.getByTestId('accounts-list').locator('tbody')).toHaveCount(1);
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
  await expect(page.getByLabel('Mã cửa hàng GHN')).toHaveAttribute('aria-invalid', 'true');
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
  const reference = page.getByTestId('accounts-error').getByText('corr-car02-b', { exact: true });
  await expect(reference).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(reference).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('accounts-forbidden')).toContainText('không có quyền xem');
  await expect(connect(page)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Về trang chủ' })).toHaveAttribute('href', '/');
  await expect(page.getByRole('link', { name: 'Mở trang Thông báo' })).toHaveAttribute(
    'href',
    '/settings/notifications'
  );
  await mount(page);
  await expect(page.getByTestId('accounts-expired')).toContainText('Phiên đăng nhập đã hết hạn');
  await page.getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expectSignedOut(page);
});
