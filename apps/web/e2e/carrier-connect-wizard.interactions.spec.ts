import { test, expect, type Page } from '@playwright/test';
import { meta, installApi, SHOP, submit, expectSecretAbsent } from './carrier-accounts-fixtures';

const routePattern = /\/api\/v1\/carrier-accounts\/([^/]+)\/connect-result\/([^/]+)$/;
const FIXTURE = 'fixture-g1-token';

async function expectWizardLayout(page: Page, carrier: string) {
  const wizard = page.getByTestId('connect-account-dialog');
  const alias = await wizard.getByLabel('Tên gợi nhớ').boundingBox();
  const token = await wizard.getByLabel(`API token ${carrier}`).boundingBox();
  const summary = wizard.locator('summary', { hasText: 'Nâng cao' });
  const collapsed = await summary.locator('..').boundingBox();
  const row = await summary.boundingBox();
  expect(token?.width).toBe(alias?.width);
  expect(token?.height).toBeGreaterThanOrEqual(44);
  expect(row?.height).toBeGreaterThanOrEqual(44);
  expect(collapsed?.height).toBeLessThanOrEqual(48);
}

test('G1-01/02/03: picker, GHTK payload and confirmation from the queued probe only', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await installApi(page);
  let reads = 0;
  await page.route(routePattern, async (route) => {
    const [, resource_id, command_id] = routePattern.exec(route.request().url())!;
    const done = ++reads === 2;
    expect(route.request().method()).toBe('GET');
    expect(route.request().postData()).toBeNull();
    expect(resource_id).toBe(api.accounts[0].id);
    await route.fulfill({
      json: {
        meta,
        data: {
          command_id,
          resource_id,
          status: done ? 'SUCCEEDED' : 'PENDING',
          result: done
            ? {
                account_status: 'ACTIVE',
                checked_at: null,
                latency_ms: 3,
                error_code: null,
                capabilities: ['AUTHENTICATE'],
              }
            : null,
        },
      },
    });
  });
  await page.getByRole('button', { name: 'Kết nối tài khoản hãng' }).click();
  const wizard = page.getByTestId('connect-account-dialog');
  await expect(wizard.getByRole('radio', { name: 'Viettel Post Sắp có' })).toBeDisabled();
  await expect(wizard.getByRole('radio', { name: 'J&T Express Sắp có' })).toBeDisabled();
  await expect(wizard.getByRole('link', { name: 'Mở GHN' })).toHaveAttribute(
    'href',
    'https://khachhang.ghn.vn/'
  );
  await wizard.getByLabel('API token GHN').fill(FIXTURE);
  await wizard.getByRole('radio', { name: 'GHTK', exact: true }).check();
  await expect(wizard.getByLabel('Mã cửa hàng GHN')).toHaveCount(0);
  await expect(wizard.getByLabel('API token GHTK')).toHaveValue('');
  await expect(wizard.getByRole('link', { name: 'Mở cấu hình API GHTK' })).toHaveAttribute(
    'href',
    'https://khachhang.giaohangtietkiem.vn/web/thong-tin-shop/cau-hinh-api'
  );
  await expect(wizard.getByRole('radio', { name: 'Thử nghiệm' })).toBeHidden();
  await expect(wizard).toContainText('Toàn cửa hàng: Cửa hàng Hoa Mai');
  await expect(wizard).not.toContainText(SHOP);
  await expectWizardLayout(page, 'GHTK');
  await wizard.getByLabel('Tên gợi nhớ').fill('GHTK Kho A');
  await wizard.getByLabel('API token GHTK').fill(FIXTURE);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await submit(page).click();
  await expect(page.getByTestId('accounts-notice')).toContainText('chưa được xác minh');
  await expect(page.getByTestId('connect-result')).toContainText('GHTK đã xác nhận token');
  await expect(page.getByTestId('connect-result').locator('svg[aria-hidden="true"]')).toBeVisible();
  expect(api.posts).toHaveLength(1);
  expect(api.posts[0].postDataJSON()).toEqual({
    carrier_code: 'GHTK',
    alias: 'GHTK Kho A',
    permission_profile: 'OBSERVE',
    environment: 'production',
    external_account_ref: null,
    scope: { shop_id: SHOP, warehouse_id: null },
    credential: { token: FIXTURE },
  });
  await expect(page.getByLabel('API token GHTK')).toHaveCount(0);
  await expectSecretAbsent(page);
  expect(
    await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))
  ).not.toContain(FIXTURE);
  expect(api.problems).toEqual([]);
});

