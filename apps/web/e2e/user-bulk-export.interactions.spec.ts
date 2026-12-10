import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { failure, reply, userId, userListHarness } from './user-list-fixtures';

const h = userListHarness();
const selected = [userId(2), userId(3)];
const csv = [
  'id,full_name_masked,email_masked,phone_masked,role,status,store_scopes,warehouse_scopes,created_at',
  selected[0] + ',N***,u***@example.test,,OPS_CSKH,ACTIVE,,,2026-12-05',
  '',
].join('\r\n');
const partial = {
  data: {
    batch_id: 'd0000000-0000-4000-8000-000000000009',
    entity_type: 'users',
    action: 'export_csv',
    total_count: 2,
    success_count: 1,
    failure_count: 1,
    is_partial_failure: true,
    results: [
      { id: selected[0], status: 'SUCCEEDED' },
      {
        id: selected[1],
        status: 'FAILED',
        error: { code: 'SCOPE_FORBIDDEN', message: 'SERVER-ONLY-TEXT' },
      },
    ],
    succeeded_ids: [selected[0]],
    failed_ids: [selected[1]],
    csv,
  },
  meta: { correlation_id: 'corr-export' },
};

test('exports exactly the selected users and reports a partial download', async ({ page }) => {
  h.allow(page, 503);
  const requests: { body: unknown; key?: string }[] = [];
  h.writeHandler = async (route) => {
    requests.push({
      body: route.request().postDataJSON(),
      key: route.request().headers()['idempotency-key'],
    });
    return requests.length === 1
      ? reply(route, 503, failure('SERVICE_UNAVAILABLE'))
      : reply(route, 200, partial);
  };
  await h.open(page);
  const button = page.getByRole('button', { name: 'Xuất CSV đã chọn' });
  await expect(page.getByTestId('users-table')).toBeVisible();
  await expect(button).toHaveCount(0);
  for (const id of selected) await page.getByTestId(`user-row-${id}`).getByRole('checkbox').check();
  await button.click();
  await expect(page.getByRole('button', { name: 'Thử xuất lại' })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Thử xuất lại' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('nhan-su-da-chon.csv');
  expect(await readFile((await file.path())!, 'utf8')).toBe(csv);
  await expect(page.getByText('Đã tải CSV cho 1 người. 1 người không được xuất.')).toBeVisible();
  expect(requests[0]?.body).toEqual({ entity_type: 'users', action: 'export_csv', ids: selected });
  expect(requests[0]?.key).toBeTruthy();
  expect(requests[1]).toEqual(requests[0]);
});

test('a forbidden export locks the shared selection and does not offer a download', async ({
  page,
}) => {
  h.allow(page, 403);
  h.writeHandler = (route) => reply(route, 403, failure('FORBIDDEN'));
  await h.open(page);
  await page.getByTestId(`user-row-${selected[0]}`).getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Xuất CSV đã chọn' }).click();
  await expect(page.getByTestId('bulk-locked')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xuất CSV đã chọn' })).toHaveCount(0);
});
