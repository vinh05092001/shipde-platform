import { checkLocationLayout } from './location-list-layout';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Route } from '@playwright/test';
import { LIST, failure, hold, id, pageFor, reply, type Query } from './branch-list-fixtures';
import { branchListHarness } from './branch-list-harness';

// FEAT-COM-02 B3 (AC-COM-02-11). Stubbed transport only: these tests prove that the branches
// screen pages, filters and sorts through GET /api/v1/branches. Tenant scope, validation and
// totals are covered by the A3a Supertests. Recovery paths: branch-list-recovery spec.
const h = branchListHarness();
const { open, status, allow } = h;

test('pages through server rows with explicit paging, by mouse and keyboard', async ({ page }) => {
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 chi nhánh');
  expect(h.lists).toEqual([{ page: '1', limit: '20' }]);
  await expect(page.getByTestId(`branch-item-${id(1)}`)).toBeVisible();
  await expect(page.getByTestId(`branch-item-${id(21)}`)).toHaveCount(0);
  await expect(page.getByTestId('branch-page-prev')).toBeDisabled();
  await expect(page.getByRole('textbox', { name: 'Tìm kiếm chi nhánh' })).toHaveCount(0);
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
  // The status reads the same before and after the refresh, so wait for its request first.
  await expect.poll(() => h.lists.length).toBe(5);
  expect(h.lists.map((q) => q.page)).toEqual(['1', '2', '3', '2', '2']);
});

test('status, sort and page size each send one request from page 1', async ({ page }) => {
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 chi nhánh');
  await page.getByTestId('branch-page-next').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 chi nhánh');

  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 3, 'INACTIVE'));
  await page.getByRole('combobox', { name: 'Trạng thái', exact: true }).selectOption('INACTIVE');
  await expect(status(page)).toHaveText('Trang 1/1 · 3 chi nhánh');
  await expect(page.getByTestId(`status-badge-${id(1)}`)).toHaveText('Tạm ngưng');
  await expect(
    page.getByRole('combobox', { name: 'Trạng thái', exact: true }).locator('option').first()
  ).toHaveText('Tất cả');
  await page.getByLabel('Sắp xếp', { exact: true }).selectOption('-name');
  await expect(page.getByLabel('Sắp xếp', { exact: true })).toBeEnabled();
  await page.getByLabel('Số dòng mỗi trang', { exact: true }).selectOption('50');
  await expect(page.getByLabel('Số dòng mỗi trang', { exact: true })).toBeEnabled();
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 45));
  await page.getByRole('combobox', { name: 'Trạng thái', exact: true }).selectOption('ACTIVE');
  await expect(status(page)).toHaveText('Trang 1/1 · 45 chi nhánh');
  await page.getByRole('combobox', { name: 'Trạng thái', exact: true }).selectOption('');
  await expect(status(page)).toHaveText('Trang 1/1 · 45 chi nhánh');
  // The status reads the same for the active and all options, so wait for the last request first.
  await expect.poll(() => h.lists.length).toBe(7);
  expect(h.lists.slice(2)).toEqual([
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
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 0));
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
  h.writeHandler = write.handler;
  await page.getByTestId(`location-actions-${id(2)}`).click();
  await page.getByTestId(`deactivate-branch-button-${id(2)}`).click();
  await expect.poll(() => write.count()).toBe(1);

  const held = hold();
  h.listHandler = (route) => held.handler(route);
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
  expect(h.lists.map((q) => q.page)).toEqual(['1', '2', '2']);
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
      reply(route, 200, {
        ...pageFor(q, 45),
        meta: { correlation_id: 'c', total: 45, page: 1, limit: 100 },
      }),
    (route, q) => reply(route, 200, pageFor(q, 45)),
  ];
  h.listHandler = (route, q) => answers.shift()!(route, q);
  await open(page);
  const error = page.getByTestId('branch-list-error');
  await expect(error).toContainText('Không tải được danh sách chi nhánh');
  await expect(error.locator('details span')).toBeHidden();
  await error.getByText('Chi tiết kỹ thuật').click();
  await expect(error.locator('details span')).toBeVisible();
  await expect(error).toContainText('corr-SERVICE_UNAVAILABLE');
  for (let attempt = 2; attempt <= 3; attempt += 1) {
    await page.getByTestId('branch-list-retry').click();
    await expect.poll(() => h.lists.length).toBe(attempt);
    await expect(error).toContainText('Danh sách chi nhánh không bị thay đổi');
    await expect(page.getByTestId(`branch-item-${id(1)}`)).toHaveCount(0);
  }
  await page.getByTestId('branch-list-retry').click();
  await expect(status(page)).toHaveText('Trang 1/3 · 45 chi nhánh');
  expect(h.lists).toHaveLength(4);
});

