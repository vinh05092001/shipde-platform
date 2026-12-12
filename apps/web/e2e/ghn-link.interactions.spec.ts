import { randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { connect, dialog, installApi, meta, ORIGIN } from './carrier-accounts-fixtures';

const route = (path: string) => '**/api/v1/carrier-accounts/ghn-link/' + path;
const alias = 'Kho Hoa Mai';
const phone = '0900000000';
const acct = randomUUID();
const code = () => String(randomBytes(3).readUIntBE(0, 3) % 1_000_000).padStart(6, '0');
const send = (page: Page) => dialog(page).getByRole('button', { name: 'Gửi mã', exact: true });
const verify = (page: Page) => dialog(page).getByRole('button', { name: 'Xác nhận', exact: true });
const otpTab = (page: Page) => dialog(page).getByRole('tab', { name: /Kết nối bằng OTP/ });
const otpInput = (page: Page) => dialog(page).getByLabel('Mã OTP', { exact: true });

async function capture(page: Page, state: string, width: number, scope = '[role="dialog"]') {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  const result = await new AxeBuilder({ page })
    .include(scope)
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(result.violations).toEqual([]);
  await page.screenshot({
    path: test.info().outputPath(`${state}-${width}.png`),
    animations: 'disabled',
  });
}

async function availability(page: Page, environments: string[]) {
  await page.route(route('availability'), (r) => {
    expect(r.request().method()).toBe('GET');
    return r.fulfill({ json: { data: { environments }, meta } });
  });
}

async function start(page: Page) {
  await connect(page).click();
  await otpTab(page).click();
  await dialog(page).getByLabel('Tên gợi nhớ').fill(alias);
  await dialog(page).getByLabel('Mã cửa hàng GHN').fill('93');
  await dialog(page).getByLabel('Số điện thoại chủ cửa hàng GHN').fill(phone);
}

function challenge(linkId: string, ttl: number, now = Date.now()) {
  return {
    data: {
      link_id: linkId,
      masked_phone: '•••• 0000',
      ttl,
      expires_at: new Date(now + ttl * 1000).toISOString(),
      resend_at: new Date(now + 60_000).toISOString(),
    },
    meta,
  };
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`${viewport.width}px: availability is read-only and OTP stays hidden when off or on GHTK`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const api = await installApi(page);
    await availability(page, []);
    let mutations = 0;
    await page.route(route('otp'), (r) => {
      mutations++;
      return r.abort();
    });
    const observed = page.waitForResponse((r) => r.url().endsWith('/ghn-link/availability'));
    await connect(page).click();
    await observed;
    await expect(otpTab(page)).toHaveCount(0);
    await expect(dialog(page).getByLabel('API token GHN')).toBeVisible();
    await capture(page, 'feature-off', viewport.width);
    await dialog(page).getByRole('radio', { name: 'GHTK', exact: true }).check();
    await expect(dialog(page).getByLabel('API token GHTK')).toBeVisible();
    await expect(otpTab(page)).toHaveCount(0);
    expect(mutations).toBe(0);
    expect(api.problems).toEqual([]);
  });

  test(`${viewport.width}px: GHN wrong code can be corrected; successful OTP uses the result notice without token polling`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const api = await installApi(page);
    await availability(page, ['sandbox']);
    const linkId = randomBytes(24).toString('base64url');
    const right = viewport.width === 390 ? '00000427' : '0427';
    const wrong = String((Number(right[0]) + 1) % 10) + right.slice(1);
    let sent = 0;
    let checked = 0;
    let tokenPolls = 0;
    await page.route('**/connect-result/**', (r) => {
      tokenPolls++;
      return r.abort();
    });
    await page.route(route('otp'), (r) => {
      sent++;
      expect(r.request().postDataJSON()).toEqual({
        phone,
        shop_id: 93,
        environment: 'sandbox',
        alias,
      });
      return r.fulfill({ json: challenge(linkId, 90) });
    });
    await page.route(route('verify'), (r) => {
      expect(r.request().postDataJSON()).toEqual({ link_id: linkId, otp: checked ? right : wrong });
      if (checked++ === 0)
        return r.fulfill({
          status: 400,
          json: { error: { code: 'OTP_NOT_VALID', message: linkId }, meta },
        });
      api.accounts.push({ key: linkId, id: acct, alias, status: 'ACTIVE' });
      return r.fulfill({ json: { data: { status: 'CONNECTED', account_id: acct }, meta } });
    });
    await start(page);
    await expect(dialog(page).getByLabel('Môi trường')).toHaveValue('sandbox');
    for (const control of [
      otpTab(page),
      dialog(page).getByLabel('Số điện thoại chủ cửa hàng GHN'),
      send(page),
      dialog(page).getByRole('button', { name: 'Đóng', exact: true }),
    ]) {
      expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    await capture(page, 'phone-store', viewport.width);
    await send(page).click();
    await expect(dialog(page).getByText(/Mã gửi tới .* giây/)).toBeVisible();
    await expect(dialog(page).getByLabel('Số điện thoại chủ cửa hàng GHN')).toHaveValue(
      '•••• 0000'
    );
    await expect(otpInput(page)).toBeFocused();
    expect((await otpInput(page).boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await capture(page, 'otp-code', viewport.width);
    await otpInput(page).fill('042');
    await verify(page).click();
    await expect(dialog(page).getByRole('alert')).toHaveText('Nhập mã OTP gồm 4–8 chữ số.');
    expect(checked).toBe(0);
    await otpInput(page).fill(wrong);
    await verify(page).click();
    await expect(dialog(page).getByRole('alert')).toHaveText(/Mã xác thực không đúng/);
    await expect(dialog(page).getByText(linkId)).toHaveCount(0);
    await otpInput(page).fill(right);
    await verify(page).click();
    const result = page.getByTestId('connect-result');
    await expect(result.getByText('Đã kết nối GHN', { exact: true })).toBeVisible();
    await expect(result).toContainText(alias);
    await expect(result).toContainText('chỉ để theo dõi');
    await expect(result).toContainText('xoá nhân viên Ship Dễ');
    await expect(result.locator('svg[aria-hidden="true"]')).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.getByTestId('accounts-list')).toContainText(alias);
    await capture(page, 'success', viewport.width, '[data-testid="accounts-notice"]');
    expect([sent, checked, tokenPolls]).toEqual([1, 2, 0]);
    expect(api.posts).toHaveLength(0);
    expect(api.problems).toEqual([]);
  });

  test(`${viewport.width}px: duplicate-store refusal never opens a challenge and switching carrier leaves OTP`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const api = await installApi(page);
    await availability(page, ['sandbox']);
    await page.route(route('otp'), (r) =>
      r.fulfill({
        status: 409,
        json: { error: { code: 'CARRIER_STORE_ALREADY_LINKED', message: randomUUID() }, meta },
      })
    );
    await start(page);
    await send(page).click();
    const store = dialog(page).getByLabel('Mã cửa hàng GHN');
    const alert = dialog(page).getByRole('alert');
    const refusal = 'Cửa hàng GHN đã liên kết với shop khác trên Ship Dễ.';
    const nextStep = 'Kiểm tra lại mã cửa hàng, hoặc liên hệ hỗ trợ nếu đây là cửa hàng của bạn.';
    await expect(store).toHaveAttribute('aria-invalid', 'true');
    await expect(store).toHaveAccessibleDescription(`${refusal} ${nextStep}`);
    await expect(alert).toContainText(refusal);
    await expect(alert).toContainText(nextStep);
    await expect(alert.locator('svg[aria-hidden="true"]')).toBeVisible();
    expect((await store.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await expect(otpInput(page)).toHaveCount(0);
    await capture(page, 'store-refusal', viewport.width);
    await store.fill('94');
    await expect(store).toHaveAttribute('aria-invalid', 'false');
    await expect(alert).toHaveCount(0);
    await dialog(page).getByRole('radio', { name: 'GHTK', exact: true }).check();
    await expect(dialog(page).getByLabel('API token GHTK')).toBeVisible();
    await expect(otpTab(page)).toHaveCount(0);
    expect(api.problems).toEqual([]);
  });
}

test('mobile expiry and cooldown allow only an explicit resend; owner refusal is localized', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await installApi(page);
  await page.clock.install();
  await availability(page, ['sandbox']);
  let sent = 0;
  await page.route(route('otp'), async (r) => {
    sent++;
    const now = await page.evaluate(() => Date.now());
    return r.fulfill({ json: challenge(randomBytes(24).toString('base64url'), 15, now) });
  });
  await page.route(route('verify'), (r) =>
    r.fulfill({
      status: 400,
      json: { error: { code: 'CLIENT_NOT_BELONG_OF_SHOP', message: phone }, meta },
    })
  );
  await start(page);
  await send(page).click();
  await expect(otpInput(page)).toBeVisible();
  await page.clock.fastForward(17_000);
  await expect(dialog(page).getByText('Mã đã hết hạn. Hãy gửi lại mã.')).toBeVisible();
  await expect(verify(page)).toBeDisabled();
  await expect(dialog(page).getByRole('button', { name: /Gửi lại sau/ })).toBeDisabled();
  await page.clock.fastForward(45_000);
  expect(sent).toBe(1);
  await dialog(page).getByRole('button', { name: 'Gửi lại mã', exact: true }).click();
  await expect(otpInput(page)).toBeEnabled();
  await otpInput(page).fill(code());
  await verify(page).click();
  await expect(dialog(page).getByRole('alert')).toHaveText(/Số điện thoại không phải của chủ/);
  await expect(verify(page)).toBeDisabled();
  await expect(dialog(page).getByRole('button', { name: 'Sửa thông tin' })).toBeEnabled();
  expect(sent).toBe(2);
  expect(api.problems).toEqual([]);
});

