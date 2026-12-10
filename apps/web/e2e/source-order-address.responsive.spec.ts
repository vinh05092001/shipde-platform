import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { ambiguousAddress, created, fillOrder, WAREHOUSES } from './source-order-fixtures';

test.use({ serviceWorkers: 'block' });

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
]) {
  test(`manual order address selection on /orders/new at ${viewport.width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => {
      localStorage.setItem('shipde_token', 'order-fixture');
      localStorage.setItem('shipde_user', JSON.stringify({ id: 'operator', role: 'OPS_CSKH' }));
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'shop' }));
    });
    const problems: string[] = [];
    const orders: Record<string, unknown>[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(message.text());
    });
    await page.route('https://fonts.googleapis.com/**', (route) =>
      route.fulfill({ contentType: 'text/css', body: '' })
    );
    await page.route('**/api/**', (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      const headers = {
        'access-control-allow-origin': new URL(page.url()).origin,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'authorization, content-type, idempotency-key',
      };
      if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
      expect(req.headers().authorization).toBe('Bearer order-fixture');
      const profile = { role: 'OPS_CSKH', custom_role_id: 'order-role' };
      if (req.method() === 'GET') {
        if (path === '/api/v1/me') return route.fulfill({ headers, json: { data: profile } });
        if (path === '/api/v1/me/preferences')
          return route.fulfill({ headers, json: { data: { default_warehouse_id: null } } });
        if (path === '/api/v1/roles')
          return route.fulfill({
            headers,
            json: {
              data: {
                roles: [
                  {
                    id: 'order-role',
                    is_system: false,
                    permissions: [{ code: 'order:view_create' }],
                  },
                ],
              },
            },
          });
        if (path === '/api/v1/warehouses')
          return route.fulfill({ headers, json: { data: WAREHOUSES } });
      }
      if (req.method() === 'POST' && path === '/api/v1/addresses/normalize/preview') {
        const data = ambiguousAddress('ref-desktop-mobile');
        data.candidates = data.candidates.map((candidate) => ({
          ...candidate,
          district: { code: '760', name: 'Quận 1' },
        }));
        return route.fulfill({ headers, json: { data } });
      }
      if (req.method() === 'POST' && path === '/api/v1/orders') {
        orders.push(req.postDataJSON());
        return route.fulfill({ headers, ...created });
      }
      problems.push(`Unexpected ${req.method()} ${path}`);
      return route.abort();
    });
    await page.goto('/orders/new');
    const form = await fillOrder(page);
    await form.getByLabel('Phường/Xã').press('Enter');
    const picker = form.getByTestId('recipient-normalize');
    const choice = picker.getByRole('radio', { name: /Xã Bến Nghé/ });
    await expect(choice).toBeVisible();
    expect(await page.locator('html').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(
      (
        await new AxeBuilder({ page })
          .options({ preload: { assets: ['media'] } })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
          .include('[data-testid="recipient-normalize"]')
          .analyze()
      ).violations
    ).toEqual([]);
    const screenshot = info.outputPath('manual-order-address-' + viewport.width + '.png');
    await page.screenshot({ path: screenshot, fullPage: true });
    await info.attach('address-candidates', { path: screenshot, contentType: 'image/png' });
    await choice.check();
    await picker.getByRole('button', { name: 'Xác nhận địa chỉ' }).click();
    await expect(picker.getByTestId('recipient-confirmed')).toContainText('Xã Bến Nghé');
    await form.getByLabel('Phường/Xã').fill('Phường mới');
    await expect(picker.getByTestId('recipient-confirmed')).toHaveCount(0);
    expect(orders).toHaveLength(0);
    await form.getByRole('button', { name: 'Lưu đơn' }).click();
    await expect(page.getByTestId('source-order-detail')).toBeVisible();
    expect(orders).toHaveLength(1);
    expect(orders[0].address).toEqual({
      line1: ' 12 Nguyễn Huệ ',
      province: 'TP. Hồ Chí Minh',
      district: 'Quận 1',
      ward: 'Phường mới',
    });
    expect(problems).toEqual([]);
  });
}