test('403 shows the forbidden state and stops asking', async ({ page }) => {
  allow(page, 403);
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 chi nhánh');
  h.listHandler = (route) => reply(route, 403, failure('FORBIDDEN_PERMISSION_REQUIRED'));
  await page.getByTestId('branch-page-next').click();
  const forbidden = page.getByTestId('branch-list-forbidden');
  await expect(forbidden).toContainText('Bạn không có quyền xem danh sách chi nhánh');
  await expect(forbidden.locator('details span')).toBeHidden();
  await forbidden.getByText('Chi tiết kỹ thuật').click();
  await expect(forbidden.locator('details span')).toBeVisible();
  await expect(forbidden).toContainText('corr-FORBIDDEN_PERMISSION_REQUIRED');
  await expect(page.getByTestId('branch-pager')).toHaveCount(0);
  await expect(page.getByTestId(`branch-item-${id(1)}`)).toHaveCount(0);
  expect(h.lists).toHaveLength(2);
});

test('read-only answers hide edit controls', async ({ page }) => {
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 2, 'ACTIVE', false));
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

  await page.getByTestId(`location-actions-${id(22)}`).click();
  await page.getByTestId(`edit-branch-button-${id(22)}`).click();
  await page.getByTestId('input-branch-name').fill('Chi nhánh 22 mới');
  await page.getByTestId('submit-branch-button').click();
  await expect(page.getByTestId('branch-form-modal')).toHaveCount(0);
  await expect(status(page)).toHaveText('Trang 2/3 · 45 chi nhánh');

  await page.getByTestId(`location-actions-${id(23)}`).click();
  await page.getByTestId(`edit-branch-button-${id(23)}`).click();
  await page.getByTestId('cancel-branch-button').click();
  await expect(page.getByTestId('branch-form-modal')).toHaveCount(0);

  await page.getByTestId(`location-actions-${id(21)}`).click();
  await page.getByTestId(`set-default-button-${id(21)}`).click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 chi nhánh');
  await page.getByTestId('dismiss-success-button').click();
  await expect(page.getByTestId('branch-success-banner')).toHaveCount(0);

  await page.getByTestId('branch-page-next').click();
  await expect(status(page)).toHaveText('Trang 3/3 · 45 chi nhánh');
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 40));
  await page.getByTestId(`location-actions-${id(41)}`).click();
  await page.getByTestId(`deactivate-branch-button-${id(41)}`).click();
  await expect(status(page)).toHaveText('Trang 2/2 · 40 chi nhánh');

  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 40, 'INACTIVE'));
  await page.getByRole('combobox', { name: 'Trạng thái', exact: true }).selectOption('INACTIVE');
  await expect(status(page)).toHaveText('Trang 1/2 · 40 chi nhánh');
  await page.getByTestId(`location-actions-${id(2)}`).click();
  await page.getByTestId(`activate-branch-button-${id(2)}`).click();
  await expect(page.getByTestId('branch-success-banner')).toBeVisible();

  expect(h.writes.map((w) => w.split(' ').slice(0, 2).join(' '))).toEqual([
    `POST ${LIST}`,
    `PATCH ${LIST}/${id(22)}`,
    `PATCH ${LIST}/${id(21)}`,
    `POST ${LIST}/${id(41)}/deactivate`,
    `POST ${LIST}/${id(2)}/activate`,
  ]);
  expect(h.writes[2]).toContain('"is_default":true');
  // The banner shows before the reload after activate is sent, so wait for that request first.
  await expect.poll(() => h.lists.length).toBe(10);
  expect(h.lists.map((q) => q.page)).toEqual(['1', '2', '2', '2', '2', '3', '3', '2', '1', '1']);
});