test('G1-04: GHN sandbox is explicit and shop denial is distinct from token denial', async ({
  page,
}) => {
  const api = await installApi(page);
  await page.route(routePattern, async (route) => {
    const [, resource_id, command_id] = routePattern.exec(route.request().url())!;
    await route.fulfill({
      json: {
        meta,
        data: {
          command_id,
          resource_id,
          status: 'FAILED',
          result: {
            account_status: 'INVALID',
            checked_at: null,
            latency_ms: 1,
            error_code: 'CARRIER_SHOP_NOT_GRANTED',
            capabilities: ['AUTHENTICATE'],
          },
        },
      },
    });
  });
  await page.getByRole('button', { name: 'Kết nối tài khoản hãng' }).click();
  await expectWizardLayout(page, 'GHN');
  await page.getByText('Nâng cao', { exact: true }).click();
  await page.getByRole('radio', { name: 'Thử nghiệm' }).check();
  await page.getByLabel('Tên gợi nhớ').fill('GHN thử');
  await page.getByLabel('Mã cửa hàng GHN').fill('12345');
  await page.getByLabel('API token GHN').fill(FIXTURE);
  await submit(page).click();
  await expect(page.getByTestId('connect-result')).toContainText('Kiểm tra mã cửa hàng');
  await expect(page.getByTestId('connect-result')).not.toContainText('CARRIER_SHOP_NOT_GRANTED');
  expect(api.posts).toHaveLength(1);
  expect(api.posts[0].postDataJSON()).toMatchObject({
    carrier_code: 'GHN',
    environment: 'sandbox',
    external_account_ref: '12345',
  });
});

test('G1-04/05: changing environment clears token; ignore wrong receipt before auth guidance', async ({
  page,
}) => {
  const api = await installApi(page);
  let reads = 0;
  await page.route(routePattern, async (route) => {
    const [, resource_id, command_id] = routePattern.exec(route.request().url())!;
    const result = {
      account_status: 'INVALID',
      checked_at: null,
      latency_ms: 1,
      error_code: 'CARRIER_AUTH_REQUIRED',
      capabilities: [],
    };
    await route.fulfill({
      json: {
        meta,
        data: {
          command_id: ++reads === 1 ? resource_id : command_id,
          resource_id,
          status: 'FAILED',
          result,
        },
      },
    });
  });
  await page.getByRole('button', { name: 'Kết nối tài khoản hãng' }).click();
  const token = page.getByLabel('API token GHN');
  await token.fill(FIXTURE);
  await page.getByText('Nâng cao', { exact: true }).click();
  await page.getByRole('radio', { name: 'Thử nghiệm' }).check();
  await expect(token).toHaveValue('');
  await page.getByRole('radio', { name: 'Thực tế' }).check();
  await page.getByLabel('Tên gợi nhớ').fill('GHN Kho A');
  await page.getByLabel('Mã cửa hàng GHN').fill('12345');
  await token.fill(FIXTURE);
  await submit(page).click();
  await expect(page.getByTestId('connect-result')).toContainText('chưa được xác minh');
  await expect(page.getByTestId('connect-result')).toContainText('Hãng không chấp nhận token');
  await expect(page.getByTestId('connect-result')).toContainText('Nếu dùng token thử nghiệm');
  expect(reads).toBe(2);
  expect(api.posts).toHaveLength(1);
});
