import { test, expect } from '@playwright/test';
import { ORIGIN, failure, hold, id, pageFor, reply, type Query } from './branch-list-fixtures';
import { branchListHarness } from './branch-list-harness';

// FEAT-COM-02 B3 recovery paths (D12.2-D12.4): rights that change under an open form, answers
// that contradict themselves or the contract, an expired session, a refresh that fails after a
// committed write, and the server total in the header. Stubbed transport only.
const h = branchListHarness();
const { open, status, allow } = h;
const modal = 'branch-form-modal';

test('a read-only answer after a reload closes an open edit form for good', async ({ page }) => {
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 chi nhánh');
  const write = hold();
  h.writeHandler = write.handler;
  await page.getByTestId(`location-actions-${id(2)}`).click();
  await page.getByTestId(`deactivate-branch-button-${id(2)}`).click();
  await expect.poll(() => write.count()).toBe(1);
  await page.getByTestId(`location-actions-${id(3)}`).click();
  await page.getByTestId(`edit-branch-button-${id(3)}`).click();
  await expect(page.getByTestId(modal)).toBeVisible();

  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 45, 'ACTIVE', false));
  write.release(0, (route) => reply(route, 200, { success: true, data: {}, meta: {} }));
  await expect(page.getByTestId('branch-forbidden-banner')).toBeVisible();
  await expect(page.getByTestId(modal)).toHaveCount(0);
  await expect(page.getByTestId('create-branch-button')).toHaveCount(0);
  // A later editable answer must not bring the stale form back.
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 45));
  await page.getByTestId('refresh-branches-button').click();
  await expect(page.getByTestId('create-branch-button')).toBeVisible();
  await expect(page.getByTestId(modal)).toHaveCount(0);
  expect(h.writes).toEqual([`POST /api/v1/branches/${id(2)}/deactivate`]);
});

test('a page that stays empty after one step to the last page is an error with retry', async ({
  page,
}) => {
  await open(page);
  await page.getByTestId('branch-page-next').click();
  await page.getByTestId('branch-page-next').click();
  await expect(status(page)).toHaveText('Trang 3/3 · 45 chi nhánh');
  // Each answer is empty and ends just before the page asked for: the list keeps shrinking.
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, (Number(q.page) - 1) * 20));
  await page.getByTestId('refresh-branches-button').click();
  const error = page.getByTestId('branch-list-error');
  await expect(error).toContainText('Không tải được danh sách chi nhánh');
  await expect(error).toContainText('corr-2');
  await page.waitForTimeout(300);
  expect(h.lists.map((q) => q.page)).toEqual(['1', '2', '3', '3', '2']);

  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 21));
  await page.getByTestId('branch-list-retry').click();
  await expect(status(page)).toHaveText('Trang 2/2 · 21 chi nhánh');
  expect(h.lists).toHaveLength(6);
});

test('a row count that does not match the offset is an error, never shown or looped', async ({
  page,
}) => {
  await open(page);
  await page.getByTestId('branch-page-next').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 chi nhánh');
  const answers = [
    // total 20 ends on page 1, yet page 2 carries rows.
    (q: Query) => ({ ...pageFor(q, 45), meta: { ...pageFor(q, 45).meta, total: 20 } }),
    // total 21 leaves one row for page 2, yet none arrive.
    (q: Query) => ({ ...pageFor(q, 21), data: { branches: [], can_edit: true } }),
    (q: Query) => pageFor(q, 45),
  ];
  h.listHandler = (route, q) => reply(route, 200, answers.shift()!(q));
  await page.getByTestId('refresh-branches-button').click();
  const error = page.getByTestId('branch-list-error');
  await expect(error).toContainText('Không tải được danh sách chi nhánh');
  await expect(page.getByTestId(`branch-item-${id(21)}`)).toHaveCount(0);
  await page.getByTestId('branch-list-retry').click();
  await expect.poll(() => h.lists.length).toBe(4);
  await expect(error).toContainText('Không tải được danh sách chi nhánh');
  await page.waitForTimeout(300);
  expect(h.lists.map((q) => q.page)).toEqual(['1', '2', '2', '2']);
  await page.getByTestId('branch-list-retry').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 chi nhánh');
});