for (const interruption of ['lost response', 'alias conflict'] as const) {
  test(`checking a saved grant after ${interruption} reports success only for the active account`, async ({
    page,
  }) => {
    const api = await installApi(page);
    await availability(page, ['sandbox']);
    const link_id = randomBytes(24).toString('base64url');
    const otp = code();
    let sent = 0;
    let checked = 0;
    const conflict = { error: { code: 'CARRIER_ACCOUNT_ALIAS_CONFLICT' }, meta };
    await page.route(route('otp'), (r) => {
      sent++;
      return r.fulfill({ json: challenge(link_id, 90) });
    });
    await page.route(route('verify'), (r) => {
      checked++;
      expect(r.request().method()).toBe('POST');
      expect(r.request().postDataJSON()).toEqual(checked === 1 ? { link_id, otp } : { link_id });
      if (checked === 1)
        return interruption === 'lost response'
          ? r.abort()
          : r.fulfill({ status: 409, json: conflict });
      if (checked === 2)
        return interruption === 'lost response'
          ? r.fulfill({ json: { data: { status: 'RECONCILE' }, meta } })
          : r.fulfill({ status: 409, json: conflict });
      api.accounts.push({ key: link_id, id: acct, alias, status: 'ACTIVE' });
      return r.fulfill({ json: { data: { status: 'CONNECTED', account_id: acct }, meta } });
    });
    await start(page);
    await send(page).click();
    await otpInput(page).fill(otp);
    await verify(page).click();
    await expect(dialog(page).getByRole('status')).toContainText('đang chờ đối chiếu với GHN');
    await expect(verify(page)).toHaveCount(0);
    await expect(send(page)).toHaveCount(0);
    await expect(otpInput(page)).toHaveCount(0);
    await expect(dialog(page).getByRole('tab', { name: 'Dán token' })).toBeDisabled();
    const recheck = dialog(page).getByRole('button', { name: 'Kiểm tra lại kết quả' });
    const pending = page.waitForResponse((r) => r.url().endsWith('/ghn-link/verify'));
    await recheck.click();
    await pending;
    await expect(recheck).toBeEnabled();
    await expect(dialog(page).getByText(/liên hệ hỗ trợ/i)).toBeVisible();
    await expect(page.getByTestId('connect-result')).toHaveCount(0);
    await recheck.click();
    await expect(page.getByTestId('connect-result')).toContainText('Đã kết nối GHN');
    await expect(page.getByTestId('accounts-list')).toContainText(alias);
    expect([sent, checked]).toEqual([1, 3]);
    expect(api.problems).toEqual(
      interruption === 'lost response'
        ? [`request failed: ${ORIGIN}/api/v1/carrier-accounts/ghn-link/verify`]
        : []
    );
  });
}

