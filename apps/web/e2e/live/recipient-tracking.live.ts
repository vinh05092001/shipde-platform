import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test.use({ baseURL: process.env.SHIPDE_RECIPIENT_WEB_URL || 'http://localhost:3000' });

const token = 'R'.repeat(43);
const path = '/recipient-tracking/' + token;
const endpoint = '**/api/v1/recipient-tracking/' + token;
const data = {
  carrier_code: 'GHN',
  tracking_code_masked: '******1234',
  current_status: 'OUT_FOR_DELIVERY',
  current_status_at: '2026-12-05T03:15:00Z',
  freshness: 'STALE',
  events: [
    { status: 'OUT_FOR_DELIVERY', occurred_at: '2026-12-05T03:15:00Z' },
    { status: 'IN_TRANSIT', occurred_at: '2026-12-04T08:00:00Z' },
  ],
  events_truncated: true,
  link_expires_at: '2026-12-19T08:00:00Z',
  recipient_name: 'PRIVATE_FIXTURE',
};

test('shows only the recipient projection on a public route', async ({ page }) => {
  await page.route(endpoint, async (route) => {
    expect(route.request().headers()).not.toHaveProperty('authorization');
    expect(route.request().headers()).not.toHaveProperty('referer');
    await route.fulfill({ json: { data } });
  });
  const response = await page.goto(path);
  expect(response?.headers()['cache-control']).toContain('no-store');
  expect(response?.headers()['referrer-policy']).toBe('no-referrer');
  expect(response?.headers()['x-robots-tag']).toBe('noindex');
  await expect(page.getByRole('heading', { name: 'Đang giao hàng' })).toBeVisible();
  await expect(page.getByText('Có thể đã cũ')).toBeVisible();
  await expect(page.locator('ol li[aria-current="step"]')).toHaveText(/Đang giao hàng/);
  await expect(page.locator('ol li').nth(1)).not.toHaveAttribute('aria-current', 'step');
  await expect(page.getByText('******1234')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Hành trình' }).locator('li')).toHaveText([
    /Đang giao hàng/,
    /Đang vận chuyển/,
  ]);
  await expect(page.getByText('PRIVATE_FIXTURE')).toHaveCount(0);
  await expect(page.getByRole('navigation')).toHaveCount(0);
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    ).toBe(true);
    const audit = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze();
    expect(audit.violations).toEqual([]);
  }
});

test('retries a temporary failure and treats unsuccessful links uniformly', async ({ page }) => {
  let reads = 0;
  await page.route(endpoint, async (route) => {
    reads += 1;
    await route.fulfill({ status: reads === 1 ? 503 : 404, json: { detail: 'PRIVATE_FIXTURE' } });
  });
  await page.goto(path);
  await expect(page.getByText('Chưa thể tải hành trình')).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByText('Liên kết không còn hiệu lực')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
  await expect(page.getByText('PRIVATE_FIXTURE')).toHaveCount(0);
  await page.goto('/recipient-tracking/invalid');
  await expect(page.getByText('Liên kết không còn hiệu lực')).toBeVisible();
  expect(reads).toBe(2);
});

test('shows final and no-event states', async ({ page }) => {
  let reads = 0;
  await page.route(endpoint, async (route) => {
    reads += 1;
    await route.fulfill({
      json: {
        data:
          reads === 1
            ? { ...data, current_status: 'DELIVERED', freshness: 'FINAL' }
            : {
                ...data,
                freshness: 'NO_EVENTS',
                current_status_at: null,
                events: [],
                events_truncated: false,
              },
      },
    });
  });
  await page.goto(path);
  await expect(page.getByText('Đã kết thúc hành trình')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Chưa có tin từ hãng')).toBeVisible();
  await expect(page.getByText('Chưa có mốc vận chuyển.')).toBeVisible();
});