test('a list emptied to zero on a later page moves to page 1', async ({ page }) => {
  await open(page);
  await page.getByTestId('branch-page-next').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 chi nhánh');
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 0));
  await page.getByTestId('refresh-branches-button').click();
  await expect(status(page)).toHaveText('Trang 1/1 · 0 chi nhánh');
  await expect(page.getByTestId('branch-empty-state')).toBeVisible();
  expect(h.lists.map((q) => q.page)).toEqual(['1', '2', '2', '1']);
});

test('the pager never offers a page above the API maximum of 10,000', async ({ page }) => {
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 250_000));
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/10000 · 250000 chi nhánh');
});

test('a row id that is not a UUID or a missing correlation id fails the answer', async ({
  page,
}) => {
  const answers = [
    (q: Query) => {
      const body = pageFor(q, 45);
      body.data.branches[1] = { ...body.data.branches[1], id: 'invalid' };
      return body;
    },
    (q: Query) => {
      const body = pageFor(q, 45);
      return { ...body, meta: { total: 45, page: body.meta.page, limit: body.meta.limit } };
    },
    (q: Query) => pageFor(q, 45),
  ];
  h.listHandler = (route, q) => reply(route, 200, answers.shift()!(q));
  await open(page);
  const error = page.getByTestId('branch-list-error');
  await expect(error).toContainText('Không tải được danh sách chi nhánh');
  await expect(page.getByTestId('edit-branch-button-invalid')).toHaveCount(0);
  await page.getByTestId('branch-list-retry').click();
  await expect.poll(() => h.lists.length).toBe(2);
  await expect(error).toContainText('Không tải được danh sách chi nhánh');
  await page.getByTestId('branch-list-retry').click();
  await expect(status(page)).toHaveText('Trang 1/3 · 45 chi nhánh');
});

test('401 signs out and opens the login entry', async ({ page }) => {
  allow(page, 401);
  h.listHandler = (route) => reply(route, 401, '');
  await open(page);
  await expect(page.getByTestId('branch-list-error')).toContainText('Phiên đăng nhập đã hết hạn');
  await page.getByTestId('branch-list-sign-in').click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  expect(h.lists).toHaveLength(1);
});

test('a failed refresh after a committed write keeps the success and retries the refresh', async ({
  page,
}) => {
  allow(page, 503);
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 chi nhánh');
  h.listHandler = (route) => reply(route, 503, failure('SERVICE_UNAVAILABLE'));
  await page.getByTestId('create-branch-button').click();
  await page.getByTestId('input-branch-name').fill('Chi nhánh Thủ Đức');
  await page.getByTestId('input-branch-code').fill('TD-01');
  await page.getByTestId('submit-branch-button').click();
  const error = page.getByTestId('branch-list-error');
  await expect(page.getByTestId('branch-list-saved')).toHaveText('Thay đổi chi nhánh đã được lưu.');
  await expect(error).not.toContainText('không bị thay đổi');
  await expect(error.locator('details span')).toBeHidden();
  await error.getByText('Chi tiết kỹ thuật').click();
  await expect(error.locator('details span')).toBeVisible();
  await expect(error).toContainText('corr-SERVICE_UNAVAILABLE');
  // A retry that fails again still reports the saved change.
  await page.getByTestId('branch-list-retry').click();
  await expect.poll(() => h.lists.length).toBe(3);
  await expect(page.getByTestId('branch-list-saved')).toBeVisible();

  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 46));
  await expect(page.getByTestId('branch-list-retry')).toHaveText('Tải lại danh sách');
  await page.getByTestId('branch-list-retry').click();
  await expect(status(page)).toHaveText('Trang 1/3 · 46 chi nhánh');
  expect(h.writes.map((w) => w.split(' ')[0])).toEqual(['POST']);
});

test('the header counts every matching branch, not the rows on this page', async ({ page }) => {
  await open(page);
  await expect(page.getByTestId('branch-header-count')).toHaveText('45 chi nhánh');
  await page.getByTestId('branch-page-next').click();
  await page.getByTestId('branch-page-next').click();
  await expect(status(page)).toHaveText('Trang 3/3 · 45 chi nhánh');
  await expect(page.getByTestId('branch-header-count')).toHaveText('45 chi nhánh');
});