test('flag disabled between availability and send restores the token method without retry', async ({
  page,
}) => {
  const api = await installApi(page);
  await availability(page, ['sandbox']);
  let sent = 0;
  await page.route(route('otp'), (r) => {
    sent++;
    return r.fulfill({
      status: 503,
      json: { error: { code: 'CARRIER_LINKING_UNAVAILABLE' }, meta },
    });
  });
  await start(page);
  await send(page).click();
  await expect(otpTab(page)).toHaveCount(0);
  await expect(dialog(page).getByLabel('API token GHN')).toBeVisible();
  await expect(dialog(page).getByRole('alert')).toHaveText(/Kết nối bằng OTP chưa khả dụng/);
  expect(sent).toBe(1);
  expect(api.problems).toEqual([]);
});

test('the API attempt limit stops further verification', async ({ page }) => {
  const api = await installApi(page);
  await availability(page, ['sandbox']);
  const linkId = randomBytes(24).toString('base64url');
  let checked = 0;
  await page.route(route('otp'), (r) => r.fulfill({ json: challenge(linkId, 90) }));
  await page.route(route('verify'), (r) => {
    checked++;
    return r.fulfill({
      status: 429,
      json: { error: { code: 'OTP_ATTEMPT_LIMIT', message: linkId }, meta },
    });
  });
  await start(page);
  await send(page).click();
  await otpInput(page).fill(code());
  await verify(page).click();
  await expect(dialog(page).getByRole('alert')).toHaveText(/Đã quá số lần xác nhận/);
  await expect(verify(page)).toBeDisabled();
  await expect(otpInput(page)).toHaveValue('');
  expect(checked).toBe(1);
  expect(api.problems).toEqual([]);
});
