import { expect, test, type Page } from '@playwright/test';
import { pageFor as branchPage } from './branch-list-fixtures';
import { failure, reply, SELF, userListHarness } from './user-list-fixtures';
import { pageFor as warehousePage, id as warehouseId } from './warehouse-list-fixtures';

// FEAT-USR-01 follow-up (UI QA round 2, F-6): the invite dialog picks branch and warehouse scopes
// from the shop's live lists with the edit-user picker; nothing is typed as free text.
const harness = userListHarness();

async function openInvite(page: Page) {
  await harness.open(page);
  await page.getByRole('button', { name: 'Mời nhân viên' }).first().click();
  await expect(page.getByRole('heading', { name: 'Mời thành viên mới' })).toBeVisible();
}

test('an owner invites with warehouses picked from the live list, never typed', async ({
  page,
}) => {
  const branches = branchPage({ page: '1', limit: '100' }, 1);
  const branch = branches.data.branches[0]!;
  await page.route('**/api/v1/branches?*', (route) => reply(route, 200, branches));
  await page.route('**/api/v1/warehouses?*', (route) =>
    reply(route, 200, warehousePage({ page: '1', limit: '100' }, 2))
  );
  const posts: unknown[] = [];
  harness.writeHandler = async (route) => {
    posts.push(route.request().postDataJSON());
    return reply(route, 201, {
      data: { id: 'inv-1', status: 'PENDING' },
      meta: { correlation_id: 'corr-invite' },
    });
  };
  await openInvite(page);
  const pickers = page.getByTestId('invite-warehouse-scopes');
  await expect(pickers.getByRole('textbox')).toHaveCount(0);
  await expect(page.getByTestId('invite-store-scopes').getByRole('textbox')).toHaveCount(0);
  await expect(pickers.getByRole('checkbox', { name: 'Kho số 1 (WH-1)' })).toBeVisible();
  await expect(pickers.getByRole('checkbox', { name: 'Kho số 2 (WH-2)' })).toBeVisible();

  await page.locator('#invite-email').fill('moi.nhanvien@example.test');
  await pickers.getByRole('checkbox', { name: 'Kho số 2 (WH-2)' }).check();
  await page
    .getByTestId('invite-store-scopes')
    .getByRole('checkbox', { name: `${branch.name} (${branch.code})` })
    .check();
  await page.getByRole('button', { name: 'Gửi lời mời', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Mời thành viên mới' })).toHaveCount(0);
  expect(posts).toEqual([
    {
      email: 'moi.nhanvien@example.test',
      role: 'OPS_CSKH',
      store_scopes: [branch.id],
      warehouse_scopes: [warehouseId(2)],
    },
  ]);
});

test('a delegated inviter sees only the warehouses it holds; a failed list can be reloaded', async ({
  page,
}) => {
  harness.allow(page, 403, 503);
  await page.route('**/api/v1/me', (route) =>
    reply(route, 200, {
      data: {
        id: SELF,
        role: 'OPS_CSKH',
        custom_role_id: null,
        store_scopes: [],
        warehouse_scopes: [warehouseId(2)],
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
  let warehouseReads = 0;
  await page.route('**/api/v1/warehouses?*', (route) => {
    warehouseReads += 1;
    return warehouseReads === 1
      ? reply(route, 503, failure('SERVICE_UNAVAILABLE'))
      : reply(route, 200, warehousePage({ page: '1', limit: '100' }, 3));
  });
  await openInvite(page);
  const pickers = page.getByTestId('invite-warehouse-scopes');
  await pickers.getByRole('button', { name: 'Tải lại kho' }).click();
  await expect(pickers.getByRole('checkbox', { name: 'Kho số 2 (WH-2)' })).toBeVisible();
  await expect(pickers.getByRole('checkbox', { name: 'Kho số 1 (WH-1)' })).toHaveCount(0);
  await expect(pickers.getByRole('checkbox', { name: 'Kho số 3 (WH-3)' })).toHaveCount(0);
  await expect(pickers.getByRole('checkbox', { name: 'Tất cả kho' })).toBeDisabled();
});

test('a refused invitation preserves the draft and shows local guidance', async ({ page }) => {
  harness.allow(page, 403);
  harness.writeHandler = (route) =>
    reply(route, 403, {
      error: {
        code: 'FORBIDDEN',
        message: 'SERVER-ONLY-TEXT',
        fields: [{ field: 'store_scopes', message: 'SERVER-FIELD-TEXT' }],
      },
    });
  await openInvite(page);
  await page.locator('#invite-email').fill('nhanvien@example.test');
  await page.getByRole('button', { name: 'Gửi lời mời', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Mời thành viên mới' });
  await expect(dialog.getByTestId('invite-store-scopes')).toContainText(
    'Bạn không thể cấp vai trò hoặc phạm vi đã chọn.'
  );
  await expect(dialog).not.toContainText('SERVER-');
  await expect(dialog.locator('#invite-email')).toHaveValue('nhanvien@example.test');
  await expect(dialog.getByRole('button', { name: 'Thử lại' })).toBeEnabled();
});
