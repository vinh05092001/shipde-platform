import { expect, test } from '@playwright/test';
import { ME_BODY, rolesBody } from '../tests/exception-access-fixtures';

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`legacy rescue opens the live queue at ${viewport.width}px`, async ({
    page,
    baseURL,
  }, info) => {
    await page.setViewportSize(viewport);
    const origin = new URL(baseURL!).origin;
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(message.text());
    });
    await page.addInitScript(({ data }) => {
      localStorage.setItem('shipde_token', 'rescue-selection-fixture');
      localStorage.setItem('shipde_user', JSON.stringify(data));
      localStorage.setItem('shipde_merchant', JSON.stringify(data.merchant));
    }, ME_BODY);
    await page.route('**/*', async (route) => {
      const { origin: target, pathname } = new URL(route.request().url());
      const headers = {
        'access-control-allow-origin': origin,
        'access-control-allow-methods': 'GET, OPTIONS',
        'access-control-allow-headers': 'authorization, accept',
      };
      const isApi = pathname.startsWith('/api/');
      const trustedTarget =
        target === origin ||
        (isApi &&
          [
            'http://127.0.0.1:3001',
            'http://localhost:3001',
            'http://localhost:4000',
            'http://127.0.0.1:4000',
          ].includes(target));
      if (trustedTarget && isApi && route.request().method() === 'OPTIONS') {
        return route.fulfill({ status: 204, headers });
      }
      if (route.request().method() === 'GET') {
        if (trustedTarget) {
          if (pathname === '/api/v1/me') return route.fulfill({ headers, json: ME_BODY });
          if (pathname === '/api/v1/roles') {
            return route.fulfill({ headers, json: rolesBody(['shipment:track_exceptions']) });
          }
          if (pathname === '/api/v1/exceptions') {
            return route.fulfill({
              headers,
              json: {
                data: [],
                meta: {
                  page: 1,
                  page_size: 50,
                  evaluated_at: '2026-12-08T00:00:00Z',
                  correlation_id: 'rescue-list',
                },
              },
            });
          }
          if (
            ['/', '/exceptions', '/favicon.ico', '/__nextjs_font/geist-latin.woff2'].includes(
              pathname
            ) ||
            pathname.startsWith('/_next/')
          ) {
            return route.continue();
          }
        }
        if (target === 'https://fonts.googleapis.com' && pathname === '/css2') {
          return route.fulfill({ contentType: 'text/css', body: '' });
        }
      }
      problems.push(`Unexpected ${route.request().method()} ${target}${pathname}`);
      return route.abort();
    });
    await page.goto('/?view=exceptions');
    await expect(page).toHaveURL(/\/exceptions$/);
    await expect(page.getByText('Không có ngoại lệ nào đang mở')).toBeVisible();
    await expect(page.getByTestId('selected-exception-drawer')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`rescue-${viewport.width}-live.png`) });
    expect(problems).toEqual([]);
  });
}
