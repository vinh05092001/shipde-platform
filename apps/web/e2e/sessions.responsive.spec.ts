import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const currentSession = {
  session_id: '00000000-0000-4000-8000-000000000006',
  device_id: 'fixture-device',
  device_model: 'Máy tính thử nghiệm',
  status: 'ACTIVE',
  created_at: '2026-12-06T00:00:00Z',
  last_active_at: '2026-12-06T00:10:00Z',
  expires_at: '2027-03-06T00:00:00Z',
  is_current: true,
};

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`session retry reports only confirmed results at ${viewport.width}px`, async ({
    page,
    baseURL,
  }, testInfo) => {
    const origin = new URL(baseURL!).origin;
    await page.setViewportSize(viewport);
    await page.addInitScript(() => {
      const token = 'e30.' + btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }));
      localStorage.setItem('shipde_token', token + '.fixture');
      localStorage.setItem(
        'shipde_user',
        JSON.stringify({ id: 'fixture-user', full_name: 'Người dùng thử', role: 'OWNER' })
      );
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'fixture-shop' }));
    });

    let requests = 0;
    await page.route('https://fonts.googleapis.com/**', (route) =>
      route.fulfill({ contentType: 'text/css', body: '' })
    );
    await page.route('**/api/v1/**', (route) => {
      const headers = {
        'access-control-allow-origin': origin,
        'access-control-allow-headers': 'authorization, content-type',
      };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/sessions')) {
        requests += 1;
        if (requests === 1) {
          return route.fulfill({
            status: 503,
            headers,
            json: {
              error: { code: 'SERVICE_UNAVAILABLE', message: 'Tạm thời chưa tải được phiên' },
            },
          });
        }
        return route.fulfill({ headers, json: { data: [currentSession] } });
      }
      const data = path.endsWith('/me') ? { role: 'OWNER' } : { roles: [] };
      return route.fulfill({ headers, json: { success: true, data } });
    });

    await page.goto('/sessions');
    await expect(
      page.getByRole('alert').filter({ hasText: 'Tạm thời chưa tải được phiên' })
    ).toBeVisible();
    await expect(page.getByTestId('empty-remote-sessions')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`sessions-retry-${viewport.width}.png`) });
    const retry = page.getByRole('button', { name: 'Thử lại' });
    await retry.focus();
    await expect(retry).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(page.getByTestId('current-session-card')).toContainText('Máy tính thử nghiệm');
    await expect(page.getByTestId('empty-remote-sessions')).toBeVisible();
    expect(requests).toBe(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      viewport.width
    );
    const audit = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(audit.violations).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`sessions-ready-${viewport.width}.png`) });
  });
}
