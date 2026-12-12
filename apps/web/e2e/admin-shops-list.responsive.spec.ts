import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const listPath = '/admin/shops';
const recent = new Date(Date.now() - 2 * 86_400_000).toISOString();
const shops = [
  {
    id: 'shop-recent',
    name: 'Cửa hàng mới',
    code: 'SHOP-NEW',
    status: 'active',
    created_at: recent,
    owner: { id: 'u1', full_name: 'Chủ mới', email: 'new@example.test', phone: null },
  },
  {
    id: 'shop-old',
    name: 'Cửa hàng cũ',
    code: 'SHOP-OLD',
    status: 'suspended',
    created_at: '2026-01-01T00:00:00Z',
    owner: null,
  },
];

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' });

async function openList(
  page: Page,
  state: { failing: boolean; total?: number } = { failing: false }
) {
  const searches: string[] = [];
  await page.addInitScript(() => {
    const user = { id: 'fixture-operator', full_name: 'Người dùng thử', role: 'PLATFORM_ADMIN' };
    localStorage.setItem('shipde_token', 'fixture-session-admin');
    localStorage.setItem('shipde_user', JSON.stringify(user));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'fixture-merchant' }));
  });
  await page.route('https://fonts.googleapis.com/**', (route) =>
    route.fulfill({ contentType: 'text/css', body: '' })
  );
  await page.route('**/api/v1/me', (route) =>
    route.fulfill({ json: { data: { role: 'PLATFORM_ADMIN' } } })
  );
  await page.route('**/api/v1/roles', (route) => route.fulfill({ json: { data: { roles: [] } } }));
  await page.route('**/api/admin/shops?*', (route) => {
    const search = new URL(route.request().url()).searchParams.get('search') ?? '';
    searches.push(search);
    if (state.failing) {
      return route.fulfill({ status: 502, json: { error: { code: 'UPSTREAM_ERROR' } } });
    }
    const rows = shops.filter((s) => !search || s.name.includes(search) || s.code.includes(search));
    const total = state.total ?? rows.length;
    return route.fulfill({ json: { data: { shops: rows, total } } });
  });
  return { searches };
}

const rows = (page: Page) => page.getByTestId('state-success').locator('tbody tr');
const tile = (page: Page, name: string | RegExp) =>
  page.getByRole('group', { name: 'Lọc theo trạng thái' }).getByRole('button', { name });

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`operator filters shops through the URL at ${viewport.width}px`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const { searches } = await openList(page);
    await page.goto(listPath);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Cửa hàng', exact: true })
    ).toBeVisible();
    await expect(rows(page)).toHaveCount(2);
    await expect(tile(page, /Hạn chế/)).toHaveAttribute('data-tone', 'neutral');
    await expect(tile(page, /Tạm khóa/)).toHaveAttribute('data-tone', 'risk');
    await expect(tile(page, /Tổng\s*2/)).toHaveAttribute('aria-pressed', 'true');
    await expect(tile(page, /Tạm khóa\s*1/)).toBeVisible();
    const trigger = rows(page).first().getByRole('button', { name: 'Thao tác với Cửa hàng mới' });
    await expect(rows(page).first().getByRole('button')).toHaveCount(1);
    await trigger.focus();
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu');
    const actions = menu.getByRole('menuitem');
    await expect(actions).toHaveCount(5);
    for (const [label, path] of [
      ['Trạng thái hoạt động', 'lifecycle'],
      ['Quyền dùng', 'entitlements'],
      ['Bảo mật', 'security'],
      ['Kết nối hãng thay shop', 'carrier-accounts'],
      ['Xem nhật ký', 'audit-logs'],
    ]) {
      await expect(menu.getByRole('menuitem', { name: label })).toHaveAttribute(
        'href',
        `/admin/shops/shop-recent/${path}`
      );
    }
    for (const action of await actions.all()) {
      const bounds = await action.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width);
    }
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(await page.getByRole('main').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await page.screenshot({ path: info.outputPath(`list-${viewport.width}.png`), fullPage: true });
    const axe = await new AxeBuilder({ page })
      .include('main')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);

    // Scope: KPI tile filters the list and survives reload; back restores the full list.
    await tile(page, /Tạm khóa/).click();
    await expect(page).toHaveURL(/status=suspended/);
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText('Tạm khóa');
    await page.reload();
    await expect(rows(page)).toHaveCount(1);
    await page.goBack();
    await expect(page).toHaveURL(listPath);
    await expect(rows(page)).toHaveCount(2);

    const activeStatus = tile(page, /Hoạt động/);
    await expect(page.getByRole('radio', { name: /Hoạt động/ })).toHaveCount(0);
    await activeStatus.click();
    await expect(activeStatus).toHaveAttribute('aria-pressed', 'true');
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText('Cửa hàng mới');
    await page.getByRole('button', { name: 'Bỏ lọc Trạng thái: Hoạt động' }).click();
    await expect(rows(page)).toHaveCount(2);

    // Period combines with scope.
    await page.getByRole('combobox', { name: 'Kỳ tạo' }).selectOption('7d');
    await expect(page).toHaveURL(/period=7d/);
    await expect(rows(page)).toHaveCount(1);
    await tile(page, /Tạm khóa/).click();
    await expect(page).toHaveURL(/period=7d.*status=suspended|status=suspended.*period=7d/);
    await expect(page.getByTestId('state-empty')).toContainText('Không có cửa hàng khớp bộ lọc');

    // Search goes to the API and the URL; clearing resets everything.
    await page.getByRole('searchbox', { name: 'Tìm cửa hàng' }).fill('zzz');
    await expect(page).toHaveURL(/search=zzz/);
    await expect.poll(() => searches.at(-1)).toBe('zzz');
    await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click();
    await expect(page).toHaveURL(listPath);
    const search = page.getByRole('searchbox', { name: 'Tìm cửa hàng' });
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
    await expect(rows(page)).toHaveCount(2);
  });
}

