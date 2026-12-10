import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

const adminPath = '/admin';
const overviewPath = '**/api/v1/admin/overview?*';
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
      JSON.stringify(
        role === 'PLATFORM_ADMIN' ? null : { id: 'admin-root-shop', name: 'Cửa hàng mẫu' }
      )
    );
    localStorage.setItem('shipde_token', 'admin-root-ui-fixture');
  }, role);
  await page.route('**/api/v1/me', (route) =>
    route.fulfill({
      json: { data: { role, merchant_id: role === 'PLATFORM_ADMIN' ? null : 'admin-root-shop' } },
    })
  );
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

  test(`platform totals and registration details at ${size}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    await seedSession(page, 'PLATFORM_ADMIN');
    const pending = Promise.withResolvers<void>();
    const seen: URLSearchParams[] = [];
    await page.route(overviewPath, async (route) => {
      const params = new URL(route.request().url()).searchParams;
      seen.push(params);
      await pending.promise;
      const second = params.has('after');
      await route.fulfill({
        json: {
          data: {
            shops_by_status: { active: 2 },
            users_by_role: { OWNER: 4, PLATFORM_ADMIN: 1 },
            registrations: [{ start: params.get('from'), count: 2 }],
            shops: [
              {
                id: second
                  ? '40000000-0000-4000-8000-000000000002'
                  : '40000000-0000-4000-8000-000000000001',
                name: second ? 'Cửa hàng B' : 'Cửa hàng A',
                users_by_role: second ? {} : { OWNER: 4 },
              },
            ],
            next_after: second ? null : '40000000-0000-4000-8000-000000000001',
          },
        },
      });
    });
    await openAdminRoot(page);
    try {
      await expect(page.getByText('Đang tải tổng quan…')).toBeVisible();
    } finally {
      pending.resolve();
    }
    await expect(page.getByText('Cửa hàng A', { exact: true })).toBeVisible();
    await expect(page.getByRole('main')).toHaveCSS(
      'padding-left',
      viewport.width === 390 ? '16px' : '24px'
    );
    const tiles = page.getByRole('group');
    await expect(
      tiles.filter({ hasText: 'Cửa hàng đã đăng ký' }).getByTestId('overview-shops')
    ).toHaveText('2');
    await expect(tiles.filter({ hasText: 'Tài khoản' }).getByTestId('overview-users')).toHaveText(
      '5'
    );
    await expect(page.getByText('Hoạt động · 2')).toBeVisible();
    await expect(page.getByText('Quản trị nền tảng · 1')).toBeVisible();
    await expect(page.getByRole('img', { name: /đăng ký theo kỳ/i })).toBeVisible();
    const shopName = page.getByRole('rowheader', { name: 'Cửa hàng A' });
    const shopRole = page.getByRole('cell', { name: 'Chủ cửa hàng · 4' });
    const nameBox = (await shopName.boundingBox())!;
    const roleBox = (await shopRole.boundingBox())!;
    if (viewport.width === 390) {
      expect(roleBox.y).toBeGreaterThanOrEqual(nameBox.y + nameBox.height);
    } else {
      expect(roleBox.x).toBeGreaterThanOrEqual(nameBox.x + nameBox.width);
    }
    const revenue = tiles.filter({ hasText: 'Doanh thu' });
    await expect(revenue.getByText('—', { exact: true })).toBeVisible();
    await expect(revenue.getByText('Chưa có nguồn hạch toán')).toBeVisible();
    await expect(page.getByText('0 ₫')).toHaveCount(0);
    await page.getByRole('button', { name: 'Chi tiết đăng ký theo kỳ' }).click();
    await expect(page.getByRole('columnheader', { name: 'Ngày đầu kỳ' })).toBeVisible();
    const periodRow = page
      .getByRole('table', { name: 'Chi tiết đăng ký theo kỳ' })
      .getByRole('row')
      .last();
    if (viewport.width === 390) {
      const date = (await periodRow.getByRole('rowheader').boundingBox())!;
      const count = (await periodRow.getByRole('cell').boundingBox())!;
      expect(count.y).toBeGreaterThanOrEqual(date.y + date.height);
    }
    await captureAndAudit(page, info, `admin-overview-${size}`, viewport.width);
    await page.getByRole('button', { name: 'Trang tiếp' }).click();
    await expect(page.getByText('Cửa hàng B', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Về trang đầu' }).click();
    await expect(page.getByText('Cửa hàng A', { exact: true })).toBeVisible();
    await page.getByRole('combobox', { name: 'Nhóm theo' }).selectOption('month');
    await page.getByRole('combobox', { name: 'Kỳ đăng ký' }).selectOption('7');
    await expect.poll(() => seen.at(-1)?.get('group')).toBe('month');
    await expect
      .poll(() => {
        const q = seen.at(-1)!;
        return Date.parse(q.get('to')!) - Date.parse(q.get('from')!);
      })
      .toBe(6 * 86400000);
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
    await expect(page.getByRole('heading', { name: 'Đăng nhập' })).toBeVisible();
  });
}

test('failed read can recover to an empty registry and a later denial removes totals', async ({
  page,
}) => {
  await seedSession(page, 'PLATFORM_ADMIN');
  let reads = 0;
  await page.route(overviewPath, (route) => {
    reads++;
    if (reads !== 2) return route.fulfill({ status: reads === 1 ? 503 : 403, json: {} });
    return route.fulfill({
      json: {
        data: {
          shops_by_status: {},
          users_by_role: { PLATFORM_ADMIN: 1 },
          registrations: [{ start: '2026-12-01', count: 0 }],
          shops: [],
          next_after: null,
        },
      },
    });
  });
  await openAdminRoot(page);
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Không tải được số liệu');
  await page.getByRole('button', { name: 'Tải lại số liệu' }).click();
  await expect(page.getByText('Chưa có cửa hàng đăng ký.')).toBeVisible();
  await page.getByLabel('Nhóm theo').selectOption('day');
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Bạn không có quyền');
  await expect(page.getByText('Chưa có nguồn hạch toán')).toHaveCount(0);
});

test('admin root denies a signed-in shop owner', async ({ page }) => {
  const reads: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/v1/admin/overview') reads.push(request.url());
  });
  await seedSession(page, 'OWNER');
  await openAdminRoot(page);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: deniedHeading })).toBeVisible();
  await expect(main.getByRole('link', { name: 'Đăng nhập ngay' })).toHaveAttribute('href', '/');
  await expect(page).toHaveURL(adminPath);
  expect(reads).toEqual([]);
});
