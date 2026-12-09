import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

const LINK_NAME = 'Mở nhận đơn OMS/POS';
const BATCH_ID = '00000000-0000-4000-8000-0000000000b1';
const ACTOR_ID = '00000000-0000-4000-8000-0000000000a1';

test.use({ serviceWorkers: 'block' });

async function openOrderList(page: Page, permissions: string[]) {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  // The display role stays the same in both cases. Only the server role grants differ.
  await page.addInitScript(() => {
    localStorage.setItem('shipde_token', 'fixture-ingestion-handoff');
    localStorage.setItem(
      'shipde_user',
      JSON.stringify({ id: 'operator', role: 'OPS_CSKH', full_name: 'Vận hành' })
    );
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'fixture-shop' }));
  });
  await page.route('https://fonts.googleapis.com/**', (route) =>
    route.fulfill({ contentType: 'text/css', body: '' })
  );
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = {
      'access-control-allow-origin': new URL(page.url()).origin,
      'access-control-allow-methods': 'GET, OPTIONS',
      'access-control-allow-headers': 'authorization',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (
      req.method() === 'GET' &&
      req.headers().authorization === 'Bearer fixture-ingestion-handoff'
    ) {
      if (url.pathname === '/api/v1/me') {
        return route.fulfill({
          headers,
          json: { data: { role: 'OPS_CSKH', custom_role_id: 'fixture-role' } },
        });
      }
      if (url.pathname === '/api/v1/roles') {
        const role = {
          id: 'fixture-role',
          is_system: false,
          code: null,
          permissions: permissions.map((code) => ({ code })),
        };
        return route.fulfill({ headers, json: { data: { roles: [role] } } });
      }
      if (url.pathname === '/api/v1/orders') {
        return route.fulfill({
          headers,
          json: {
            data: [],
            meta: { correlation_id: 'handoff-orders', page: 1, page_size: 20, has_more: false },
          },
        });
      }
      if (url.pathname === '/api/v1/orders/ingestions') {
        const pageNum = Number(url.searchParams.get('page') || '1');
        const pageSize = Number(url.searchParams.get('page_size') || '20');
        return route.fulfill({
          headers,
          json: {
            data: [
              {
                batch_id: BATCH_ID,
                source_system: 'PANCAKE',
                channel: 'API',
                ingested_at: '2026-12-06T07:15:00.000Z',
                ingested_by: ACTOR_ID,
                row_count: 2,
                created: 1,
                replayed: 1,
                rejected: 0,
              },
            ],
            meta: {
              correlation_id: 'handoff-history',
              page: pageNum,
              page_size: pageSize,
              has_more: false,
            },
          },
        });
      }
    }
    problems.push(`Unexpected ${req.method()} ${url.pathname}`);
    return route.abort();
  });

  // The handoff sits on the real order list (SCR-ORD-01); the sample Control Tower is gone.
  await page.goto('/orders');
  await expect(page.getByTestId('source-order-list-empty')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Đồng bộ POS' })).toHaveCount(0);
  await expect(page.getByText('Pancake POS: Đã Kết Nối')).toHaveCount(0);
  return problems;
}

async function captureRoute(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(name + '.png');
  await page.screenshot({ path, fullPage: true });
  await info.attach(name, { path, contentType: 'image/png' });
  expect
    .soft(await page.locator('html').evaluate((el) => el.scrollWidth - el.clientWidth), name)
    .toBe(0);
  const { violations } = await new AxeBuilder({ page })
    .options({ preload: { assets: ['media'] } })
    .analyze();
  expect
    .soft(
      violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) })),
      name
    )
    .toEqual([]);
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`Order list hands off to the real ingestion route by keyboard at ${viewport.width}px`, async ({
    page,
  }, info) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    const problems = await openOrderList(page, ['order:view_create', 'order:view']);
    const link = page.getByRole('link', { name: LINK_NAME });
    await expect(link).toHaveAttribute('href', '/orders/ingestions');
    await captureRoute(page, info, `order-list-ingestion-${viewport.width}`);
    for (
      let tabs = 0;
      tabs < 80 && !(await link.evaluate((el) => el === document.activeElement));
      tabs++
    ) {
      await page.keyboard.press('Tab');
    }
    await expect(link).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/orders\/ingestions$/);
    await expect(page.getByRole('heading', { name: 'Nhận đơn từ OMS/POS' })).toBeVisible();
    await expect(page.getByTestId('ingest-tab-send')).toBeVisible();
    await expect(page.getByTestId('ingest-tab-file')).toBeVisible();
    await expect(page.getByTestId('ingest-tab-history')).toBeVisible();
    await captureRoute(page, info, `order-ingestion-creator-${viewport.width}`);
    await expect(page.getByText('Chọn tệp', { exact: true })).toBeVisible();
    await expect(page.getByText('Chưa chọn tệp', { exact: true })).toBeVisible();
    const input = page.getByLabel('Tệp JSON xuất từ OMS/POS');
    await input.setInputFiles({
      name: 'lo-don.json',
      mimeType: 'application/json',
      buffer: Buffer.from('[{"external_id":"UI-PROOF-01"}]'),
    });
    await expect(page.getByText('lo-don.json', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Hoặc dán nội dung lô đơn (JSON, tối đa 100 đơn)')).toHaveValue(
      '[{"external_id":"UI-PROOF-01"}]'
    );
    await page.evaluate(() => {
      File.prototype.text = async () => {
        throw new DOMException('fixture unavailable', 'NotReadableError');
      };
    });
    await input.setInputFiles({
      name: 'lo-don-loi.json',
      mimeType: 'application/json',
      buffer: Buffer.from('[]'),
    });
    await expect(page.getByTestId('ingest-panel').getByRole('alert')).toContainText(
      'Không đọc được tệp JSON'
    );
    await expect(page.getByTestId('ingest-send')).toBeDisabled();
    expect(problems).toEqual([]);
  });
}

test('a view-only user sees no order-list handoff and reads ingestion history without submit controls', async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const problems = await openOrderList(page, ['order:view']);
  await expect(page.getByRole('link', { name: LINK_NAME })).toHaveCount(0);
  await page.goto('/orders/ingestions');
  await expect(page.getByTestId('ingest-history-panel')).toBeVisible();
  await expect(page.getByText('Pancake')).toBeVisible();
  await expect(page.getByTestId('ingest-tab-send')).toHaveCount(0);
  await expect(page.getByTestId('ingest-tab-file')).toHaveCount(0);
  await expect(page.getByTestId('ingest-panel')).toHaveCount(0);
  await captureRoute(page, info, 'order-ingestion-viewer-1440');
  expect(problems).toEqual([]);
});
