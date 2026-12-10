import { test, expect } from '@playwright/test';
import { id, pageFor, reply } from './branch-list-fixtures';
import { branchListHarness } from './branch-list-harness';

const h = branchListHarness();
const idOfView = 'abfedca0-0000-4000-8000-000000000001';
const path = '/api/v1/lists/branches/views';
const saved = {
  id: idOfView,
  list_key: 'branches',
  name: 'Chi nhánh ưu tiên',
  query: { page: '1', limit: '10', sort: '-name', status: 'ACTIVE' },
  columns: ['code', 'name'],
};
const answer = (data: unknown) => ({ data, meta: { correlation_id: 'views-test' } });

test('applies, saves and removes a personal branch view with ordered fields', async ({ page }) => {
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 12));
  h.writeHandler = (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      expect(request.postDataJSON()).toEqual({
        name: 'Xem mã chi nhánh',
        query: saved.query,
        columns: ['code'],
      });
      return reply(route, 201, answer({ ...saved, ...request.postDataJSON() }));
    }
    if (request.method() === 'DELETE') return route.fulfill({ status: 204 });
    return reply(route, 200, answer(new URL(request.url()).pathname === path ? [saved] : saved));
  };
  await h.open(page);
  await expect(h.status(page)).toHaveText('Trang 1/1 · 12 chi nhánh');
  await page.getByText('Chế độ xem và cột hiển thị').click();
  await page.getByLabel('Chế độ xem đã lưu').selectOption(idOfView);
  await page.getByRole('button', { name: 'Áp dụng', exact: true }).click();
  await expect(h.status(page)).toHaveText('Trang 1/2 · 12 chi nhánh');
  expect(h.lists.at(-1)).toEqual(saved.query);
  const columns = page.getByRole('table').getByRole('columnheader');
  const dataColumns = columns.filter({ hasNotText: /^(Chọn|Thao tác)$/ });
  await expect(dataColumns).toHaveText(['Mã chi nhánh', 'Tên chi nhánh']);
  await page.getByRole('checkbox', { name: 'Tên chi nhánh' }).uncheck();
  await expect(dataColumns).toHaveText(['Mã chi nhánh']);
  await expect(page.getByRole('checkbox', { name: 'Mã chi nhánh' })).toBeDisabled();
  await page.getByLabel('Tên chế độ xem mới').fill('Xem mã chi nhánh');
  await page.getByRole('button', { name: 'Lưu chế độ xem' }).click();
  await expect(page.getByText('Đã lưu “Xem mã chi nhánh”.')).toBeVisible();
  await page.getByRole('button', { name: 'Xóa chế độ xem' }).click();
  await expect(page.getByText('Đã xóa chế độ xem đã lưu.')).toBeVisible();
  await page.getByRole('button', { name: 'Hiển thị mặc định' }).click();
  await expect(dataColumns).toHaveText(['Chi nhánh', 'Địa chỉ', 'Điện thoại', 'Trạng thái']);
  expect(h.writes.map((request) => request.split(' ').slice(0, 2).join(' '))).toEqual([
    `GET ${path}`,
    `GET ${path}/${idOfView}`,
    `POST ${path}`,
    `DELETE ${path}/${idOfView}`,
  ]);
});

test('rejects the response for another list and preserves the active branch display', async ({
  page,
}) => {
  h.writeHandler = (route) =>
    reply(
      route,
      200,
      answer(
        new URL(route.request().url()).pathname === path ? [saved] : { ...saved, list_key: 'users' }
      )
    );
  await h.open(page);
  await expect(h.status(page)).toHaveText('Trang 1/3 · 45 chi nhánh');
  await page.getByText('Chế độ xem và cột hiển thị').click();
  await page.getByLabel('Chế độ xem đã lưu').selectOption(idOfView);
  await page.getByRole('button', { name: 'Áp dụng', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Không áp dụng được chế độ xem.');
  expect(h.lists).toEqual([{ page: '1', limit: '20' }]);
  await expect(
    page
      .getByRole('table')
      .getByRole('columnheader')
      .filter({ hasNotText: /^(Chọn|Thao tác)$/ })
  ).toHaveText(['Chi nhánh', 'Địa chỉ', 'Điện thoại', 'Trạng thái']);
});