test('list failure shows an error with a working retry', async ({ page }) => {
  const state = { failing: true };
  await openList(page, state);
  await page.goto(listPath);
  const error = page.getByTestId('state-error');
  await expect(error).toContainText('Không tải được danh sách cửa hàng.');
  state.failing = false;
  await error.getByRole('button', { name: 'Thử lại' }).click();
  await expect(rows(page)).toHaveCount(2);
});

test('a partial page says the filters only cover the loaded rows', async ({ page }) => {
  await openList(page, { failing: false, total: 25 });
  await page.goto(listPath);
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByTestId('shops-partial-notice')).toContainText(
    'Đang hiển thị 2/25 cửa hàng mới nhất'
  );
  await expect(tile(page, /^Tổng\s*25$/)).toBeVisible();
  await tile(page, /Tạm khóa/).click();
  await page.getByRole('combobox', { name: 'Kỳ tạo' }).selectOption('7d');
  await expect(page.getByTestId('state-empty')).toContainText(
    'Không có cửa hàng khớp bộ lọc trong 2 dòng đã tải'
  );
});

const urlParams = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams);

test('a pending search never overwrites later filter changes', async ({ page }) => {
  await page.clock.install();
  await openList(page);
  await page.goto(listPath);
  await expect(rows(page)).toHaveCount(2);
  const search = page.getByRole('searchbox', { name: 'Tìm cửa hàng' });
  const period = page.getByRole('combobox', { name: 'Kỳ tạo' });

  // A no-op tile click, then Back, must not leave a stale requested URL behind.
  await tile(page, /Tổng/).click();
  await tile(page, /Tạm khóa/).click();
  await expect(page).toHaveURL(/status=suspended/);
  await page.goBack();
  await expect(page).toHaveURL(listPath);
  await period.selectOption('7d');
  await expect.poll(() => urlParams(page)).toEqual({ period: '7d' });
  await page.goBack();
  await expect(page).toHaveURL(listPath);

  // Freeze time so the 300 ms search debounce only fires when the test says so.
  await tile(page, /Tạm khóa/).click();
  await expect(page).toHaveURL(/status=suspended/);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
  await search.fill('Cửa');
  await period.selectOption('7d');
  await expect.poll(() => urlParams(page)).toEqual({ status: 'suspended', period: '7d' });
  await page.clock.runFor(400);
  await expect
    .poll(() => urlParams(page))
    .toEqual({ status: 'suspended', period: '7d', search: 'Cửa' });

  // Clearing while a search is still pending cancels it.
  await search.fill('zzz');
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click();
  await expect(page).toHaveURL(listPath);
  await page.clock.runFor(1_000);
  await expect(page).toHaveURL(listPath);
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();

  // Going back during a debounce restores the previous search and cancels the newer draft.
  await search.fill('chưa gửi');
  await page.goBack();
  await expect(search).toHaveValue('Cửa');
  await page.clock.runFor(1_000);
  await expect
    .poll(() => urlParams(page))
    .toEqual({
      status: 'suspended',
      period: '7d',
      search: 'Cửa',
    });
  await expect(search).toHaveValue('Cửa');
});
