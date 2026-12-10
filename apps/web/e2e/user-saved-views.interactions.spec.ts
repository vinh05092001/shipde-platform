import { expect, test } from '@playwright/test';
import { pageFor, reply, userId, userListHarness } from './user-list-fixtures';

const h = userListHarness();
const path = '/api/v1/lists/users/views';
const view = {
  id: 'f01acda0-0000-4000-8000-000000000003',
  list_key: 'users',
  name: 'Kế toán đang làm việc',
  query: {
    page: '1',
    limit: '10',
    role: 'ACCOUNTANT',
    status: 'ACTIVE',
    sort: '-email',
    search: 'Kế toán',
  },
  columns: ['email', 'status', 'full_name', 'created_at'],
};
const envelope = (data: unknown) => ({ data, meta: { correlation_id: 'saved-users' } });

test('applies a users view in order, restores the query and clears selected users', async ({
  page,
}) => {
  h.listHandler = (route, query) => reply(route, 200, pageFor(query, 12));
  h.writeHandler = (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      expect(request.postDataJSON()).toEqual({
        name: 'Ca làm hôm nay',
        query: view.query,
        columns: ['email', 'full_name', 'created_at'],
      });
      return reply(route, 201, envelope({ ...view, ...request.postDataJSON() }));
    }
    return reply(route, 200, envelope(new URL(request.url()).pathname === path ? [view] : view));
  };
  await h.open(page);
  await expect(h.status(page)).toHaveText('Trang 1/1 · 12 nhân sự');
  const selection = page.getByTestId(`bulk-select-${userId(1)}`);
  await selection.check();
  const panel = page.getByText('Chế độ xem và cột hiển thị', { exact: true });
  await expect(panel).toBeVisible();
  await panel.click();
  await page.getByLabel('Chế độ xem đã lưu').selectOption(view.id);
  await page.getByRole('button', { name: 'Áp dụng', exact: true }).click();
  await expect(h.status(page)).toHaveText('Trang 1/2 · 12 nhân sự');
  expect(h.lists.at(-1)).toEqual(view.query);
  await expect(page.getByTestId('user-search-input')).toHaveValue('Kế toán');
  await expect(selection).not.toBeChecked();
  const table = page.getByTestId('users-table');
  await expect(table.getByRole('columnheader')).toHaveText([
    'Chọn cả trang',
    'Email',
    'Trạng thái',
    'Họ tên',
    'Ngày tạo',
    'Thao tác',
  ]);
  await page.getByRole('checkbox', { name: 'Trạng thái', exact: true }).uncheck();
  await expect(table.getByRole('columnheader', { name: 'Trạng thái' })).toHaveCount(0);
  await page.getByLabel('Tên chế độ xem mới').fill('Ca làm hôm nay');
  await page.getByRole('button', { name: 'Lưu chế độ xem' }).click();
  await expect(page.getByText('Đã lưu “Ca làm hôm nay”.')).toBeVisible();
  await page.getByRole('button', { name: 'Hiển thị mặc định' }).click();
  await expect(table.getByRole('columnheader', { name: 'Nhân viên', exact: true })).toBeVisible();
});

test('rejects a view with an unrecognized column without changing the table', async ({ page }) => {
  h.writeHandler = (route) =>
    reply(
      route,
      200,
      envelope(
        new URL(route.request().url()).pathname === path
          ? [view]
          : { ...view, columns: ['merchant_id'] }
      )
    );
  await h.open(page);
  await expect(h.status(page)).toHaveText('Trang 1/3 · 45 nhân sự');
  await page.getByText('Chế độ xem và cột hiển thị', { exact: true }).click();
  await page.getByLabel('Chế độ xem đã lưu').selectOption(view.id);
  await page.getByRole('button', { name: 'Áp dụng', exact: true }).click();
  await expect(
    page.getByText('Không áp dụng được chế độ xem. Danh sách vẫn giữ nguyên.')
  ).toBeVisible();
  expect(h.lists).toEqual([{ page: '1', limit: '20' }]);
});
