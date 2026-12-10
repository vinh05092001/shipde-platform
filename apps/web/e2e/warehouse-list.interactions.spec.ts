import { checkLocationLayout } from './location-list-layout';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Route } from '@playwright/test';
import { LIST, failure, hold, id, pageFor, reply, type Query } from './warehouse-list-fixtures';
import { warehouseListHarness } from './warehouse-list-harness';

// FEAT-COM-02 B1 (AC-COM-02-11). Stubbed transport only: these tests prove that the warehouses
// screen pages, filters and sorts through GET /api/v1/warehouses. Tenant scope, validation and
// totals are covered by the A1 Supertests. Recovery paths live in warehouse-list-recovery.
const h = warehouseListHarness();
const { open, status, allow } = h;

test('pages through server rows with explicit paging, by mouse and keyboard', async ({ page }) => {
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 kho');
  expect(h.lists).toEqual([{ page: '1', limit: '20' }]);
  await expect(page.getByTestId(`warehouse-card-${id(1)}`)).toBeVisible();
  await expect(page.getByTestId(`warehouse-card-${id(21)}`)).toHaveCount(0);
  await expect(page.getByTestId('warehouse-page-prev')).toBeDisabled();
  await expect(page.getByRole('textbox', { name: 'Tìm kiếm kho hàng' })).toHaveCount(0);
  const axe = await new AxeBuilder({ page }).include('[data-testid="warehouse-pager"]').analyze();
  expect(axe.violations).toEqual([]);

  await page.getByTestId('warehouse-page-next').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 kho');
  await expect(page.getByTestId(`warehouse-card-${id(21)}`)).toBeVisible();
  await page.getByTestId('warehouse-page-next').focus();
  await page.keyboard.press('Enter');
  await expect(status(page)).toHaveText('Trang 3/3 · 45 kho');
  await expect(page.getByTestId(`warehouse-card-${id(45)}`)).toBeVisible();
  await expect(page.getByTestId('warehouse-page-next')).toBeDisabled();
  await page.getByTestId('warehouse-page-prev').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 kho');
  expect(h.lists.map((q) => q.page)).toEqual(['1', '2', '3', '2']);
});

test('filter, sort and page size each send one request from page 1', async ({ page }) => {
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 kho');
  await page.getByTestId('warehouse-page-next').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 kho');

  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 3, 'inactive'));
  await page.getByRole('combobox', { name: 'Trạng thái', exact: true }).selectOption('inactive');
  await expect(status(page)).toHaveText('Trang 1/1 · 3 kho');
  await expect(page.getByTestId(`badge-status-warehouse-${id(1)}`)).toBeVisible();
  await page.getByLabel('Sắp xếp', { exact: true }).selectOption('-name');
  await expect(page.getByLabel('Sắp xếp', { exact: true })).toBeEnabled();
  await page.getByLabel('Số dòng mỗi trang', { exact: true }).selectOption('50');
  await expect(status(page)).toHaveText('Trang 1/1 · 3 kho');
  await expect(
    page.getByRole('combobox', { name: 'Trạng thái', exact: true }).locator('option').first()
  ).toHaveText('Tất cả');
  expect(h.lists.slice(2)).toEqual([
    { page: '1', limit: '20', status: 'inactive' },
    { page: '1', limit: '20', sort: '-name', status: 'inactive' },
    { page: '1', limit: '50', sort: '-name', status: 'inactive' },
  ]);
});

test('an empty answer shows the empty state with the server total', async ({ page }) => {
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 0));
  await open(page);
  await expect(page.getByTestId('warehouse-empty-state')).toBeVisible();
  await expect(status(page)).toHaveText('Trang 1/1 · 0 kho');
  await expect(page.getByTestId('warehouse-page-next')).toBeDisabled();
});

test('an answer to an older request is dropped', async ({ page }) => {
  const held = hold();
  h.listHandler = (route) => held.handler(route);
  await open(page);
  await expect(page.getByTestId('warehouse-loading-state')).toBeVisible();
  await expect.poll(() => held.count()).toBe(1);
  await page.getByRole('combobox', { name: 'Trạng thái', exact: true }).selectOption('inactive');
  await expect.poll(() => held.count()).toBe(2);
  held.release(1, (route) => reply(route, 200, pageFor({ page: '1', limit: '20' }, 2, 'inactive')));
  await expect(status(page)).toHaveText('Trang 1/1 · 2 kho');
  held.release(0, (route) =>
    reply(route, 200, pageFor({ page: '1', limit: '20' }, 45)).catch(() => undefined)
  );
  await expect(status(page)).toHaveText('Trang 1/1 · 2 kho');
  await expect(page.getByTestId(`warehouse-card-${id(3)}`)).toHaveCount(0);
});

