import { expect, test, type Page, type TestInfo } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { created } from './return-evidence-fixtures';
import { dashboardOk } from './role-dashboard-harness';

// UI contract fixtures only: no live API or authorization claims are made by this suite.
const permissions = [
  'order:view_create',
  'shipment:receive_return',
  'iam:shop_config',
  'iam:connect_observe_token',
];
async function session(page: Page, grants = permissions, status = 200, role = 'OWNER') {
  await page.addInitScript((role) => {
    localStorage.setItem(
      'shipde_user',
      JSON.stringify({ id: 'shell-user', full_name: 'Shell Test', role })
    );
    localStorage.setItem(
      'shipde_merchant',
      JSON.stringify({ id: 'shell-shop', name: 'Shell Test Shop' })
    );
    localStorage.setItem('shipde_token', 'shell-ui-fixture');
  }, role);
  await page.route('**/api/v1/me', (route) =>
    route.fulfill({ json: { data: { role, custom_role_id: 'shell-role' } } })
  );
  await page.route('**/api/v1/roles', (route) =>
    route.fulfill({
      status,
      json: {
        data: {
          roles: [
            {
              id: 'shell-role',
              code: null,
              is_system: false,
              permissions: grants.map((code) => ({ code })),
            },
          ],
        },
      },
    })
  );
}

async function screenshot(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await info.attach(name, { path, contentType: 'image/png' });
}

// FEAT-COM-01 overview entry: the signed-in root opens the scoped /dashboard per tenant
// role (grants mirror apps/api/src/rbac/rbac.constants.ts); signed-out stays at /.
const overviewRoles: Record<string, string[]> = {
  OWNER: ['order:view', 'shipment:track_exceptions', 'shipment:receive_return'],
  OPS_CSKH: ['order:view', 'shipment:track_exceptions'],
  WAREHOUSE: ['order:view', 'shipment:track_exceptions', 'shipment:receive_return'],
  ACCOUNTANT: ['order:view'],
};
for (const [role, grants] of Object.entries(overviewRoles)) {
  for (const width of [1440, 390]) {
    test(`${role} signed-in root opens /dashboard at ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await session(page, grants, 200, role);
      const report = dashboardOk({
        scope: role === 'OWNER' ? 'SHOP' : 'GRANTED',
        exceptions: grants.includes('shipment:track_exceptions') ? undefined : null,
        returns: grants.includes('shipment:receive_return') ? undefined : null,
      });
      await page.route('**/api/v1/reports/dashboard', (route) =>
        route.fulfill({ json: report.json })
      );
      await page.goto('/');
      await expect(page).toHaveURL(/\/dashboard$/);
      await expect(page.getByTestId('role-dashboard-ready')).toBeVisible();
      await screenshot(page, info, `overview-entry-${role}-${width}`);
    });
  }
}

for (const width of [1440, 390]) {
  test(`shipment tabs keep their overflow menu in the same row at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await session(page, [
      ...permissions,
      'order:view',
      'claim:verify_submit',
      'shipment:quote_carrier',
      'shipment:print_handover',
      'iam:manage_users',
      'reconciliation:run_review_audit',
    ]);
    await page.route('**/api/v1/orders?**', (route) =>
      route.fulfill({
        json: {
          data: [],
          meta: { correlation_id: 'shell-orders', page: 1, page_size: 20, has_more: false },
        },
      })
    );
    await page.goto('/orders');
    const tabs = page.getByRole('navigation', { name: 'Danh mục con Đơn hàng' });
    const current = tabs.getByRole('link', { name: 'Danh sách đơn hàng' });
    const more = tabs.locator('summary');
    await expect(current).toBeVisible();
    await expect(more).toBeInViewport();
    const tab = (await current.boundingBox())!;
    const button = (await more.boundingBox())!;
    expect(Math.abs(tab.y + tab.height / 2 - button.y - button.height / 2)).toBeLessThan(2);
    await tabs.getByRole('list').evaluate((list) => {
      list.scrollLeft = list.scrollWidth;
    });
    expect((await more.boundingBox())!.x).toBe(button.x);
    await more.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await expect(tabs.locator('details a').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await expect(tabs.locator('details')).not.toHaveAttribute('open', '');
  });
}

test('signed-out root stays at / and shows sign-in', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Đăng nhập', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
});

