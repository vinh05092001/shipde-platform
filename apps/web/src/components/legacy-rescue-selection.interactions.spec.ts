import { expect, test } from '@playwright/test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ME_BODY, rolesBody } from '../tests/exception-access-fixtures';
import { ExceptionWorkboxTab } from './ExceptionWorkboxTab';
import type { UIExceptionItem } from './types';

const mineCode = 'GHN88291190';
const urgentCode = 'GHTK77129555';

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`legacy rescue selection at ${viewport.width}px`, async ({ page, baseURL }, info) => {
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
    const all = page.getByRole('button', { name: /^Tất cả sự cố/ });
    const demoAssignee = page.getByRole('button', { name: /^Giao cho Hoa/ });
    const urgent = page.getByRole('button', { name: /^Sắp hết hạn xử lý/ });
    const drawer = page.getByTestId('selected-exception-drawer');
    const hours = page.getByText(/^Còn \d+h$/);
    await expect(all).toBeVisible();
    await expect.soft(hours).toHaveText(['Còn 3h', 'Còn 4h', 'Còn 5h', 'Còn 22h']);
    await demoAssignee.press('Enter');
    await expect.soft(drawer).toHaveCount(0);
    await urgent.press('Space');
    await expect.soft(hours).toHaveText(['Còn 3h']);
    await expect(urgent).toHaveAccessibleName(/^Sắp hết hạn xử lý \(<4h\)\s*1$/);
    await expect(urgent).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Lưu SĐT' })).toHaveCount(0);
    const row = (code: string) =>
      page.getByRole('button', { name: `Mở hồ sơ ${code}`, exact: true });
    await urgent.press('Tab');
    await expect(row(urgentCode)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(drawer).toHaveAttribute('data-selected-case-id', 'exc_004');
    await drawer.getByRole('textbox').last().fill('Ghi chú mẫu cho ca đang chọn');
    await all.press('Enter');
    await expect(row(urgentCode)).toHaveAttribute('aria-pressed', 'true');
    await expect(drawer.getByRole('textbox').last()).toHaveValue('Ghi chú mẫu cho ca đang chọn');
    await row(mineCode).click();
    await expect(drawer).toHaveAttribute('data-selected-case-id', 'exc_003');
    await expect(drawer.getByRole('textbox').last()).toHaveValue('');
    await row(urgentCode).click();
    await demoAssignee.press('Enter');
    await expect(row(urgentCode)).toHaveCount(0);
    await expect(demoAssignee).toHaveAttribute('aria-pressed', 'true');
    await expect(drawer).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Mở hộp việc ngoại lệ' })).toHaveCount(0);
    await expect(demoAssignee).toBeFocused();
    await page.screenshot({ path: info.outputPath(`rescue-${viewport.width}-cleared.png`) });
    await row(mineCode).press('Space');
    await expect(drawer).toHaveAttribute('data-selected-case-id', 'exc_003');
    await expect(row(mineCode)).toHaveAttribute('aria-pressed', 'true');
    await all.press('Enter');
    await expect(row(mineCode)).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: /^Chưa phân công/ }).press('Enter');
    await expect(drawer).toHaveCount(0);
    await all.press('Enter');
    await expect(drawer).toHaveCount(0);
    await urgent.press('Enter');
    await row(urgentCode).press('Enter');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
    await page.screenshot({ path: info.outputPath(`rescue-${viewport.width}-selected.png`) });
    if (viewport.width === 390) {
      await page.screenshot({ path: info.outputPath('rescue-390-full.png'), fullPage: true });
    }
    const link = drawer.getByRole('link', { name: 'Mở hộp việc ngoại lệ' });
    await expect(link).toHaveAttribute('href', '/exceptions');
    await link.press('Enter');
    await expect(page).toHaveURL(/\/exceptions$/);
    await expect(page.getByText('Không có ngoại lệ nào đang mở')).toBeVisible();
    expect(problems).toEqual([]);
  });
}

test('empty queue has no case actions and equal deadlines sort by case ID', async ({ page }) => {
  const renderCases = (exceptions: UIExceptionItem[]) =>
    page.setContent(renderToStaticMarkup(createElement(ExceptionWorkboxTab, { exceptions })));
  await renderCases([]);
  await expect(page.getByText('Không có sự cố trong danh sách này.')).toBeVisible();
  await expect(page.getByTestId('selected-exception-drawer')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Lưu SĐT' })).toHaveCount(0);
  const sample = (id: string, hours_remaining?: number): UIExceptionItem => ({
    id,
    hours_remaining,
    tracking_code: id,
    order_code: id,
    carrier_code: 'GHN',
    recipient_name: '',
    recipient_phone: '',
    cod_amount: 0,
    exception_type: 'DELIVERY_FAIL',
    status: 'OPEN',
    occurred_at: '',
    deadline_at: '',
    priority_score: 0,
  });
  await renderCases([sample('B', 2.5), sample('UNKNOWN'), sample('A', 2.5), sample('DUE', 0)]);
  await expect(page.getByRole('button', { name: /^Mở hồ sơ/ })).toHaveCount(4);
  expect(
    await page
      .getByRole('button', { name: /^Mở hồ sơ/ })
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')))
  ).toEqual(['Mở hồ sơ DUE', 'Mở hồ sơ A', 'Mở hồ sơ B', 'Mở hồ sơ UNKNOWN']);
  await expect(page.getByRole('button', { name: /^Sắp hết hạn xử lý/ })).toHaveAccessibleName(
    /^Sắp hết hạn xử lý \(<4h\)\s*2$/
  );
  await expect(page.getByTestId('selected-exception-drawer')).toHaveAttribute(
    'data-selected-case-id',
    'DUE'
  );
  await expect(page.getByRole('link', { name: 'Mở hộp việc ngoại lệ' })).toHaveCount(0);
});
