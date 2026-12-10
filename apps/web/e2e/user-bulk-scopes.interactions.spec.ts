import { expect, test } from '@playwright/test';
import { pageFor as branchPage } from './branch-list-fixtures';
import { failure, reply, SELF, userId, userListHarness } from './user-list-fixtures';

const harness = userListHarness();
const targets = [userId(2), userId(3)];

test('replaces only the chosen dimension, replays an unknown outcome and shows per-user results', async ({
  page,
}) => {
  harness.allow(page, 503);
  const list = branchPage({ page: '1', limit: '20' }, 1);
  const branch = list.data.branches[0]!;
  await page.route('**/api/v1/branches?*', (route) => reply(route, 200, list));
  const requests: { body: unknown; key?: string }[] = [];
  harness.writeHandler = async (route) => {
    requests.push({
      body: route.request().postDataJSON(),
      key: route.request().headers()['idempotency-key'],
    });
    if (requests.length === 1) return reply(route, 503, failure('SERVICE_UNAVAILABLE'));
    return reply(route, 200, {
      data: {
        batch_id: 'd0000000-0000-4000-8000-000000000009',
        entity_type: 'users',
        action: 'assign_scopes',
        total_count: 2,
        success_count: 1,
        failure_count: 1,
        is_partial_failure: true,
        results: [
          {
            id: targets[0],
            status: 'SUCCEEDED',
            data: { id: targets[0], store_scopes: [branch.id], warehouse_scopes: [] },
          },
          {
            id: targets[1],
            status: 'FAILED',
            error: { code: 'SCOPE_FORBIDDEN', message: 'SERVER-ONLY-TEXT' },
          },
        ],
        succeeded_ids: [targets[0]],
        failed_ids: [targets[1]],
      },
      meta: { correlation_id: 'corr-assign-scopes' },
    });
  };
  await harness.open(page);
  const open = page.getByRole('button', { name: 'Gán phạm vi', exact: true });
  await expect(page.getByTestId('users-table')).toBeVisible();
  await expect(open).toHaveCount(0);
  for (const id of targets) await page.getByTestId(`user-row-${id}`).getByRole('checkbox').check();
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Gán phạm vi người dùng' });
  const submit = dialog.getByTestId('bulk-submit');
  await expect(submit).toBeDisabled();
  await dialog.getByRole('button', { name: 'Chọn chi nhánh' }).click();
  await dialog.getByRole('checkbox', { name: branch.name, exact: true }).check();
  await submit.click();
  await dialog.getByRole('button', { name: 'Gửi lại đúng yêu cầu này' }).click();
  await expect(dialog.getByText('Một phần thất bại:', { exact: false })).toBeVisible();
  await expect(dialog.getByText('SERVER-ONLY-TEXT')).toHaveCount(0);
  expect(requests[0]?.key).toBeTruthy();
  expect(requests[0]?.body).toEqual({
    entity_type: 'users',
    action: 'assign_scopes',
    ids: targets,
    params: { store_scopes: [branch.id] },
  });
  expect(requests[1]).toEqual(requests[0]);
  await dialog.getByRole('button', { name: 'Thử lại 1 mục lỗi' }).click();
  await expect(dialog.getByRole('checkbox', { name: branch.name, exact: true })).toBeChecked();
});

test('a delegated actor with no branch catalogue can use only the scopes already granted', async ({
  page,
}) => {
  harness.allow(page, 403);
  await page.route('**/api/v1/me', (route) =>
    reply(route, 200, {
      data: {
        id: SELF,
        role: 'OPS_CSKH',
        custom_role_id: null,
        store_scopes: ['BR_01'],
        warehouse_scopes: [],
      },
    })
  );
  await page.route('**/api/v1/roles', (route) =>
    reply(route, 200, {
      data: {
        roles: [
          {
            id: 'r-ops',
            code: 'OPS_CSKH',
            is_system: true,
            permissions: [{ code: 'iam:manage_users' }],
          },
        ],
      },
    })
  );
  await page.route('**/api/v1/branches?*', (route) => reply(route, 403, failure('FORBIDDEN')));
  await harness.open(page);
  await page.getByTestId(`user-row-${targets[0]}`).getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Gán phạm vi', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Gán phạm vi người dùng' });
  await dialog.getByRole('button', { name: 'Chọn chi nhánh' }).click();
  await expect(dialog.getByRole('checkbox', { name: 'BR_01' })).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: 'Tất cả chi nhánh' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Chọn kho hàng' })).toHaveCount(0);
  await expect(dialog.getByTestId('bulk-submit')).toBeDisabled();
});
