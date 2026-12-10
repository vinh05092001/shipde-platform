import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';

// Public recipient page, stubbed: the bundle mounts the real component and every API answer is
// routed, so no app server or session is involved. The page must send no credentials and must
// show only what the recipient projection returns.
const ORIGIN = 'http://recipient.test';
const TOKEN = 'R'.repeat(43);
const ENDPOINT = `${ORIGIN}/api/v1/recipient-tracking/${TOKEN}`;
const DATA = {
  carrier_code: 'GHN',
  tracking_code_masked: '******1234',
  current_status: 'OUT_FOR_DELIVERY',
  current_status_at: '2026-12-05T03:15:00Z',
  freshness: 'STALE',
  events: [
    { status: 'OUT_FOR_DELIVERY', occurred_at: '2026-12-05T03:15:00Z' },
    { status: 'IN_TRANSIT', occurred_at: '2026-12-04T08:00:00Z' },
  ],
  events_truncated: false,
  link_expires_at: '2026-12-19T08:00:00Z',
  // A field the projection never sends; the page must not render extras even if one appears.
  recipient_name: 'PRIVATE_FIXTURE',
};

let script: string;

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { RecipientTrackingPage } from './src/features/recipient-tracking/RecipientTrackingPage';
        window.mountRecipient = (token) =>
          createRoot(document.getElementById('root')).render(
            React.createElement(RecipientTrackingPage, { token }));`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    define: {
      'process.env': '{}',
      'process.env.NODE_ENV': '"test"',
      'process.env.NEXT_PUBLIC_API_URL': `"${ORIGIN}"`,
    },
    tsconfig: resolve('tsconfig.json'),
  });
  script = bundle.outputFiles[0].text;
});

async function mount(page: Page, answers: Array<{ status?: number; json: unknown }>) {
  const requests: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (request.url().startsWith(`${ORIGIN}/api/`)) requests.push(request.url());
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Theo dõi đơn</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.route(ENDPOINT, (route) => {
    expect(route.request().headers()).not.toHaveProperty('authorization');
    const answer = answers.length > 1 ? answers.shift()! : answers[0];
    return route.fulfill(answer);
  });
  await page.goto(`${ORIGIN}/`);
  await page.addScriptTag({ content: script });
  await page.evaluate(
    (token) => (window as never as { mountRecipient(t: string): void }).mountRecipient(token),
    TOKEN
  );
  return { requests, errors };
}

test('leads with the current status, highlights the newest event and shows only the projection', async ({
  page,
}) => {
  const { requests, errors } = await mount(page, [{ json: { data: DATA } }]);
  await expect(page.getByRole('heading', { level: 2, name: 'Đang giao hàng' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Theo dõi đơn' })).toHaveCount(1);
  await expect(page.getByText('Mốc vận chuyển hiển thị', { exact: true })).toBeVisible();
  const history = page.getByRole('list', { name: 'Hành trình' });
  await expect(history).toHaveAttribute('data-testid', 'tracking-events');
  const events = history.locator('li');
  await expect(events).toHaveCount(2);
  await expect(events.nth(0)).toHaveAttribute('aria-current', 'step');
  await expect(events.nth(0)).toContainText('Mới nhất');
  await expect(events.nth(1)).not.toHaveAttribute('aria-current', 'step');
  // Masking stays exactly as the API returned it; nothing outside the projection is shown.
  await expect(page.getByLabel('Mã vận đơn')).toHaveText('******1234');
  await expect(page.locator('body')).not.toContainText('PRIVATE_FIXTURE');
  await expect(page.locator('body')).not.toContainText(TOKEN);
  await expect(page.getByText('OUT_FOR_DELIVERY', { exact: true })).toHaveCount(0);
  expect(requests).toEqual([ENDPOINT]);

  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    ).toBe(true);
  }
  const audit = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(audit.violations).toEqual([]);
  expect(errors).toEqual([]);
});

test('refresh re-reads the link, keeps the last status on failure and updates on success', async ({
  page,
}) => {
  const delivered = {
    ...DATA,
    current_status: 'DELIVERED',
    current_status_at: '2026-12-05T06:00:00Z',
    events: [{ status: 'DELIVERED', occurred_at: '2026-12-05T06:00:00Z' }, ...DATA.events],
  };
  const { requests, errors } = await mount(page, [
    { json: { data: DATA } },
    { status: 503, json: {} },
    { json: { data: delivered } },
  ]);
  const refresh = page.getByRole('button', { name: 'Cập nhật đơn' });
  await expect(page.getByRole('heading', { level: 2, name: 'Đang giao hàng' })).toBeVisible();

  await refresh.click();
  await expect(page.getByRole('alert')).toContainText('Chưa thể tải hành trình');
  await expect(page.getByRole('heading', { level: 2, name: 'Đang giao hàng' })).toBeVisible();
  expect(requests).toHaveLength(2);

  await refresh.click();
  await expect(page.getByRole('heading', { level: 2, name: 'Đã giao' })).toBeVisible();
  await expect(page.getByTestId('tracking-events').locator('li').first()).toHaveAttribute(
    'aria-current',
    'step'
  );
  expect(requests).toHaveLength(3);
  expect(errors).toEqual([]);
});

test('a failed first load offers a retry that loads the status', async ({ page }) => {
  const { requests } = await mount(page, [{ status: 503, json: {} }, { json: { data: DATA } }]);
  await expect(page.getByRole('alert').getByText('Chưa thể tải hành trình')).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Đang giao hàng' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
  expect(requests).toHaveLength(2);
});