test('mobile platform account menu opens the profile and excludes shop destinations', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await session(page, [], 200, 'PLATFORM_ADMIN');
  await page.goto('/settings/security');
  await page.getByRole('button', { name: 'Menu tài khoản' }).click();
  const menu = page.getByTestId('account-menu');
  await expect(menu).toBeInViewport({ ratio: 1 });
  await expect(menu).toContainText('Quản trị nền tảng');
  await expect(menu.getByRole('menuitem', { name: 'Thông báo' })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Thiết lập ban đầu' })).toHaveCount(0);
  await screenshot(page, info, 'account-menu-mobile');
  await menu.getByRole('menuitem', { name: 'Hồ sơ cá nhân' }).click();
  await expect(page).toHaveURL(/\/settings\/profile$/);
  await expect(menu).toBeHidden();
});

const currentSessionId = '11111111-1111-4111-8111-111111111111';
const remoteSessionId = '22222222-2222-4222-8222-222222222222';
const sessionList = {
  data: [
    { session_id: remoteSessionId, is_current: false, status: 'ACTIVE' },
    { session_id: currentSessionId, is_current: true, status: 'ACTIVE' },
  ],
};

test('explicit logout revokes only the current session and clears browser authentication', async ({
  page,
}) => {
  await session(page);
  await page.route('**/api/v1/sessions', (route) => route.fulfill({ json: sessionList }));
  const revoked: string[] = [];
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/v1/sessions/*', async (route) => {
    expect(route.request().method()).toBe('DELETE');
    expect(route.request().headers().authorization).toBe('Bearer shell-ui-fixture');
    revoked.push(new URL(route.request().url()).pathname.split('/').at(-1)!);
    await pending;
    await route.fulfill({ json: { session_id: currentSessionId, status: 'REVOKED' } });
  });
  await page.goto('/');
  await page.getByTestId('account-menu-trigger').click();
  await page.getByRole('menuitem', { name: 'Đăng xuất', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Đang đăng xuất' })).toBeDisabled();
  await expect.poll(() => revoked).toEqual([currentSessionId]);
  release();
  await expect(page.getByRole('button', { name: 'Đăng nhập', exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  expect(revoked).toEqual([currentSessionId]);
});

test('explicit logout clears browser authentication when server revocation cannot be confirmed', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await session(page);
  await page.route('**/api/v1/sessions', (route) => route.fulfill({ json: sessionList }));
  await page.route('**/api/v1/sessions/*', (route) => route.abort('failed'));
  await page.goto('/');
  await page.getByTestId('account-menu-trigger').click();
  await page.getByRole('menuitem', { name: 'Đăng xuất', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Đăng nhập', exact: true })).toBeVisible();
  const notice = page.getByRole('alert').filter({
    hasText: 'Chưa xác nhận máy chủ đã thu hồi phiên này',
  });
  await expect(notice).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await screenshot(page, info, 'logout-unconfirmed-mobile');
  await page.getByRole('button', { name: 'Đóng thông báo' }).click();
  await expect(notice).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('explicit logout cannot revoke or clear a replacement login while session lookup is pending', async ({
  page,
}) => {
  await session(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/v1/sessions', async (route) => {
    await pending;
    await route.fulfill({ json: sessionList });
  });
  const revoked: string[] = [];
  await page.route('**/api/v1/sessions/*', (route) => {
    revoked.push(route.request().method());
    return route.abort();
  });
  await page.goto('/');
  await page.getByTestId('account-menu-trigger').click();
  const lookup = page.waitForRequest('**/api/v1/sessions');
  await page.getByRole('menuitem', { name: 'Đăng xuất', exact: true }).click();
  await lookup;
  await page.evaluate(() => localStorage.setItem('shipde_token', 'replacement-fixture'));
  release();
  await expect(page.getByRole('menuitem', { name: 'Đăng xuất', exact: true })).toBeEnabled();
  expect(revoked).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe(
    'replacement-fixture'
  );
});

async function emptyOrderList(page: Page) {
  await page.route('**/api/v1/orders?**', (route) =>
    route.fulfill({
      json: {
        data: [],
        meta: { correlation_id: 'shell-orders', page: 1, page_size: 20, has_more: false },
      },
    })
  );
}

for (const width of [1440, 390]) {
  test(`order list opens manual order creation at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await session(page, ['order:view', 'order:view_create']);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await emptyOrderList(page);
    await page.route('**/api/v1/warehouses?**', (route) =>
      route.fulfill({ json: { data: [{ id: 'shell-warehouse', code: 'HCM', name: 'Kho HCM' }] } })
    );
    await page.route('**/api/v1/me/preferences', (route) =>
      route.fulfill({ json: { data: { default_warehouse_id: null } } })
    );
    await page.goto('/orders');
    await expect(page.getByTestId('source-order-list-empty')).toContainText('Chưa có đơn hàng');
    const action = page.getByRole('main').getByRole('link', { name: 'Tạo đơn thủ công' }).first();
    await expect(action).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await screenshot(page, info, `order-list-${width}`);

    await action.click();
    await expect(page).toHaveURL(/\/orders\/new$/);
    await expect(page.getByRole('heading', { name: 'Tạo đơn', exact: true })).toBeVisible();
    await expect(page.getByLabel('Mã đơn nguồn')).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test('order list hides manual order creation when the signed-in owner lacks the grant', async ({
  page,
}) => {
  await session(page, ['order:view']);
  await emptyOrderList(page);
  await page.goto('/orders');
  await expect(page.getByTestId('source-order-list-empty')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Tạo đơn thủ công' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Tạo đơn hàng/ })).toHaveCount(0);
});

test('legacy Control Tower and shipment links open the live screens, never sample data', async ({
  page,
}) => {
  await session(page, ['order:view', 'shipment:track_exceptions']);
  await emptyOrderList(page);
  const report = dashboardOk({ scope: 'SHOP', exceptions: null, returns: null });
  await page.route('**/api/v1/reports/dashboard', (route) => route.fulfill({ json: report.json }));
  await page.goto('/?view=dashboard');
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId('role-dashboard-ready')).toBeVisible();
  await expect(page.getByText('Điều hành thời gian thực')).toHaveCount(0);
  // FEAT-SHP-08 B: a reader of the shipment list lands on the real list at /shipments.
  await page.route('**/api/v1/shipments?**', (route) =>
    route.fulfill({
      json: {
        data: { items: [], next_cursor: null },
        meta: { correlation_id: 'shell-shipments', limit: 20 },
      },
    })
  );
  await page.route('**/api/v1/warehouses?**', (route) =>
    route.fulfill({ json: { success: true, data: [], meta: { correlation_id: 'shell-wh' } } })
  );
  await page.goto('/?view=shipments');
  await expect(page).toHaveURL(/\/shipments$/);
  await expect(page.getByTestId('shipment-list-empty')).toContainText('Chưa có vận đơn');
  await expect(page.getByText('Dữ liệu mẫu')).toHaveCount(0);
});

for (const width of [1440, 390]) {
  test(`returns toolbar keeps the session scope and evidence filter at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(message.text());
    });
    await page.route('**/api/v1/**', (route) => {
      problems.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
      return route.abort();
    });
    await session(page, ['shipment:receive_return']);
    const evidence = created({ merchant_id: 'shell-shop' }).data;
    const queries: Record<string, string>[] = [];
    await page.route('**/api/v1/attachments?**', (route) => {
      const request = route.request();
      expect(request.method()).toBe('GET');
      expect(request.headers().authorization).toBe('Bearer shell-ui-fixture');
      const params = new URL(request.url()).searchParams;
      queries.push(Object.fromEntries(params));
      const data =
        !params.has('entity_id') || params.get('entity_id') === evidence.entity_id
          ? [evidence]
          : [];
      return route.fulfill({
        json: {
          success: true,
          data,
          meta: { correlation_id: 'shell-evidence', page: 1, page_size: 20, total: data.length },
        },
      });
    });

    await page.goto('/?view=returns');
    await page.getByRole('button', { name: 'Thao tác khác' }).click();
    const toolbar = page.getByRole('region', { name: 'Thao tác vận hành' });
    const panel = page.getByTestId('evidence-read-panel');
    const defaultQuery = { entity_type: 'RETURN', page: '1', page_size: '20' };
    await expect(panel.getByTestId('evidence-list-summary')).toContainText('1 / 1');
    const fileActions = panel.getByRole('button', { name: `Thao tác với ${evidence.file_name}` });
    await fileActions.click();
    const dialog = page.getByRole('dialog', { name: 'Thao tác với tệp' });
    await expect(
      dialog.getByRole('button', { name: `Xem chi tiết ${evidence.file_name}` })
    ).toBeVisible();
    await expect(
      dialog.getByRole('button', { name: `Xóa tệp ${evidence.file_name}` })
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(fileActions).toBeFocused();
    expect(queries.length).toBeGreaterThan(0);
    for (const initial of queries) expect(initial).toEqual(defaultQuery);
    queries.length = 0;
    await expect(toolbar.getByRole('button', { name: 'Tìm vận đơn và đơn hàng' })).toBeVisible();
    await expect(
      toolbar.getByRole('button', { name: /Toàn Hệ Thống|Kho Vận Tân Bình/ })
    ).toHaveCount(0);
    await screenshot(page, info, `returns-scope-${width}`);

    const filter = panel.getByLabel('Lọc theo mã vận đơn hoặc mã hồ sơ hàng hoàn');
    await filter.fill('RET-OTHER');
    expect(queries).toEqual([]);
    // Keyboard submit on desktop, pointer tap on the icon button at 390px: both must send the query.
    if (width === 390) await panel.getByTestId('evidence-filter-submit').click();
    else await filter.press('Enter');
    await expect(panel.getByTestId('evidence-list-empty')).toContainText(
      'Không có bằng chứng nào khớp'
    );
    await expect(panel.getByRole('button', { name: 'Bỏ lọc hồ sơ' })).toBeVisible();
    await panel.getByRole('button', { name: 'Xóa lọc', exact: true }).click();
    await expect(panel.getByTestId('evidence-list-summary')).toContainText('1 / 1');
    expect(queries).toEqual([{ ...defaultQuery, entity_id: 'RET-OTHER' }, defaultQuery]);
    expect(problems).toEqual([]);
  });
}

const importsPath = '/settings/imports';
const importsLabel = 'Nhập dữ liệu';

for (const width of [1440, 390]) {
  test(`branch import navigation opens the permitted screen at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await session(page);
    await page.route('**/api/v1/imports?**', (route) =>
      route.fulfill({
        json: { success: true, data: [], meta: { total: 0, correlation_id: 'imports-nav-test' } },
      })
    );
    await page.goto('/');
    const sidebar = page.getByRole('navigation', { name: 'Điều hướng chính' });
    const sheet = page.getByRole('dialog', { name: 'Điều hướng ứng dụng', exact: true });
    const mobileTrigger = page.getByRole('button', { name: 'Mở điều hướng', exact: true });
    if (width === 390) await mobileTrigger.click();
    await (width === 390 ? sheet : sidebar)
      .getByRole('link', { name: importsLabel, exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`${importsPath}$`));
    await expect(
      page.getByRole('heading', { name: 'Nhập dữ liệu chi nhánh', exact: true })
    ).toBeVisible();
    await expect(page.getByRole('region', { name: 'Lịch sử nhập chi nhánh' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Đường dẫn trang' })).toContainText(
      importsLabel
    );
    if (width === 390) {
      await expect(sheet).toBeHidden();
      await mobileTrigger.click();
    }
    await expect(
      (width === 390 ? sheet : sidebar).getByRole('link', { name: importsLabel, exact: true })
    ).toHaveAttribute('aria-current', 'page');
    const scope = width === 390 ? 'dialog[open], [role="dialog"]' : '.shell-sidebar';
    expect((await new AxeBuilder({ page }).include(scope).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await screenshot(page, info, `viewport-${width}`);
  });
}

for (const width of [1440, 390]) {
  test(`header icon buttons keep a touch-sized target at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await session(page);
    await page.goto('/');
    const palette = page.getByRole('button', { name: /^Chuyển đến trang/ });
    const targets =
      width === 390
        ? [page.getByRole('button', { name: 'Mở điều hướng', exact: true }), palette]
        : [palette];
    const min = width === 390 ? 44 : 32;
    for (const target of targets) {
      await expect(target).toBeVisible();
      const box = await target.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(min);
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(min);
    }
  });
}

