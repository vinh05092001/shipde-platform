import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

const adminPath = '/admin';
const shopsPath = '/admin/shops';
const deniedHeading = 'Truy cập bị từ chối (403)';
const viewports = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

test.use({ reducedMotion: 'reduce' });

// Use the app-shell suite's persisted session and stub only the API data.
async function seedSession(page: Page, role: 'PLATFORM_ADMIN' | 'OWNER') {
  await page.addInitScript((role) => {
    localStorage.setItem(
      'shipde_user',
      JSON.stringify({ id: 'admin-root-user', full_name: 'Người dùng mẫu', role })
    );
    localStorage.setItem(
      'shipde_merchant',
      JSON.stringify({ id: 'admin-root-shop', name: 'Cửa hàng mẫu' })
    );
    localStorage.setItem('shipde_token', 'admin-root-ui-fixture');
  }, role);
  await page.route('**/api/v1/me', (route) => route.fulfill({ json: { data: { role } } }));
  await page.route('**/api/v1/roles', (route) => route.fulfill({ json: { data: { roles: [] } } }));
}

async function openAdminRoot(page: Page) {
  const response = await page.goto(adminPath);
  expect(response?.ok(), 'GET /admin').toBe(true);
  expect(await response?.headerValue('strict-transport-security')).toMatch(/max-age=\d+/);
}

async function captureAndAudit(page: Page, info: TestInfo, name: string, width: number) {
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, animations: 'disabled' });
  await info.attach(name, { path, contentType: 'image/png' });

  const { violations, incomplete } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  await info.attach('axe-results', {
    body: JSON.stringify({ violations, incomplete }, null, 2),
    contentType: 'application/json',
  });
  const summary = violations.map(({ id, help, nodes }) => `${id}: ${help} (${nodes.length})`);
  expect(summary, summary.join('\n')).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    width
  );
}

for (const viewport of viewports) {
  const size = `${viewport.width}x${viewport.height}`;

  test(`admin root announces the operator redirect at ${size}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    await seedSession(page, 'PLATFORM_ADMIN');
    await page.route('**/api/admin/shops?*', (route) =>
      route.fulfill({ json: { data: { shops: [] } } })
    );

    // Keep the transient root state visible until the screenshot and audit finish.
    const navigation = Promise.withResolvers<void>();
    await page.route(
      (url) => url.pathname === shopsPath,
      async (route) => {
        await navigation.promise;
        await route.continue();
      }
    );
    try {
      await openAdminRoot(page);
      const main = page.getByRole('main');
      await expect(main.getByRole('status')).toHaveText(
        'Đang chuyển hướng tới Quản lý Cửa hàng...'
      );
      await expect(page).toHaveURL(adminPath);
      await captureAndAudit(page, info, `admin-root-authorized-${size}`, viewport.width);
    } finally {
      navigation.resolve();
    }

    await expect(page).toHaveURL(shopsPath);
    await expect(
      page.getByRole('heading', { name: 'Quản lý Cửa hàng (Shop Accounts)' })
    ).toBeVisible();
  });

  test(`admin root denial returns to sign-in by keyboard at ${size}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    await openAdminRoot(page);
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: deniedHeading })).toBeVisible();
    await expect(page).toHaveURL(adminPath);

    const signIn = main.getByRole('link', { name: 'Đăng nhập ngay' });
    await page.keyboard.press('Tab');
    await expect(signIn).toBeFocused();
    await expect(signIn).toHaveCSS('outline-width', '2px');
    await captureAndAudit(page, info, `admin-root-denied-${size}`, viewport.width);
    await expect(signIn).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/');
    await expect(page.getByRole('heading', { name: 'Đăng Nhập Ship Dễ' })).toBeVisible();
  });
}

test('admin root denies a signed-in shop owner', async ({ page }) => {
  await seedSession(page, 'OWNER');
  await openAdminRoot(page);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: deniedHeading })).toBeVisible();
  await expect(main.getByRole('link', { name: 'Đăng nhập ngay' })).toHaveAttribute('href', '/');
  await expect(page).toHaveURL(adminPath);
});