for (const mode of ['create', 'edit'] as const) {
  test(`${mode}: duplicate code stays on the field and a corrected request succeeds`, async ({
    page,
  }) => {
    allow(page, 409);
    h.writeHandler = (route) =>
      route.request().postDataJSON()?.code === 'BR-1'
        ? reply(route, 409, failure('BRANCH_CODE_EXISTS'))
        : reply(route, 200, { success: true, data: {} });
    await open(page);
    await expect(status(page)).toHaveText('Trang 1/3 · 45 chi nhánh');
    if (mode === 'create') {
      await page.getByTestId('create-branch-button').click();
    } else {
      await page.getByTestId(`location-actions-${id(2)}`).click();
      await page.getByTestId(`edit-branch-button-${id(2)}`).click();
    }
    const form = page.getByTestId('branch-form-modal');
    const name = form.getByTestId('input-branch-name');
    const code = form.getByTestId('input-branch-code');
    const submit = form.getByTestId('submit-branch-button');
    await name.fill('Chi nhánh thử');
    await code.fill('BR-1');
    await submit.click();
    await expect(form.getByTestId('error-branch-code')).toHaveText(
      'Mã chi nhánh đã được sử dụng. Hãy chọn mã khác.'
    );
    await expect(code).toHaveAttribute('aria-invalid', 'true');
    await expect(code).toHaveAccessibleDescription(/Mã chi nhánh đã được sử dụng/);
    await expect(code).toHaveValue('BR-1');
    await expect(name).toHaveValue('Chi nhánh thử');
    expect(h.lists).toHaveLength(1);

    await code.fill('BR-NEW');
    await expect(form.getByTestId('error-branch-code')).toHaveCount(0);
    await submit.click();
    await expect(form).toHaveCount(0);
    await expect(page.getByTestId('branch-success-banner')).toBeVisible();
    await expect.poll(() => h.lists.length).toBe(2);
    const target = mode === 'create' ? `POST ${LIST}` : `PATCH ${LIST}/${id(2)}`;
    expect(h.writes.map((write) => write.split(' ').slice(0, 2).join(' '))).toEqual([
      target,
      target,
    ]);
    expect(h.writes.map((write) => JSON.parse(write.slice(target.length + 1)).code)).toEqual([
      'BR-1',
      'BR-NEW',
    ]);
  });
}

test('an unrelated branch write conflict retains the generic message', async ({ page }) => {
  allow(page, 409);
  h.writeHandler = (route) => reply(route, 409, failure('CONFLICT'));
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 chi nhánh');
  await page.getByTestId('create-branch-button').click();
  const form = page.getByTestId('branch-form-modal');
  await form.getByTestId('input-branch-name').fill('Chi nhánh thử');
  await form.getByTestId('input-branch-code').fill('BR-NEW');
  await form.getByTestId('submit-branch-button').click();
  await expect(form.getByText('Không thể tạo mới chi nhánh', { exact: true })).toBeVisible();
  await expect(form.getByTestId('error-branch-code')).toHaveCount(0);
  await expect(form.getByTestId('input-branch-code')).toHaveValue('BR-NEW');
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
  await statusControl.selectOption('INACTIVE');
  const chip = page.getByTestId('branch-chip-status');
  await chip.getByRole('button', { name: 'Bỏ lọc Trạng thái: Tạm ngưng' }).click();
  await expect(chip).toHaveCount(0);
  await expect(status(page)).toContainText('Trang 1/1');
  expect(h.lists.map((q) => q.status)).toEqual([undefined, 'INACTIVE', undefined]);
  await checkLocationLayout(page, 'branch-item-' + id(2));
});