test('a failed or malformed answer shows an error with retry and no server text', async ({
  page,
}) => {
  allow(page, 503);
  const answers: ((route: Route, q: Query) => Promise<void>)[] = [
    (route) => reply(route, 503, failure('SERVICE_UNAVAILABLE')),
    // Echoes a different page size than the one requested.
    (route, q) =>
      reply(route, 200, { ...pageFor(q, 45), meta: { total: 45, page: 1, limit: 100 } }),
    (route, q) => reply(route, 200, pageFor(q, 45)),
  ];
  h.listHandler = (route, q) => answers.shift()!(route, q);
  await open(page);
  const error = page.getByTestId('warehouse-list-error');
  await expect(error).toContainText('Không tải được danh sách kho hàng');
  await expect(error.locator('details span')).toBeHidden();
  await error.getByText('Chi tiết kỹ thuật').click();
  await expect(error.locator('details span')).toBeVisible();
  await expect(error).toContainText('corr-SERVICE_UNAVAILABLE');
  await page.getByTestId('warehouse-list-retry').click();
  await expect(error).toContainText('Danh sách kho hàng không bị thay đổi');
  await page.getByTestId('warehouse-list-retry').click();
  await expect(status(page)).toHaveText('Trang 1/3 · 45 kho');
  expect(h.lists).toHaveLength(3);
});

test('403 shows the forbidden state and stops asking', async ({ page }) => {
  allow(page, 403);
  h.listHandler = (route) => reply(route, 403, failure('FORBIDDEN_PERMISSION_REQUIRED'));
  await open(page);
  const forbidden = page.getByTestId('warehouse-list-forbidden');
  await expect(forbidden).toContainText('Bạn không có quyền xem danh sách kho hàng');
  await expect(forbidden.locator('details span')).toBeHidden();
  await forbidden.getByText('Chi tiết kỹ thuật').click();
  await expect(forbidden.locator('details span')).toBeVisible();
  await expect(forbidden).toContainText('corr-FORBIDDEN_PERMISSION_REQUIRED');
  await expect(page.getByTestId('warehouse-pager')).toHaveCount(0);
  expect(h.lists).toHaveLength(1);
});

test('a committed change reloads the same page; an emptied page moves to the last one', async ({
  page,
}) => {
  await open(page);
  await page.getByTestId('warehouse-page-next').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 kho');
  await page.getByTestId(`location-actions-${id(21)}`).click();
  await page.getByTestId(`set-default-warehouse-button-${id(21)}`).click();
  await expect(page.getByTestId('warehouse-success-banner')).toBeVisible();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 kho');
  expect(h.writes).toEqual([`POST ${LIST}/${id(21)}/default`]);
  expect(h.lists.map((q) => q.page)).toEqual(['1', '2', '2']);

  await page.getByTestId('warehouse-page-next').click();
  await expect(status(page)).toHaveText('Trang 3/3 · 45 kho');
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 40));
  await page.getByTestId(`location-actions-${id(41)}`).click();
  await page.getByTestId(`deactivate-warehouse-button-${id(41)}`).click();
  await expect(status(page)).toHaveText('Trang 2/2 · 40 kho');
  expect(h.writes).toEqual([`POST ${LIST}/${id(21)}/default`, `DELETE ${LIST}/${id(41)}`]);
  expect(h.lists.map((q) => q.page)).toEqual(['1', '2', '2', '3', '3', '2']);
});

test('full-page landmarks and heading order hold across empty, loading, error, forbidden and data', async ({
  page,
}) => {
  // The interaction harness mounts the route into a bare document. Mirror the root layout metadata
  // so the full-page scan can check the warehouse regions and dialog.
  await page.evaluate(() => {
    document.documentElement.lang = 'vi';
    document.title = 'Kho hàng';
  });
  const assertLandmarksAndHeadings = async () => {
    const audit = await page.evaluate(() => ({
      mains: document.querySelectorAll('main').length,
      h1s: document.querySelectorAll('h1').length,
      h3s: document.querySelectorAll('h3').length,
    }));
    expect(audit).toEqual({ mains: 1, h1s: 1, h3s: 0 });
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations).toEqual([]);
  };

  // Empty state (matching production empty pagination metadata)
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 0));
  await open(page);
  await expect(page.getByTestId('warehouse-empty-state')).toBeVisible();
  await assertLandmarksAndHeadings();

  // Error state (503)
  allow(page, 503);
  h.listHandler = (route) => reply(route, 503, failure('SERVICE_UNAVAILABLE'));
  await page.getByTestId('refresh-warehouses-button').click();
  await expect(page.getByTestId('warehouse-list-error')).toBeVisible();
  await assertLandmarksAndHeadings();

  // Data state (recovery) + create modal
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 2));
  await page.getByTestId('warehouse-list-retry').click();
  await expect(page.getByTestId('warehouse-list-state')).toBeVisible();
  await assertLandmarksAndHeadings();
  await page.getByTestId('create-warehouse-button').click();
  await expect(page.getByTestId('warehouse-modal')).toBeVisible();
  await assertLandmarksAndHeadings();
  await page.getByTestId('close-modal-button').click();

  // Loading state (held request)
  const held = hold();
  h.listHandler = (route) => held.handler(route);
  await page.getByTestId('refresh-warehouses-button').click();
  await expect(page.getByTestId('warehouse-loading-state')).toBeVisible();
  await assertLandmarksAndHeadings();

  // Forbidden state (403)
  allow(page, 403);
  held.release(0, (route) => reply(route, 403, failure('FORBIDDEN_PERMISSION_REQUIRED')));
  await expect(page.getByTestId('warehouse-list-forbidden')).toBeVisible();
  await assertLandmarksAndHeadings();
});

