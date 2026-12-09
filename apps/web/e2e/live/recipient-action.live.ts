import { expect, test } from '@playwright/test';

test.use({ baseURL: process.env.SHIPDE_RECIPIENT_WEB_URL || 'http://localhost:3000' });

const token = 'A'.repeat(43);
const path = '/recipient-tracking/' + token;
const resource = '**/api/v1' + path;
const openTracking = {
  carrier_code: 'GHN',
  tracking_code_masked: '******1234',
  current_status: 'OUT_FOR_DELIVERY',
  current_status_at: '2026-12-05T03:15:00Z',
  freshness: 'FRESH',
  events: [],
  events_truncated: false,
  link_expires_at: '2026-12-19T08:00:00Z',
};

test('uses one command after an uncertain result, with no session or referral', async ({
  page,
}) => {
  await page.route(resource, (route) => route.fulfill({ json: { data: openTracking } }));
  const sent: { key: string; body: unknown }[] = [];
  await page.route(resource + '/actions', async (route) => {
    const request = route.request();
    expect(request.method()).toBe('POST');
    expect(request.headers()).not.toHaveProperty('authorization');
    expect(request.headers()).not.toHaveProperty('referer');
    const key = request.headers()['idempotency-key'];
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    sent.push({ key, body: request.postDataJSON() });
    if (sent.length === 1) {
      await route.fulfill({ status: 429, json: { error: { code: 'RATE_LIMITED' } } });
      return;
    }
    await route.fulfill({
      status: 200,
      json: { data: { type: 'DELIVERY_INSTRUCTIONS', status: 'RECORDED', delivery_date: null } },
    });
  });

  await page.goto(path);
  await page.getByLabel('Loại yêu cầu').selectOption('DELIVERY_INSTRUCTIONS');
  const instructions = page.getByLabel('Lời nhắn');
  await instructions.fill('  Gọi trước khi giao  ');
  await page.getByRole('button', { name: 'Gửi yêu cầu' }).click();
  await expect(page.getByRole('region', { name: 'Yêu cầu giao' }).getByRole('alert')).toContainText(
    'Đã gửi quá nhiều lần'
  );
  await expect(instructions).toBeDisabled();
  await page.route(resource, (route) => route.fulfill({ status: 503, json: {} }));
  await page.getByRole('button', { name: 'Cập nhật đơn' }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Chưa thể tải hành trình' })
  ).toBeVisible();
  await expect(instructions).toBeDisabled();
  await page.getByRole('button', { name: 'Thử gửi lại' }).click();
  await expect(page.getByRole('region', { name: 'Yêu cầu giao' }).getByRole('status')).toHaveText(
    'Đã ghi nhận yêu cầu. Hãng vận chuyển chưa xác nhận.'
  );
  await expect(instructions).toHaveValue('');
  expect(sent).toHaveLength(2);
  expect(sent[0].body).toEqual({
    type: 'DELIVERY_INSTRUCTIONS',
    instructions: 'Gọi trước khi giao',
  });
  expect(sent[1]).toEqual(sent[0]);
});

test('uses the requested Vietnam date, handles a carrier refusal, and clears an expired link', async ({
  page,
}) => {
  await page.route(resource, (route) => route.fulfill({ json: { data: openTracking } }));
  let posts = 0;
  await page.route(resource + '/actions', (route) => {
    posts += 1;
    const body = route.request().postDataJSON();
    expect(body).toEqual({ type: 'RESCHEDULE', delivery_date: body.delivery_date });
    expect(body.delivery_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    return route.fulfill({
      status: posts === 1 ? 422 : 404,
      json: {
        error: {
          code: posts === 1 ? 'UNSUPPORTED' : 'RESOURCE_NOT_FOUND',
          message: 'SERVER_INTERNAL',
        },
      },
    });
  });
  await page.goto(path);
  const date = page.getByLabel('Ngày giao mới');
  const firstDay = await date.getAttribute('min');
  if (!firstDay) throw new Error('Expected the earliest Vietnam date');
  await date.fill(firstDay);
  await page.getByRole('button', { name: 'Gửi yêu cầu' }).click();
  await expect(page.getByRole('region', { name: 'Yêu cầu giao' }).getByRole('alert')).toHaveText(
    'Hãng vận chuyển chưa hỗ trợ yêu cầu này.'
  );
  await expect(page.getByText('SERVER_INTERNAL')).toHaveCount(0);
  await page.getByRole('button', { name: 'Gửi yêu cầu' }).click();
  await expect(page.getByRole('heading', { name: 'Liên kết không còn hiệu lực' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Yêu cầu giao' })).toHaveCount(0);
  await expect(page.getByText(openTracking.tracking_code_masked)).toHaveCount(0);
});

test('hides the form after a completed shipment', async ({ page }) => {
  await page.route(resource, (route) =>
    route.fulfill({
      json: { data: { ...openTracking, current_status: 'DELIVERED', freshness: 'FINAL' } },
    })
  );
  await page.goto(path);
  await expect(page.getByRole('heading', { name: 'Đã giao' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Yêu cầu giao' })).toHaveCount(0);
});
