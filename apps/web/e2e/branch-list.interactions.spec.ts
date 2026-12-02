import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page, type Route } from '@playwright/test';
import {
  LIST,
  ORIGIN,
  SERVER_TEXT,
  buildPageScript,
  failure,
  hold,
  id,
  pageFor,
  reply,
  type Query,
} from './branch-list-fixtures';

// FEAT-COM-02 B3 (AC-COM-02-11). Stubbed transport only: these tests prove that the branches
// screen pages, filters and sorts through GET /api/v1/branches. Tenant scope, validation and
// totals are covered by the A3a Supertests.
let script: string;
test.beforeAll(async () => {
  script = await buildPageScript();
});

const problems = new WeakMap<Page, string[]>();
const allowed = new WeakMap<Page, number[]>();
let listHandler: (route: Route, q: Query) => Promise<void>;
let lists: Query[];
let writes: string[];
let writeHandler: ((route: Route) => Promise<void>) | null;

test.beforeEach(async ({ page }) => {
  const seen: string[] = [];
  problems.set(page, seen);
  allowed.set(page, []);
  lists = [];
  writes = [];
  writeHandler = null;
  listHandler = (route, q) => reply(route, 200, pageFor(q, 45));
  page.on('pageerror', (error) => seen.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      seen.push(`console.error: ${message.text()}`);
    }
  });
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== ORIGIN) seen.push(`unexpected: ${request.url()}`);
  });
  page.on('response', (response) => {
    const ok = allowed.get(page)!.includes(response.status());
    if (response.status() >= 400 && !ok) seen.push(`HTTP ${response.status()}: ${response.url()}`);
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
  );
  await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === LIST && request.method() === 'GET') {
      const q = Object.fromEntries(url.searchParams);
      lists.push(q);
      return listHandler(route, q);
    }
    const body = request.postData();
    writes.push(`${request.method()} ${url.pathname}${body ? ` ${body}` : ''}`);
    if (writeHandler) return writeHandler(route);
    return reply(route, 200, { success: true, data: {}, meta: { correlation_id: 'w' } });
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp }))}.x`);
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u', role: 'OWNER' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm', name: 'Shop mẫu' }));
  });
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
});

const open = (page: Page) => page.addScriptTag({ content: script });
const status = (page: Page) => page.getByTestId('branch-page-status');
const allow = (page: Page, ...codes: number[]) => allowed.get(page)!.push(...codes);
test('pages through server rows with explicit paging, by mouse and keyboard', async ({ page }) => {
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 chi nhánh');
  expect(lists).toEqual([{ page: '1', limit: '20' }]);
  await expect(page.getByTestId(`branch-item-${id(1)}`)).toBeVisible();
  await expect(page.getByTestId(`branch-item-${id(21)}`)).toHaveCount(0);
  await expect(page.getByTestId('branch-page-prev')).toBeDisabled();
  await expect(page.getByTestId('branch-search-input')).toHaveCount(0);
  const axe = await new AxeBuilder({ page }).include('[data-testid="branch-pager"]').analyze();
  expect(axe.violations).toEqual([]);

  await page.getByTestId('branch-page-next').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 chi nhánh');
  await expect(page.getByTestId(`branch-item-${id(21)}`)).toBeVisible();
  await page.getByTestId('branch-page-next').focus();
  await page.keyboard.press('Enter');
  await expect(status(page)).toHaveText('Trang 3/3 · 45 chi nhánh');
  await expect(page.getByTestId(`branch-item-${id(45)}`)).toBeVisible();
  await expect(page.getByTestId('branch-page-next')).toBeDisabled();
  await page.getByTestId('branch-page-prev').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 chi nhánh');
  await page.getByTestId('refresh-branches-button').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 chi nhánh');
  expect(lists.map((q) => q.page)).toEqual(['1', '2', '3', '2', '2']);
});

test('status tabs, sort and page size each send one request from page 1', async ({ page }) => {
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 chi nhánh');
  await page.getByTestId('branch-page-next').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 chi nhánh');

  listHandler = (route, q) => reply(route, 200, pageFor(q, 3, 'INACTIVE'));
  await page.getByTestId('filter-tab-inactive').click();
  await expect(status(page)).toHaveText('Trang 1/1 · 3 chi nhánh');
  await expect(page.getByTestId(`status-badge-${id(1)}`)).toHaveText('Tạm ngưng');
  await expect(page.getByTestId('filter-tab-all')).toHaveText('Tất cả');
  await page.getByTestId('branch-sort').selectOption('-name');
  await expect(page.getByTestId('branch-sort')).toBeEnabled();
  await page.getByTestId('branch-page-size').selectOption('50');
  await expect(page.getByTestId('branch-page-size')).toBeEnabled();
  listHandler = (route, q) => reply(route, 200, pageFor(q, 45));
  await page.getByTestId('filter-tab-active').click();
  await expect(status(page)).toHaveText('Trang 1/1 · 45 chi nhánh');
  await page.getByTestId('filter-tab-all').click();
  await expect(status(page)).toHaveText('Trang 1/1 · 45 chi nhánh');
  expect(lists.slice(2)).toEqual([
    { page: '1', limit: '20', status: 'INACTIVE' },
    { page: '1', limit: '20', sort: '-name', status: 'INACTIVE' },
    { page: '1', limit: '50', sort: '-name', status: 'INACTIVE' },
    { page: '1', limit: '50', sort: '-name', status: 'ACTIVE' },
    { page: '1', limit: '50', sort: '-name' },
  ]);
});

test('an empty answer shows the empty state; a first branch defaults to default', async ({
  page,
}) => {
  listHandler = (route, q) => reply(route, 200, pageFor(q, 0));
  await open(page);
  await expect(page.getByTestId('branch-empty-state')).toBeVisible();
  await expect(status(page)).toHaveText('Trang 1/1 · 0 chi nhánh');
  await expect(page.getByTestId('branch-page-next')).toBeDisabled();
  await page.getByTestId('empty-create-branch-button').click();
  await expect(page.getByTestId('input-branch-default')).toBeChecked();
  await page.getByTestId('close-modal-button').click();
  await expect(page.getByTestId('branch-form-modal')).toHaveCount(0);
});

test('a change committed while a page loads aborts it and keeps only the newest answer', async ({
  page,
}) => {
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 chi nhánh');
  const write = hold();
  writeHandler = write.handler;
  await page.getByTestId(`deactivate-branch-button-${id(2)}`).click();
  await expect.poll(() => write.count()).toBe(1);

  const held = hold();
  listHandler = (route) => held.handler(route);
  await page.getByTestId('branch-page-next').click();
  await expect.poll(() => held.count()).toBe(1);
  await expect(page.getByTestId('branch-page-next')).toBeDisabled();
  // The committed write reloads: the pending page-2 request is aborted and asked again.
  write.release(0, (route) => reply(route, 200, { success: true, data: {}, meta: {} }));
  await expect.poll(() => held.count()).toBe(2);
  held.release(1, (route) => reply(route, 200, pageFor({ page: '2', limit: '20' }, 44)));
  await expect(status(page)).toHaveText('Trang 2/3 · 44 chi nhánh');
  held.release(0, (route) =>
    reply(route, 200, pageFor({ page: '2', limit: '20' }, 45)).catch(() => undefined)
  );
  await expect(page.getByTestId('branch-success-banner')).toBeVisible();
  await expect(status(page)).toHaveText('Trang 2/3 · 44 chi nhánh');
  expect(lists.map((q) => q.page)).toEqual(['1', '2', '2']);
});

test('a failed or malformed answer shows an error with retry and no server text', async ({
  page,
}) => {
  allow(page, 503);
  const answers: ((route: Route, q: Query) => Promise<void>)[] = [
    (route) => reply(route, 503, failure('SERVICE_UNAVAILABLE')),
    // A row off the contract: status outside ACTIVE/INACTIVE.
    (route, q) => {
      const body = pageFor(q, 45);
      body.data.branches[0] = { ...body.data.branches[0], status: 'DELETED' };
      return reply(route, 200, body);
    },
    // Echoes a different page size than the one requested.
    (route, q) =>
      reply(route, 200, { ...pageFor(q, 45), meta: { total: 45, page: 1, limit: 100 } }),
    (route, q) => reply(route, 200, pageFor(q, 45)),
  ];
  listHandler = (route, q) => answers.shift()!(route, q);
  await open(page);
  const error = page.getByTestId('branch-list-error');
  await expect(error).toContainText('Không tải được danh sách chi nhánh');
  await expect(error).toContainText('corr-SERVICE_UNAVAILABLE');
  for (let attempt = 2; attempt <= 3; attempt += 1) {
    await page.getByTestId('branch-list-retry').click();
    await expect.poll(() => lists.length).toBe(attempt);
    await expect(error).toContainText('Danh sách chi nhánh không bị thay đổi');
    await expect(page.getByTestId(`branch-item-${id(1)}`)).toHaveCount(0);
  }
  await page.getByTestId('branch-list-retry').click();
  await expect(status(page)).toHaveText('Trang 1/3 · 45 chi nhánh');
  expect(lists).toHaveLength(4);
});

test('403 shows the forbidden state and stops asking', async ({ page }) => {
  allow(page, 403);
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 chi nhánh');
  listHandler = (route) => reply(route, 403, failure('FORBIDDEN_PERMISSION_REQUIRED'));
  await page.getByTestId('branch-page-next').click();
  const forbidden = page.getByTestId('branch-list-forbidden');
  await expect(forbidden).toContainText('Bạn không có quyền xem danh sách chi nhánh');
  await expect(forbidden).toContainText('corr-FORBIDDEN_PERMISSION_REQUIRED');
  await expect(page.getByTestId('branch-pager')).toHaveCount(0);
  await expect(page.getByTestId(`branch-item-${id(1)}`)).toHaveCount(0);
  expect(lists).toHaveLength(2);
});

test('401 asks the user to sign in again and signs out', async ({ page }) => {
  allow(page, 401);
  listHandler = (route) => reply(route, 401, '');
  await open(page);
  await expect(page.getByTestId('branch-list-error')).toContainText('Phiên đăng nhập đã hết hạn');
  await page.getByTestId('branch-list-sign-in').click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('read-only answers hide edit controls', async ({ page }) => {
  listHandler = (route, q) => reply(route, 200, pageFor(q, 2, 'ACTIVE', false));
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/1 · 2 chi nhánh');
  await expect(page.getByTestId('branch-forbidden-banner')).toBeVisible();
  await expect(page.getByTestId('create-branch-button')).toHaveCount(0);
  await expect(page.getByTestId(`edit-branch-button-${id(2)}`)).toHaveCount(0);
});

test('create, edit, default and status changes reload the same page; an emptied page moves back', async ({
  page,
}) => {
  await open(page);
  await page.getByTestId('branch-page-next').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 chi nhánh');

  await page.getByTestId('create-branch-button').click();
  await expect(page.getByTestId('input-branch-default')).not.toBeChecked();
  await page.getByTestId('input-branch-name').fill('Chi nhánh Thủ Đức');
  await page.getByTestId('input-branch-code').fill('TD-01');
  await page.getByTestId('submit-branch-button').click();
  await expect(page.getByTestId('branch-success-banner')).toBeVisible();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 chi nhánh');

  await page.getByTestId(`edit-branch-button-${id(22)}`).click();
  await page.getByTestId('input-branch-name').fill('Chi nhánh 22 mới');
  await page.getByTestId('submit-branch-button').click();
  await expect(page.getByTestId('branch-form-modal')).toHaveCount(0);
  await expect(status(page)).toHaveText('Trang 2/3 · 45 chi nhánh');

  await page.getByTestId(`edit-branch-button-${id(23)}`).click();
  await page.getByTestId('cancel-branch-button').click();
  await expect(page.getByTestId('branch-form-modal')).toHaveCount(0);

  await page.getByTestId(`set-default-button-${id(21)}`).click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 chi nhánh');
  await page.getByTestId('dismiss-success-button').click();
  await expect(page.getByTestId('branch-success-banner')).toHaveCount(0);

  await page.getByTestId('branch-page-next').click();
  await expect(status(page)).toHaveText('Trang 3/3 · 45 chi nhánh');
  listHandler = (route, q) => reply(route, 200, pageFor(q, 40));
  await page.getByTestId(`deactivate-branch-button-${id(41)}`).click();
  await expect(status(page)).toHaveText('Trang 2/2 · 40 chi nhánh');

  listHandler = (route, q) => reply(route, 200, pageFor(q, 40, 'INACTIVE'));
  await page.getByTestId('filter-tab-inactive').click();
  await expect(status(page)).toHaveText('Trang 1/2 · 40 chi nhánh');
  await page.getByTestId(`activate-branch-button-${id(2)}`).click();
  await expect(page.getByTestId('branch-success-banner')).toBeVisible();

  expect(writes.map((w) => w.split(' ').slice(0, 2).join(' '))).toEqual([
    `POST ${LIST}`,
    `PATCH ${LIST}/${id(22)}`,
    `PATCH ${LIST}/${id(21)}`,
    `POST ${LIST}/${id(41)}/deactivate`,
    `POST ${LIST}/${id(2)}/activate`,
  ]);
  expect(writes[2]).toContain('"is_default":true');
  expect(lists.map((q) => q.page)).toEqual(['1', '2', '2', '2', '2', '3', '3', '2', '1', '1']);
});
