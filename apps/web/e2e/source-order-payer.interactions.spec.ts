import { expect, test } from '@playwright/test';
import {
  allowHttp,
  created,
  fillOrder,
  mount,
  registerOrderHarness,
  stubCreate,
} from './source-order-fixtures';

registerOrderHarness();

for (const profilePayer of ['SHOP', 'RECIPIENT', undefined, 'UNSUPPORTED']) {
  test(`new manual order starts with the supported shop payer: ${profilePayer}`, async ({
    page,
  }) => {
    await page.route('**/api/v1/shops/profile', (route) =>
      route.fulfill({ json: { success: true, data: { default_fee_payer: profilePayer } } })
    );
    await mount(page);
    const payer = page.getByLabel('Bên trả phí');
    const supported = profilePayer === 'SHOP' || profilePayer === 'RECIPIENT';
    await expect(payer).toHaveValue(supported ? profilePayer : '');
    if (!supported) {
      await page.getByRole('button', { name: 'Lưu đơn' }).click();
      await expect(payer).toHaveAttribute('aria-invalid', 'true');
    }
  });
}

test('the selected payer survives a failed save; the saved detail keeps its recorded payer', async ({
  page,
}) => {
  let profileReads = 0;
  await page.route('**/api/v1/shops/profile', (route) => {
    profileReads++;
    return route.fulfill({ json: { success: true, data: { default_fee_payer: 'SHOP' } } });
  });
  allowHttp(page, 503);
  const posts = await stubCreate(
    page,
    { status: 503, json: { error: { code: 'SERVICE_UNAVAILABLE' } } },
    created
  );
  await mount(page);
  const payer = page.getByLabel('Bên trả phí');
  await expect(payer).toHaveValue('SHOP');
  const form = await fillOrder(page); // Operator chooses RECIPIENT.
  const save = form.getByRole('button', { name: 'Lưu đơn' });
  await save.click();
  await expect.poll(() => posts.length).toBe(1);
  await expect(save).toBeEnabled();
  await expect(payer).toHaveValue('RECIPIENT');
  await save.click();
  const detail = page.getByTestId('source-order-detail');
  await expect(detail.getByRole('region', { name: 'Thanh toán' })).toContainText(
    'Người nhận trả phí'
  );
  expect(posts).toHaveLength(2);
  expect(posts[0].body.fee_payer).toBe('RECIPIENT');
  expect(posts[1]).toEqual(posts[0]);
  expect(profileReads).toBe(1);
  await page.getByRole('button', { name: 'Tạo đơn khác' }).click();
  await expect(payer).toHaveValue('SHOP');
});

test('forbidden shop profile does not prevent manual payer selection', async ({ page }) => {
  allowHttp(page, 403);
  await page.route('**/api/v1/shops/profile', (route) =>
    route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } })
  );
  await mount(page);
  const payer = page.getByLabel('Bên trả phí');
  await expect(payer).toHaveValue('');
  await payer.selectOption('OTHER');
  await expect(payer).toHaveValue('OTHER');
});