test('status, sort and page size live in the address across Back, Forward and clearing', async ({
  page,
}) => {
  await page.evaluate(() => window.history.replaceState(null, '', '/settings/warehouses?tab=x'));
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 kho');
  await expect(page.getByTestId('warehouse-clear')).toHaveCount(0);

  await page.getByRole('combobox', { name: 'Trạng thái', exact: true }).selectOption('active');
  await expect(page).toHaveURL(/\?tab=x&status=active$/);
  await page.getByLabel('Sắp xếp', { exact: true }).selectOption('-name');
  await expect(page).toHaveURL(/\?tab=x&status=active&sort=-name$/);
  await page.getByLabel('Số dòng mỗi trang', { exact: true }).selectOption('50');
  await expect(page).toHaveURL(/\?tab=x&status=active&sort=-name&limit=50$/);
  await expect(status(page)).toHaveText('Trang 1/1 · 45 kho');

  await page.goBack();
  await expect(page.getByLabel('Số dòng mỗi trang', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('Sắp xếp', { exact: true })).toHaveValue('-name');
  await expect(status(page)).toHaveText('Trang 1/3 · 45 kho');
  await page.goForward();
  await expect(page.getByLabel('Số dòng mỗi trang', { exact: true })).toHaveValue('50');
  await expect(status(page)).toHaveText('Trang 1/1 · 45 kho');

  await page.getByTestId('warehouse-clear').click();
  await expect(page).toHaveURL(/\?tab=x$/);
  await expect(page.getByRole('combobox', { name: 'Trạng thái', exact: true })).toHaveValue('');
  await expect(page.getByLabel('Sắp xếp', { exact: true })).toHaveValue('');
  await expect(page.getByTestId('warehouse-clear')).toHaveCount(0);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 kho');
  expect(h.lists).toEqual([
    { page: '1', limit: '20' },
    { page: '1', limit: '20', status: 'active' },
    { page: '1', limit: '20', sort: '-name', status: 'active' },
    { page: '1', limit: '50', sort: '-name', status: 'active' },
    { page: '1', limit: '20', sort: '-name', status: 'active' },
    { page: '1', limit: '50', sort: '-name', status: 'active' },
    { page: '1', limit: '20' },
  ]);
});

test('opening a list address sends one scoped request and ignores unknown values', async ({
  page,
}) => {
  await page.evaluate(() =>
    window.history.replaceState(
      null,
      '',
      '/settings/warehouses?status=inactive&sort=-code&limit=10&page=2&other=1&x=zz'
    )
  );
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 15, 'inactive'));
  await open(page);
  await expect(status(page)).toHaveText('Trang 2/2 · 15 kho');
  await expect(page.getByRole('combobox', { name: 'Trạng thái', exact: true })).toHaveValue(
    'inactive'
  );
  await expect(page.getByLabel('Sắp xếp', { exact: true })).toHaveValue('-code');
  await expect(page.getByLabel('Số dòng mỗi trang', { exact: true })).toHaveValue('10');
  await expect(page.getByTestId('warehouse-clear')).toBeVisible();
  expect(h.lists).toEqual([{ page: '2', limit: '10', sort: '-code', status: 'inactive' }]);
});

test('invalid list parameters fall back to the default view', async ({ page }) => {
  await page.evaluate(() =>
    window.history.replaceState(
      null,
      '',
      '/settings/warehouses?status=zzz&sort=evil&limit=999&page=-3'
    )
  );
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 kho');
  await expect(page.getByTestId('warehouse-clear')).toHaveCount(0);
  expect(h.lists).toEqual([{ page: '1', limit: '20' }]);
});

test('shows one accessible row action in the desktop table and the mobile cards', async ({
  page,
}) => {
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 2));
  await open(page);
  await expect(status(page)).toContainText('Trang 1/1');
  const statusControl = page.getByRole('combobox', { name: 'Trạng thái', exact: true });
  await expect(statusControl.locator('option')).toHaveText([
    'Tất cả',
    'Đang hoạt động',
    'Tạm ngưng',
  ]);
  await statusControl.selectOption('inactive');
  const chip = page.getByTestId('warehouse-chip-status');
  await chip.getByRole('button', { name: 'Bỏ lọc Trạng thái: Tạm ngưng' }).click();
  await expect(chip).toHaveCount(0);
  await expect(status(page)).toContainText('Trang 1/1');
  expect(h.lists.map((q) => q.status)).toEqual([undefined, 'inactive', undefined]);
  await checkLocationLayout(page, 'warehouse-card-' + id(2));
});