test('shop read access does not expose branch imports in navigation or search', async ({
  page,
}) => {
  await session(page, ['iam:shop_view']);
  await page.goto('/');
  const sidebar = page.getByRole('navigation', { name: 'Điều hướng chính' });
  await expect(sidebar.getByRole('link', { name: 'Hồ sơ shop', exact: true })).toBeVisible();
  await expect(sidebar.getByRole('link', { name: importsLabel, exact: true })).toHaveCount(0);
  await page.keyboard.press('Control+k');
  await page.getByLabel('Tìm trang', { exact: true }).fill('nhap du lieu chi nhanh');
  await expect(page.getByRole('dialog', { name: 'Chuyển đến trang', exact: true })).toContainText(
    'Không tìm thấy'
  );
});

const settlementPeriodsPath = '/reconciliation/settlement-periods';
const settlementPeriodsLabel = 'Đóng / mở kỳ đối soát';

for (const width of [1440, 390]) {
  test(`settlement periods navigation opens the permitted screen at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await session(page, ['reconciliation:run_review_audit']);
    await page.route('**/api/v1/audit-periods?*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'x-correlation-id': 'periods-nav-test' },
        body: JSON.stringify({
          data: [],
          meta: { correlation_id: 'periods-nav-test', page: 1, page_size: 50 },
        }),
      })
    );
    await page.goto('/');
    const sidebar = page.getByRole('navigation', { name: 'Điều hướng chính' });
    const sheet = page.getByRole('dialog', { name: 'Điều hướng ứng dụng', exact: true });
    const mobileTrigger = page.getByRole('button', { name: 'Mở điều hướng', exact: true });
    if (width === 390) await mobileTrigger.click();
    await (width === 390 ? sheet : sidebar)
      .getByRole('link', { name: settlementPeriodsLabel, exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`${settlementPeriodsPath}$`));
    await expect(
      page.getByRole('heading', { name: 'Đóng và mở lại kỳ đối soát', exact: true })
    ).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Đường dẫn trang' })).toContainText(
      settlementPeriodsLabel
    );
    if (width === 390) {
      await expect(sheet).toBeHidden();
      await mobileTrigger.click();
    }
    await expect(
      (width === 390 ? sheet : sidebar).getByRole('link', {
        name: settlementPeriodsLabel,
        exact: true,
      })
    ).toHaveAttribute('aria-current', 'page');
    const scope = width === 390 ? 'dialog[open], [role="dialog"]' : '.shell-sidebar';
    expect((await new AxeBuilder({ page }).include(scope).analyze()).violations).toEqual([]);
    if (width === 390) {
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
    }
    expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await screenshot(page, info, `settlement-periods-${width}`);
  });
}

test('settlement periods command palette navigation and missing-grant gating', async ({ page }) => {
  const openPalette = page.getByRole('button', {
    name: 'Chuyển đến trang (Ctrl hoặc Command K) ⌘K',
    exact: true,
  });
  await session(page, ['reconciliation:run_review_audit']);
  await page.route('**/api/v1/audit-periods?*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'x-correlation-id': 'periods-palette-test' },
      body: JSON.stringify({
        data: [],
        meta: { correlation_id: 'periods-palette-test', page: 1, page_size: 50 },
      }),
    })
  );
  await page.goto('/');
  await openPalette.click();
  const palette = page.getByRole('dialog', { name: 'Chuyển đến trang', exact: true });
  await page.getByLabel('Tìm trang', { exact: true }).fill('ky doi soat');
  await palette.getByRole('button', { name: new RegExp(settlementPeriodsLabel) }).click();
  await expect(page).toHaveURL(new RegExp(`${settlementPeriodsPath}$`));
  await expect(
    page.getByRole('heading', { name: 'Đóng và mở lại kỳ đối soát', exact: true })
  ).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Đường dẫn trang' })).toContainText(
    settlementPeriodsLabel
  );

  await session(page, ['reconciliation:view_audit']);
  await page.goto('/');
  const sidebar = page.getByRole('navigation', { name: 'Điều hướng chính' });
  await expect(sidebar.getByRole('link', { name: 'Kiểm tra đối soát', exact: true })).toBeVisible();
  await expect(
    sidebar.getByRole('link', { name: settlementPeriodsLabel, exact: true })
  ).toHaveCount(0);
  await openPalette.click();
  await page.getByLabel('Tìm trang', { exact: true }).fill('ky doi soat');
  await expect(palette).toContainText('Không tìm thấy');
});

test('desktop navigation, palette keyboard controls, focus return and persisted collapse', async ({
  page,
}, info) => {
  await session(page);
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Điều hướng chính' });
  await expect(nav.getByRole('link', { name: 'Hồ sơ shop', exact: true })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Hồ Sơ Bồi Thường' })).toHaveCount(0);
  await screenshot(page, info, 'desktop-expanded');
  const trigger = page.getByRole('button', { name: 'Thu gọn hoặc mở rộng điều hướng' });
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await page.reload();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await screenshot(page, info, 'desktop-collapsed');
  // Count before opening: the modal palette hides the page (aria-hidden) while it is open.
  const navLinks = await nav.getByRole('link').count();
  await trigger.focus();
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Chuyển đến trang', exact: true });
  await expect(page.getByLabel('Tìm trang', { exact: true })).toBeFocused();
  // The palette exposes exactly the same permitted destinations as the sidebar.
  await expect(palette.locator('.shell-command-target')).toHaveCount(navLinks);
  await page.getByLabel('Tìm trang', { exact: true }).fill('don');
  await expect(palette.getByRole('button', { name: /Tạo đơn thủ công/ })).toBeVisible();
  await page.getByLabel('Tìm trang', { exact: true }).fill('zzzz');
  await expect(palette.getByRole('status')).toContainText('Không tìm thấy');
  await screenshot(page, info, 'palette-no-results');
  await page.getByLabel('Tìm trang', { exact: true }).fill('hoan');
  await screenshot(page, info, 'palette-search');
  await page.keyboard.press('ArrowDown');
  await expect(palette.getByRole('button', { name: /Quản lý nhập hoàn/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/view=returns/);
  await expect(palette).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Quản lý nhập hoàn' })).toBeFocused();
  await expect(page.getByRole('navigation', { name: 'Đường dẫn trang' })).toContainText(
    'Quản lý nhập hoàn'
  );
  await trigger.focus();
  await page.keyboard.press('Meta+k');
  await expect(palette).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  const accountTrigger = page.getByTestId('account-menu-trigger');
  await accountTrigger.press('ArrowDown');
  const accountMenu = page.getByTestId('account-menu');
  await expect(accountMenu).toContainText('Shell Test');
  await expect(accountMenu).toContainText('Chủ shop');
  const profile = accountMenu.getByRole('menuitem', { name: 'Hồ sơ cá nhân', exact: true });
  await expect(profile).toBeVisible();
  await expect(profile).toBeFocused();
  await screenshot(page, info, 'user-menu');
  await page.keyboard.press('Escape');
  await expect(profile).toBeHidden();
  await expect(accountTrigger).toBeFocused();
});

test('command palette scrolls inside a short viewport and opens a result', async ({ page }) => {
  const viewport = { width: 1280, height: 220 };
  await page.setViewportSize(viewport);
  await session(page);
  await page.goto('/');
  await page.getByRole('button', { name: /Chuyển đến trang/ }).click();

  const palette = page.getByRole('dialog', { name: 'Chuyển đến trang', exact: true });
  const bottom = await palette.evaluate((dialog) => dialog.getBoundingClientRect().bottom);
  expect(bottom).toBeLessThanOrEqual(viewport.height);

  await palette.getByRole('button', { name: /Hồ sơ shop/ }).click();
  await expect(palette).toHaveCount(0);
  await expect(page).toHaveURL(/\/settings\/shop$/);
});

test('360px sheet traps focus, closes with Escape and keeps the primary action reachable', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await session(page);
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'Mở điều hướng', exact: true });
  await trigger.click();
  const sheet = page.getByRole('dialog', { name: 'Điều hướng ứng dụng', exact: true });
  await expect(sheet).toBeVisible();
  await screenshot(page, info, 'mobile-sheet');
  const last = sheet.getByRole('link').last();
  await last.focus();
  await page.keyboard.press('Tab');
  await expect(sheet.getByRole('button', { name: 'Đóng Điều hướng ứng dụng' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.route('**/api/v1/warehouses?**', (route) =>
    route.fulfill({ json: { data: [{ id: 'shell-warehouse', code: 'HCM', name: 'Kho HCM' }] } })
  );
  await trigger.click();
  await sheet.getByRole('link', { name: 'Tạo đơn thủ công', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/orders\/new$/);
  await expect(page.getByRole('heading', { name: 'Tạo đơn', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await screenshot(page, info, 'mobile-primary-action');
});

test('direct shipment routes respect the current navigation grants', async ({ page }) => {
  await session(page, ['shipment:receive_return']);
  await page.goto('/shipments?period=7d');
  await expect(page.getByRole('heading', { name: 'Thiếu quyền', exact: true })).toBeVisible();
  await page.goto('/?view=shipments&period=7d');
  await expect(page.getByRole('heading', { name: 'Không có quyền xem vận đơn' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Vận đơn', exact: true })).toHaveCount(0);
});

test('reconciliation index keeps the permitted destination and carries query filters', async ({
  page,
}) => {
  await session(page, ['reconciliation:run_review_audit'], 200, 'ACCOUNTANT');
  await page.goto('/reconciliation?view=old&section=old&period=7d&period=14d');
  await expect(page).toHaveURL(/\/reconciliation\/cod-dashboard\?period=7d&period=14d$/);
});

test('reconciliation index explains a missing grant at 390px without exposing destinations', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await session(page, ['order:view'], 200, 'ACCOUNTANT');
  await page.goto('/reconciliation');
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 1, name: 'Đối soát' })).toBeVisible();
  await expect(main.getByRole('heading', { level: 2, name: 'Thiếu quyền' })).toBeVisible();
  await expect(main.getByRole('link', { name: 'Mở tổng quan' })).toHaveAttribute('href', '/');
  await expect(main.getByRole('link')).toHaveCount(1);
  await expect(page).toHaveURL(/\/reconciliation$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toEqual([]);
});

test('signed-out reconciliation index offers sign-in without redirecting', async ({ page }) => {
  await page.goto('/reconciliation');
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 1, name: 'Đối soát' })).toBeVisible();
  await expect(main.getByRole('heading', { level: 2, name: 'Hãy đăng nhập' })).toBeVisible();
  await expect(main.getByRole('link', { name: 'Đăng nhập', exact: true })).toHaveAttribute(
    'href',
    '/'
  );
  await expect(page).toHaveURL(/\/reconciliation$/);
});

test('loading, zero-permission and forbidden shells retain recovery', async ({ page }, info) => {
  await session(page, []);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/v1/roles', async (route) => {
    await pending;
    await route.fulfill({ json: { data: { roles: [] } } });
  });
  await page.goto('/');
  await expect(page.getByRole('status', { name: 'Đang tải ứng dụng' })).toBeVisible();
  await screenshot(page, info, 'shell-loading');
  release();
  await expect(page.getByRole('navigation', { name: 'Điều hướng chính' })).toContainText(
    'Chưa có mục điều hướng'
  );
  await screenshot(page, info, 'shell-empty');
  // Empty roles still retain the personal menu, logout and existing page content.
  await page.getByTestId('account-menu-trigger').click();
  await expect(page.getByRole('menuitem', { name: 'Đăng xuất', exact: true })).toBeVisible();
});

for (const status of [403, 503]) {
  test(`navigation ${status} is actionable and retry restores permitted links`, async ({
    page,
  }, info) => {
    await session(page, permissions, status);
    await page.goto('/');
    const alert = page.getByRole('alert').filter({ hasText: /điều hướng/ });
    await expect(alert).toContainText(status === 403 ? 'không có quyền' : 'Không thể tải');
    await expect(page.getByRole('region', { name: 'Thao tác vận hành' })).toHaveCount(0);
    await expect(page.getByText('Tổng quan vận hành & đối soát COD')).toHaveCount(0);
    await screenshot(page, info, status === 403 ? 'shell-forbidden' : 'shell-error');
    await page.route('**/api/v1/roles', (route) =>
      route.fulfill({
        json: {
          data: {
            roles: [
              {
                id: 'shell-role',
                is_system: false,
                code: null,
                permissions: permissions.map((code) => ({ code })),
              },
            ],
          },
        },
      })
    );
    await alert.getByRole('button', { name: 'Thử lại', exact: true }).click();
    await expect(alert).toHaveCount(0);
    // The returns desk keeps the console actions behind its header's "Thao tác khác" menu.
    await page.getByRole('button', { name: 'Thao tác khác' }).click();
    await expect(page.getByRole('region', { name: 'Thao tác vận hành' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Chuyển Vai Trò Vận Hành' })).toHaveCount(0);
    await expect(
      page
        .getByRole('navigation', { name: 'Điều hướng chính' })
        .getByRole('link', { name: 'Tài khoản hãng', exact: true })
    ).toBeVisible();
    const results = await new AxeBuilder({ page })
      .include('.shell-header')
      .include('.shell-sidebar')
      .withTags(['wcag2a', 'wcag2aa'])
      .analyze();
    expect(results.violations).toEqual([]);
  });
}

test('legacy exceptions link waits for grants before opening the workbox', async ({ page }) => {
  await session(page, permissions, 503);
  const workboxReads: string[] = [];
  await page.route('**/api/v1/exceptions**', (route) => {
    workboxReads.push(route.request().url());
    return route.fulfill({ status: 503, json: {} });
  });
  await page.goto('/?view=exceptions&status=OPEN');
  const alert = page.getByRole('alert').filter({ hasText: /điều hướng/ });
  await expect(alert).toContainText('Không thể tải');
  // Missing grants are not permissive: the shell keeps recovery and nothing is redirected or read.
  await expect(page).toHaveURL(/\/\?view=exceptions&status=OPEN$/);
  await expect(page.getByRole('heading', { name: 'Hộp việc ngoại lệ giao hàng' })).toHaveCount(0);
  expect(workboxReads).toEqual([]);
  await page.route('**/api/v1/roles', (route) =>
    route.fulfill({
      json: {
        data: {
          roles: [
            {
              id: 'shell-role',
              is_system: false,
              code: null,
              permissions: [...permissions, 'shipment:track_exceptions'].map((code) => ({ code })),
            },
          ],
        },
      },
    })
  );
  await alert.getByRole('button', { name: 'Thử lại', exact: true }).click();
  await expect(page).toHaveURL(/\/exceptions\?status=OPEN$/);
  await expect(page.getByRole('heading', { name: 'Hộp việc ngoại lệ giao hàng' })).toBeVisible();
});

test('legacy platform link waits for the confirmed platform audience', async ({ page }) => {
  // Cached PLATFORM_ADMIN role, but this session's /me fails first.
  await session(page, [], 200, 'PLATFORM_ADMIN');
  let meStatus = 503;
  await page.route('**/api/v1/me', (route) =>
    meStatus === 200
      ? route.fulfill({
          json: { data: { role: 'PLATFORM_ADMIN', merchant_id: null, status: 'active' } },
        })
      : route.fulfill({ status: meStatus, json: {} })
  );
  const catalogReads: string[] = [];
  await page.route('**/api/v1/admin/carrier-catalog/**', (route) => {
    catalogReads.push(route.request().url());
    return route.fulfill({ status: 503, json: {} });
  });
  await page.goto('/?view=admin_matrix');
  const alert = page.getByRole('alert').filter({ hasText: /điều hướng/ });
  await expect(alert).toContainText('Không thể tải');
  await expect(page).toHaveURL(/\/\?view=admin_matrix$/);
  expect(catalogReads).toEqual([]);
  meStatus = 200;
  await alert.getByRole('button', { name: 'Thử lại', exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/catalog$/);
});

for (const [label, profile] of [
  ['an inactive', { role: 'PLATFORM_ADMIN', merchant_id: null, status: 'suspended' }],
  ['a shop-linked', { role: 'PLATFORM_ADMIN', merchant_id: 'm-1', status: 'active' }],
] as const) {
  test(`legacy platform link stays put for ${label} platform profile`, async ({ page }) => {
    await session(page, [], 200, 'PLATFORM_ADMIN');
    await page.route('**/api/v1/me', (route) => route.fulfill({ json: { data: profile } }));
    const catalogReads: string[] = [];
    await page.route('**/api/v1/admin/carrier-catalog/**', (route) => {
      catalogReads.push(route.request().url());
      return route.fulfill({ status: 503, json: {} });
    });
    await page.goto('/?view=admin_matrix');
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL(/\/\?view=admin_matrix$/);
    expect(catalogReads).toEqual([]);
  });
}
